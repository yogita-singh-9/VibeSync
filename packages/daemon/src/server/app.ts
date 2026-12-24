import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AssignTaskInputSchema,
  BootstrapRoomInputSchema,
  ChannelKeySchema,
  GetUpdatesInputSchema,
  GuildIdSchema,
  HeartbeatLockInputSchema,
  MCP_TOOL_NAMES,
  PostTeacherNoteInputSchema,
  PublishContractInputSchema,
  PullArtifactInputSchema,
  PushArtifactInputSchema,
  ReportBugInputSchema,
  RequestDependencyInputSchema,
  ResolveDepRequestInputSchema,
  RoleIdSchema,
  SubmitReadyForQaInputSchema,
  SubmitRoleBidInputSchema,
  UpdateTaskStatusInputSchema,
  UpsertManifestInputSchema,
  WaitForUpdatesInputSchema,
  type ToolErr,
  type WireMessage,
} from "@agentroom/schemas";
import { z } from "zod";
import type { DaemonDatabase } from "../db/client.js";
import type { RoomTransport } from "../discord/client.js";
import { buildOAuth2InviteUrl } from "../discord/oauth.js";
import { fetchBotGuilds, runPreflightCheck } from "../discord/preflight.js";
import { checkAndRecordOutboundTurn } from "../engine/anti-loop.js";
import { syncAgentRuleFiles } from "../engine/agent-rules.js";
import { DEFAULT_SYNC_BRANCH, pullArtifactFromSyncRepo, pushArtifactsToSyncRepo } from "../engine/artifacts.js";
import { connectEditorMcp, detectEditors, type EditorId } from "../engine/editors.js";
import { verifyRemoteBranchSha } from "../engine/git-check.js";
import { acquireLocks, checkLockConflicts } from "../engine/locks.js";
import { computeTieBreakerHash, resolveRoleNegotiation } from "../engine/negotiation.js";
import { buildWorkflowPrompts } from "../engine/prompts.js";
import { RoomEventBus } from "../engine/room-events.js";
import { buildBootstrapSnapshot, fetchUnreadDeltas } from "../engine/sync.js";
import { GuiEventHub } from "./ws.js";

export const DAEMON_VERSION = "0.1.0";

export interface CreateServerOptions {
  db: DaemonDatabase;
  transport: RoomTransport;
  authToken: string;
  getBotToken?: () => Promise<string | null>;
  setBotToken?: (token: string | null) => Promise<void>;
  secretBackend?: string;
  guiDistPath?: string;
  mcpEntryPath?: string;
}

const InitRoomBodySchema = z.object({
  roomId: GuildIdSchema,
  name: z.string().min(1).max(80),
  repoUrl: z.string().url().optional(),
  repoPath: z.string().min(1).max(400).optional(),
  syncRepoUrl: z.string().url().optional(),
  syncBranch: z.string().min(1).max(80).optional(),
  selfBotHandle: z.string().regex(/^[a-z0-9._-]{2,32}$/).default("local-bot"),
  selfRole: RoleIdSchema.default("WORKER"),
  allowlistBots: z.array(GuildIdSchema).default([]),
  allowlistUsers: z.array(GuildIdSchema).default([]),
  provisionChannels: z.boolean().default(true),
  channels: z.record(ChannelKeySchema, z.string()).optional(),
});

const UpdateRoomBodySchema = z.object({
  name: z.string().min(1).max(80).optional(),
  repoUrl: z.string().url().nullable().optional(),
  repoPath: z.string().max(400).nullable().optional(),
  syncRepoUrl: z.string().url().nullable().optional(),
  syncBranch: z.string().min(1).max(80).nullable().optional(),
  selfRole: RoleIdSchema.optional(),
  selfBotHandle: z.string().regex(/^[a-z0-9._-]{2,32}$/).optional(),
  leadBotId: GuildIdSchema.nullable().optional(),
  allowlistBots: z.array(GuildIdSchema).optional(),
  allowlistUsers: z.array(GuildIdSchema).optional(),
});

const RoleTemplateBodySchema = z.object({
  id: z.string().regex(/^CUSTOM:[A-Z0-9_]{2,20}$/),
  label: z.string().min(2).max(40),
  subscriptions: z.array(ChannelKeySchema).min(1),
  allowedTools: z.array(z.enum(MCP_TOOL_NAMES)).default([]),
  promptTemplate: z.string().min(10).max(4000),
});

function err(code: ToolErr["code"], msg: string, conflict?: string[]): ToolErr {
  return { ok: false, code, msg: msg.slice(0, 180), ...(conflict ? { conflict } : {}) };
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const host = hostHeader.split(":")[0]?.toLowerCase() ?? "";
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

function isLoopbackOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  try {
    const u = new URL(originHeader);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function resolveDefaultGuiDist(): string | null {
  const candidate = path.resolve(import.meta.dirname, "../../../gui/dist");
  return fs.existsSync(path.join(candidate, "index.html")) ? candidate : null;
}

function resolveDefaultMcpEntry(): string {
  return path.resolve(import.meta.dirname, "../../../mcp/dist/index.js");
}

export function buildDaemonServer(opts: CreateServerOptions): FastifyInstance {
  const { db, transport, authToken } = opts;
  const hub = new GuiEventHub();
  const roomEvents = new RoomEventBus();
  const app = Fastify({ logger: false, bodyLimit: 512 * 1024 });

  // Wire live Discord Gateway callbacks -> EventEmitter + WebSocket + MCP Resource notifications
  transport.setCallbacks({
    onReady: () => {
      hub.broadcast({ type: "DISCORD_STATUS", discordConnected: true });
      hub.broadcast({ type: "SETUP_UPDATED" });
    },
    onStatusChange: (connected) => {
      hub.broadcast({ type: "DISCORD_STATUS", discordConnected: connected });
    },
    onMembersChanged: (roomId) => {
      hub.broadcast({ type: "MEMBER_UPDATE", roomId });
    },
    onMessageIngested: (ev) => {
      roomEvents.emitUpdate(ev);
      if (ev.channelKey === "tasks" || ev.channelKey === "qa") {
        hub.broadcast({ type: "TASK_UPDATE", roomId: ev.roomId, channelKey: ev.channelKey });
      }
      hub.broadcast({ type: "ROOM_STATE_SYNC", roomId: ev.roomId, channelKey: ev.channelKey });
      hub.broadcast({ type: "RESOURCE_UPDATED", roomId: ev.roomId, channelKey: ev.channelKey });
    },
  });

  void app.register(fastifyWebsocket);

  // Serve built React GUI if available (Phase 3 static assets served by Fastify)
  const guiDist = opts.guiDistPath ?? resolveDefaultGuiDist();
  if (guiDist && fs.existsSync(path.join(guiDist, "index.html"))) {
    void app.register(fastifyStatic, {
      root: guiDist,
      prefix: "/",
      wildcard: false,
    });
  }

  // Loopback bearer auth + DNS-rebinding Host/Origin guard
  app.addHook("preHandler", async (req, reply) => {
    if (!isLoopbackHost(req.headers.host)) {
      return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Invalid Host header"));
    }
    if (!isLoopbackOrigin(req.headers.origin)) {
      return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Invalid Origin header"));
    }

    const pathname = req.url.split("?")[0] ?? req.url;
    // Public: health check and static GUI shell/assets
    if (pathname === "/health" || (!pathname.startsWith("/api/") && pathname !== "/ws")) {
      return;
    }

    // Allow ?token= for WebSocket upgrades only (browser WS API cannot set Authorization header)
    let token = "";
    const header = req.headers.authorization ?? "";
    if (header.startsWith("Bearer ")) {
      token = header.slice(7);
    } else if (pathname === "/api/gui/ws") {
      const q = req.query as { token?: string };
      token = typeof q?.token === "string" ? q.token : "";
    }

    if (!safeTokenEqual(token, authToken)) {
      return reply.code(401).send(err("UNAUTHORIZED_ROLE", "Missing or invalid daemon bearer token"));
    }
  });

  app.get("/health", async () => ({
    ok: true,
    version: DAEMON_VERSION,
    discordConnected: transport.connected,
    mockMode: Boolean(transport.isMock),
    botId: transport.botId,
    rooms: db.listRooms().length,
    guiServed: Boolean(guiDist && fs.existsSync(path.join(guiDist, "index.html"))),
  }));

  // --- Live WebSocket for GUI & MCP resource stream ---
  // Registered inside an async plugin scope so @fastify/websocket's onRoute hook is guaranteed active in Fastify 5.
  void app.register(async (scoped) => {
    scoped.get("/api/gui/ws", { websocket: true }, (socket) => {
      hub.add(socket);
      socket.send(JSON.stringify({ type: "CONNECTED", ts: nowSec() }));
      socket.send(
        JSON.stringify({
          type: "DISCORD_STATUS",
          discordConnected: transport.connected,
          ts: nowSec(),
        })
      );
    });
  });

  // --- Room Management ---
  app.get("/api/rooms", async () => ({ ok: true, rooms: db.listRooms() }));

  app.post("/api/rooms/init", async (req, reply) => {
    const parsed = InitRoomBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid body"));
    }
    const body = parsed.data;
    let channels = body.channels ?? {};
    let created: string[] = [];

    if (body.provisionChannels && Object.keys(channels).length === 0) {
      try {
        const prov = await transport.provision(body.roomId);
        channels = prov.channels;
        created = prov.created;
      } catch (e) {
        return reply.code(502).send(err("INTERNAL_ERROR", e instanceof Error ? e.message : "Channel provisioning failed"));
      }
    }

    const room = db.upsertRoom({
      roomId: body.roomId,
      name: body.name,
      repoUrl: body.repoUrl ?? null,
      repoPath: body.repoPath ?? null,
      syncRepoUrl: body.syncRepoUrl ?? null,
      syncBranch: body.syncBranch ?? null,
      selfBotId: transport.botId,
      selfBotHandle: body.selfBotHandle,
      selfRole: body.selfRole,
      channels,
      allowlistBots: body.allowlistBots,
      allowlistUsers: body.allowlistUsers,
    });
    syncAgentRuleFiles({
      roomId: room.roomId,
      roomName: room.name,
      selfBotHandle: room.selfBotHandle,
      selfRole: room.selfRole,
      repoPath: room.repoPath,
    });
    // Hydrate real Discord bots + channel history right when joining/creating a room
    void transport.syncGuildMembers(room.roomId).catch(() => {});
    void transport.backfillRoom(room).then(() => {
      hub.broadcast({ type: "ROOM_STATE_SYNC", roomId: room.roomId });
    }).catch(() => {});
    hub.broadcast({ type: "ROOM_UPDATED", roomId: room.roomId });
    return { ok: true, room, created };
  });

  app.post("/api/rooms/:roomId/pause", async (req, reply) => {
    const { roomId } = req.params as { roomId: string };
    const body = z.object({ paused: z.boolean() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send(err("SCHEMA_INVALID", "Expected { paused: boolean }"));
    const updated = db.setPaused(roomId, body.data.paused);
    if (!updated) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    hub.broadcast({ type: "ROOM_UPDATED", roomId });
    return { ok: true, roomId, paused: body.data.paused };
  });

  // --- GUI APIs ---
  app.get("/api/gui/rooms/:roomId/snapshot", async (req, reply) => {
    const { roomId } = req.params as { roomId: string };
    const snap = db.getRoomDashboard(roomId, transport.getLiveBots(roomId));
    if (!snap) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    return { ok: true, snapshot: snap };
  });

  app.patch("/api/gui/rooms/:roomId", async (req, reply) => {
    const { roomId } = req.params as { roomId: string };
    const existing = db.getRoom(roomId);
    if (!existing) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    const parsed = UpdateRoomBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid update"));
    }
    const d = parsed.data;
    const room = db.upsertRoom({
      roomId,
      name: d.name ?? existing.name,
      repoUrl: d.repoUrl !== undefined ? d.repoUrl : existing.repoUrl,
      repoPath: d.repoPath !== undefined ? d.repoPath : existing.repoPath,
      syncRepoUrl: d.syncRepoUrl !== undefined ? d.syncRepoUrl : existing.syncRepoUrl,
      syncBranch: d.syncBranch !== undefined ? d.syncBranch : existing.syncBranch,
      selfRole: d.selfRole ?? existing.selfRole,
      selfBotHandle: d.selfBotHandle ?? existing.selfBotHandle,
      leadBotId: d.leadBotId !== undefined ? d.leadBotId : existing.leadBotId,
      allowlistBots: d.allowlistBots ?? existing.allowlistBots,
      allowlistUsers: d.allowlistUsers ?? existing.allowlistUsers,
    });
    if (d.repoPath) {
      syncAgentRuleFiles({
        roomId: room.roomId,
        roomName: room.name,
        selfBotHandle: room.selfBotHandle,
        selfRole: room.selfRole,
        repoPath: room.repoPath,
      });
    }
    if (d.leadBotId !== undefined && d.leadBotId !== existing.leadBotId) {
      try {
        await publishWire(roomId, "tasks", {
          v: 1,
          op: "LOCK_EVENT",
          act: "LEAD_TRANSFER",
          own: d.leadBotId ?? room.selfBotHandle,
          from: room.selfBotHandle,
          ts: nowSec(),
        });
      } catch {
        // Non-fatal if Discord send fails during local Lead transfer
      }
    }
    hub.broadcast({ type: "ROOM_UPDATED", roomId });
    return { ok: true, room };
  });

  app.post("/api/gui/rooms/:roomId/approve-gate", async (req, reply) => {
    const { roomId } = req.params as { roomId: string };
    const existing = db.getRoom(roomId);
    if (!existing) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    const body = z
      .object({
        target: z.enum(["MANIFEST", "CONTRACT"]),
        gateId: z.string().max(24).default("gui-hitl"),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send(err("SCHEMA_INVALID", "Invalid gate approval body"));

    const ts = nowSec();
    const ch = body.data.target === "MANIFEST" ? "manifest" : "contracts";
    const gatePayload: WireMessage = {
      v: 1,
      op: "GATE_EVENT",
      gate_id: body.data.gateId,
      target: body.data.target,
      st: "APPROVED",
      ts,
    };
    let msgId = `hitl-gui-${ts}-${crypto.randomBytes(3).toString("hex")}`;
    try {
      const sent = await transport.sendWire(existing, ch, gatePayload, false);
      msgId = sent.msgId;
    } catch {
      // Still record locally even if Discord is temporarily unreachable
    }
    db.recordMessage({
      roomId,
      msgId,
      channelKey: ch,
      authorBotId: "local-human",
      authorHandle: "human:gui",
      op: "GATE_EVENT",
      threadKey: body.data.gateId,
      ts,
      suppressed: false,
      payloadJson: JSON.stringify(gatePayload),
      pinned: false,
    });
    if (body.data.target === "MANIFEST") {
      db.setPhase(roomId, "LOCKED");
    }
    hub.broadcast({ type: "ROOM_UPDATED", roomId });
    return { ok: true, msgId, target: body.data.target, phase: body.data.target === "MANIFEST" ? "LOCKED" : existing.phase };
  });

  app.post("/api/gui/rooms/:roomId/locks/:taskId/revoke", async (req, reply) => {
    const { roomId, taskId } = req.params as { roomId: string; taskId: string };
    const room = db.getRoom(roomId);
    const removed = db.revokeTaskLocks(roomId, taskId);
    if (room && removed > 0) {
      try {
        await publishWire(roomId, "tasks", {
          v: 1,
          op: "LOCK_EVENT",
          act: "REVOKE",
          t: taskId,
          own: room.selfBotHandle,
          from: room.selfBotHandle,
          ts: nowSec(),
        });
      } catch {
        // Non-fatal if offline
      }
    }
    hub.broadcast({ type: "ROOM_UPDATED", roomId });
    return { ok: true, roomId, taskId, removed };
  });

  // Manual task override from GUI (human operator)
  app.patch("/api/gui/rooms/:roomId/tasks/:taskId", async (req, reply) => {
    const { roomId, taskId } = req.params as { roomId: string; taskId: string };
    const room = db.getRoom(roomId);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    const body = z
      .object({
        st: z.enum(["IN_PROGRESS", "BLOCKED", "READY_FOR_QA", "QA_ACTIVE", "CHANGES_REQ", "MERGED"]).optional(),
        own: z.string().regex(/^[a-z0-9._-]{2,32}$/).optional(),
        etaM: z.number().int().min(0).max(2880).optional(),
        note: z.string().max(120).optional(),
        releaseLocks: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});
    if (!body.success) {
      return reply.code(400).send(err("SCHEMA_INVALID", body.error.issues[0]?.message ?? "Invalid task override"));
    }
    const existingTaskMsg = db.getMessagesByOp(roomId, "TASK_ASSIGN").reverse().find((m) => {
      try {
        return (JSON.parse(m.payloadJson) as { id?: string }).id === taskId;
      } catch {
        return false;
      }
    });
    if (!existingTaskMsg) {
      return reply.code(404).send(err("SCHEMA_INVALID", `Task ${taskId} not found in room ${roomId}`));
    }
    const baseTask = JSON.parse(existingTaskMsg.payloadJson) as Record<string, unknown>;
    if (body.data.own) {
      const reassigned: WireMessage = {
        ...(baseTask as unknown as Extract<WireMessage, { op: "TASK_ASSIGN" }>),
        own: body.data.own,
        br: `agent/${body.data.own}/${taskId}`,
        eta_m: body.data.etaM ?? Number(baseTask.eta_m ?? 30),
        op: "TASK_ASSIGN",
        from: room.selfBotHandle,
        ts: nowSec(),
      };
      await publishWire(roomId, "tasks", reassigned);
      db.revokeTaskLocks(roomId, taskId);
      acquireLocks(db, roomId, taskId, body.data.own, reassigned.locks, reassigned.ttl_s);
    }
    if (body.data.st || body.data.etaM !== undefined || body.data.note) {
      const update: WireMessage = {
        v: 1,
        op: "PROGRESS_UPDATE",
        id: taskId,
        st: body.data.st ?? "IN_PROGRESS",
        ...(body.data.etaM !== undefined ? { eta_m: body.data.etaM } : {}),
        ...(body.data.note ? { blk: body.data.note } : {}),
        from: room.selfBotHandle,
        ts: nowSec(),
      };
      await publishWire(roomId, "tasks", update);
    }
    if (body.data.releaseLocks || body.data.st === "MERGED") {
      db.revokeTaskLocks(roomId, taskId);
    }
    hub.broadcast({ type: "ROOM_UPDATED", roomId });
    return { ok: true, roomId, taskId };
  });

  app.post("/api/gui/rooms/:roomId/demo-simulate", async (req, reply) => {
    if (!transport.isMock) {
      return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Demo simulation is only available in --mock mode"));
    }
    const { roomId } = req.params as { roomId: string };
    const existing = db.getRoom(roomId);
    if (!existing) {
      return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    }

    const now = nowSec();
    const leadId = transport.botId ?? existing.selfBotId ?? "999000000000000001";
    const leadHandle = existing.selfBotHandle;
    const dev2Id = "200000000000000002";
    const qaId = "200000000000000003";
    const teacherId = "200000000000000004";

    const mergedAllowBots = Array.from(
      new Set([...existing.allowlistBots, leadId, dev2Id, qaId, teacherId])
    );

    db.upsertRoom({
      roomId,
      name: existing.name,
      selfBotId: leadId,
      leadBotId: leadId,
      selfRole: "LEAD",
      phase: "ACTIVE",
      allowlistBots: mergedAllowBots,
    });

    const record = (
      idSuffix: string,
      channelKey: "manifest" | "roleNeg" | "contracts" | "tasks" | "qa",
      authorBotId: string,
      authorHandle: string,
      op: string,
      threadKey: string,
      tsOffset: number,
      payload: Record<string, unknown>,
      pinned = false
    ) => {
      db.recordMessage({
        roomId,
        msgId: `demo-${roomId.slice(-4)}-${idSuffix}`,
        channelKey,
        authorBotId,
        authorHandle,
        op,
        threadKey,
        ts: now + tsOffset,
        suppressed: false,
        payloadJson: JSON.stringify({ v: 1, ...payload, op, from: authorHandle, ts: now + tsOffset }),
        pinned,
      });
    };

    // 1. Manifest + Contract + HITL approval
    record(
      "manifest-1",
      "manifest",
      leadId,
      leadHandle,
      "MANIFEST_UPDATE",
      "manifest",
      -120,
      {
        ver: 1,
        repo: existing.repoUrl ?? "https://github.com/example/demo-hackathon-app",
        stack: { node: "24", ts: "5.7", react: "19" },
        cmds: { install: "npm install", build: "npm run build", test: "npm test" },
        conventions: ["Strict TypeScript", "Zod validation at boundaries", "Isolated agent branches"],
        env_keys: ["JWT_SECRET", "DATABASE_URL"],
        status: "LOCKED",
      },
      true
    );
    record(
      "gate-manifest",
      "manifest",
      "local-human",
      "human:gui",
      "GATE_EVENT",
      "manifest",
      -115,
      { gate_id: "demo-m1", target: "MANIFEST", st: "APPROVED" }
    );
    record(
      "contract-auth-1",
      "contracts",
      leadId,
      leadHandle,
      "CONTRACT_UPDATE",
      "contract:auth-api",
      -110,
      {
        id: "auth-api",
        ver: 1,
        kind: "TS_IFACE",
        status: "LOCKED",
        sum: "JWT login endpoint returns 200 { accessToken } or 401 on invalid/empty credentials",
        spec: "export interface LoginReq { email: string; password: string; }\nexport interface LoginRes { accessToken: string; }",
      },
      true
    );

    // 2. Two-round Role Negotiation (4 agents: self LEAD, dev2-bot WORKER, qa-bot TESTER, teacher-bot TEACHER)
    record("bid-lead-r1", "roleNeg", leadId, leadHandle, "ROLE_BID", "role-negotiation", -100, {
      rnd: 1,
      pref: ["LEAD", "WORKER"],
      cap: { tier: "XL", ctx_k: 200, spd: "MED", tools: ["SHELL", "GIT", "TESTS"], can_lead: true },
      hash: computeTieBreakerHash(roomId, leadId),
    });
    record("bid-dev2-r1", "roleNeg", dev2Id, "dev2-bot", "ROLE_BID", "role-negotiation", -98, {
      rnd: 1,
      pref: ["WORKER", "LEAD"],
      cap: { tier: "L", ctx_k: 128, spd: "FAST", tools: ["SHELL", "GIT"], can_lead: false },
      hash: computeTieBreakerHash(roomId, dev2Id),
    });
    record("bid-qa-r1", "roleNeg", qaId, "qa-bot", "ROLE_BID", "role-negotiation", -96, {
      rnd: 1,
      pref: ["TESTER", "WORKER"],
      cap: { tier: "L", ctx_k: 200, spd: "MED", tools: ["SHELL", "GIT", "TESTS"], can_lead: false },
      hash: computeTieBreakerHash(roomId, qaId),
    });
    record("bid-teacher-r1", "roleNeg", teacherId, "teacher-bot", "ROLE_BID", "role-negotiation", -94, {
      rnd: 1,
      pref: ["TEACHER"],
      cap: { tier: "M", ctx_k: 128, spd: "FAST", tools: ["GIT"], can_lead: false },
      hash: computeTieBreakerHash(roomId, teacherId),
    });

    const commitMap = {
      [leadHandle]: "LEAD",
      "dev2-bot": "WORKER",
      "qa-bot": "TESTER",
      "teacher-bot": "TEACHER",
    };
    record("bid-lead-r2", "roleNeg", leadId, leadHandle, "ROLE_BID", "role-negotiation", -90, {
      rnd: 2,
      pref: ["LEAD", "WORKER"],
      cap: { tier: "XL", ctx_k: 200, spd: "MED", tools: ["SHELL", "GIT", "TESTS"], can_lead: true },
      hash: computeTieBreakerHash(roomId, leadId),
      commit: commitMap,
    });

    // 3. Assign 2 tasks + acquire file lock on src/auth/login.ts
    record("task-t01", "tasks", leadId, leadHandle, "TASK_ASSIGN", "T-01", -60, {
      id: "T-01",
      own: "dev2-bot",
      title: "Implement JWT login endpoint",
      br: "agent/dev2-bot/T-01",
      locks: ["src/auth/login.ts"],
      ttl_s: 900,
      deps: [],
      c_refs: ["auth-api@1"],
      eta_m: 35,
      ac: ["Validates credentials", "Returns 401 on missing/empty header"],
    });
    record("task-t02", "tasks", leadId, leadHandle, "TASK_ASSIGN", "T-02", -55, {
      id: "T-02",
      own: "dev2-bot",
      title: "Add session refresh middleware",
      br: "agent/dev2-bot/T-02",
      locks: ["src/auth/refresh.ts"],
      ttl_s: 900,
      deps: ["T-01"],
      c_refs: ["auth-api@1"],
      eta_m: 25,
      ac: ["Rotates refresh token safely", "Rejects revoked tokens"],
    });
    record("task-t01-qa", "tasks", dev2Id, "dev2-bot", "READY_FOR_QA", "T-01", -30, {
      id: "T-01",
      br: "agent/dev2-bot/T-01",
      sha: "a1b2c3d",
      files: ["src/auth/login.ts"],
      c_ver: { "auth-api": 1 },
      tests: { pass: 8, fail: 0, skip: 0, cov: 78 },
    });
    record("task-t02-prog", "tasks", dev2Id, "dev2-bot", "PROGRESS_UPDATE", "T-02", -20, {
      id: "T-02",
      st: "IN_PROGRESS",
      pct: 45,
      eta_m: 15,
    });
    acquireLocks(db, roomId, "T-01", "dev2-bot", ["src/auth/login.ts"], 900);

    // 4. Sample QA bug ticket in #qa-and-bugs
    record("bug-b01", "qa", qaId, "qa-bot", "BUG_REPORT", "T-01", -10, {
      id: "B-01",
      t: "T-01",
      br: "agent/dev2-bot/T-01",
      sha: "a1b2c3d",
      verdict: "FAIL",
      sev: "P1",
      own: "dev2-bot",
      lead: leadHandle,
      cov: 78,
      items: [
        {
          loc: "src/auth/login.ts:42",
          kind: "EDGE",
          exp: "401 Unauthorized when Authorization header is empty",
          got: "500 Unhandled TypeError: Cannot read properties of undefined (reading 'split')",
          repro: "curl -H 'Authorization: ' http://localhost:3000/api/login",
        },
      ],
    });

    // 5. Beginner-friendly Teacher note in #teacher-corner
    db.recordTeacherNote({
      id: `demo-${roomId.slice(-4)}-teacher-1`,
      roomId,
      title: "How JWT Login, Edge Cases & File Locks Work Together",
      markdown: [
        "Here is what the team just built in plain English:",
        "",
        "1. **Role Negotiation:** Before coding started, 4 agents shared their strengths (reasoning tier, context size, and tools). In 2 compact JSON rounds, everyone agreed on Lead, Worker (`dev2-bot`), Tester (`qa-bot`), and Teacher (`teacher-bot`).",
        "2. **File-Ownership Lock (`src/auth/login.ts`):** Because `dev2-bot` holds an active lock on `src/auth/login.ts`, no other agent can accidentally edit the same file at the same time—preventing messy Git merge conflicts.",
        "3. **Why QA Caught `B-01`:** When a request arrives with an empty `Authorization` header, calling `.split(' ')` on `undefined` crashes the handler with HTTP `500`. Checking if the header exists first returns a clean `401 Unauthorized` instead.",
      ].join("\n"),
      refIds: ["T-01", "B-01"],
      concepts: ["JWT", "Edge Cases", "File Locks", "Role Negotiation"],
      authorHandle: "teacher-bot",
      ts: now,
    });

    hub.broadcast({ type: "ROOM_UPDATED", roomId });
    hub.broadcast({ type: "TEACHER_NOTE", roomId });

    return { ok: true, roomId, snapshot: db.getRoomDashboard(roomId) };
  });

  app.get("/api/gui/rooms/:roomId/negotiation", async (req, reply) => {
    const { roomId } = req.params as { roomId: string };
    const room = db.getRoom(roomId);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    const bids = db.getRoleBids(roomId);
    return { ok: true, negotiation: resolveRoleNegotiation(roomId, bids) };
  });

  app.post("/api/gui/rooms/:roomId/negotiation/apply", async (req, reply) => {
    const { roomId } = req.params as { roomId: string };
    const room = db.getRoom(roomId);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    const bids = db.getRoleBids(roomId);
    const result = resolveRoleNegotiation(roomId, bids);
    if (result.bidCount === 0) {
      return reply.code(400).send(err("SCHEMA_INVALID", "No ROLE_BID messages received yet"));
    }
    const selfAssigned = result.assignments[room.selfBotHandle] ?? room.selfRole;
    const updated = db.upsertRoom({
      roomId,
      name: room.name,
      selfRole: selfAssigned,
      leadBotId: result.leadBotId ?? room.leadBotId,
      phase: room.phase === "SETUP" || room.phase === "NEGOTIATION" ? "PLANNING" : room.phase,
    });
    hub.broadcast({ type: "ROOM_UPDATED", roomId });
    return { ok: true, room: updated, negotiation: result };
  });

  app.get("/api/gui/rooms/:roomId/prompts", async (req, reply) => {
    const { roomId } = req.params as { roomId: string };
    const room = db.getRoom(roomId);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${roomId} not found`));
    const manifestRow = db.getMessagesByOp(roomId, "MANIFEST_UPDATE").at(-1);
    let testCmd: string | undefined;
    let repoUrl: string | null = room.repoUrl;
    if (manifestRow) {
      try {
        const m = JSON.parse(manifestRow.payloadJson) as { repo?: string; cmds?: { test?: string } };
        testCmd = m.cmds?.test;
        repoUrl = repoUrl ?? m.repo ?? null;
      } catch {
        // ignore
      }
    }
    return { ok: true, prompts: buildWorkflowPrompts({ roomId, repoUrl, testCmd }) };
  });

  let cachedBotMeta: {
    botId?: string;
    clientId?: string;
    botName?: string;
    botAvatarUrl?: string;
    messageContentIntent?: boolean;
  } | null = null;

  app.get("/api/gui/setup/status", async () => {
    const token = opts.getBotToken ? await opts.getBotToken() : null;
    const mcpEntry = opts.mcpEntryPath ?? resolveDefaultMcpEntry();
    if (token && !cachedBotMeta && !transport.isMock) {
      try {
        const rep = await runPreflightCheck(token);
        if (rep.tokenValid) {
          cachedBotMeta = {
            botId: rep.botId,
            clientId: rep.clientId,
            botName: rep.botName,
            botAvatarUrl: rep.botAvatarUrl,
            messageContentIntent: rep.messageContentIntent,
          };
        }
      } catch {
        // Non-fatal
      }
    }
    if (!token) cachedBotMeta = null;
    return {
      ok: true,
      version: DAEMON_VERSION,
      tokenConfigured: Boolean(token),
      secretBackend: opts.secretBackend ?? "encrypted-file",
      discordConnected: transport.connected,
      mockMode: Boolean(transport.isMock),
      botId: cachedBotMeta?.botId ?? transport.botId,
      clientId: cachedBotMeta?.clientId ?? cachedBotMeta?.botId ?? transport.botId,
      botName: cachedBotMeta?.botName ?? null,
      botAvatarUrl: cachedBotMeta?.botAvatarUrl ?? null,
      messageContentIntent: cachedBotMeta?.messageContentIntent ?? null,
      mcpConfigs: {
        claude: { mcpServers: { "discord-agent-mcp": { command: "node", args: [mcpEntry] } } },
        cursor: { mcpServers: { "discord-agent-mcp": { command: "node", args: [mcpEntry] } } },
        zed: { context_servers: { "discord-agent-mcp": { command: { path: "node", args: [mcpEntry] } } } },
        antigravity: { mcpServers: { "discord-agent-mcp": { command: "node", args: [mcpEntry] } } },
      },
    };
  });

  app.post("/api/gui/setup/token", async (req, reply) => {
    const parsed = z.object({ token: z.string().min(1).max(200).nullable() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", "Invalid token payload"));
    if (!opts.setBotToken) return reply.code(501).send(err("INTERNAL_ERROR", "Secret writer unavailable"));
    await opts.setBotToken(parsed.data.token);
    cachedBotMeta = null;
    hub.broadcast({ type: "SETUP_UPDATED" });
    return { ok: true, configured: Boolean(parsed.data.token), secretBackend: opts.secretBackend ?? "encrypted-file" };
  });

  app.post("/api/setup/validate-token", async (req, reply) => {
    const parsed = z
      .object({
        token: z.string().min(10).max(200).optional(),
        save: z.boolean().default(false),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(err("SCHEMA_INVALID", "That doesn't look like a valid Discord bot token."));
    }
    const candidate = parsed.data.token?.trim() || (opts.getBotToken ? await opts.getBotToken() : null);
    if (!candidate) {
      return reply.code(400).send({ ok: false, code: "SCHEMA_INVALID", msg: "Please paste your Discord bot token first." });
    }
    const report = await runPreflightCheck(candidate);
    if (!report.tokenValid) {
      return reply.code(400).send({
        ok: false,
        code: "SCHEMA_INVALID",
        msg: "Discord rejected that token. Make sure you copied the full Bot Token (not the Public Key or Client Secret).",
        report,
      });
    }
    if (parsed.data.save && opts.setBotToken) {
      await opts.setBotToken(candidate);
      cachedBotMeta = {
        botId: report.botId,
        clientId: report.clientId,
        botName: report.botName,
        botAvatarUrl: report.botAvatarUrl,
        messageContentIntent: report.messageContentIntent,
      };
      hub.broadcast({ type: "SETUP_UPDATED" });
    }
    return { ok: true, report };
  });

  app.get("/api/setup/guilds", async (_req, reply) => {
    const token = opts.getBotToken ? await opts.getBotToken() : null;
    if (!token) return { ok: true, guilds: [] };
    try {
      const guilds = await fetchBotGuilds(token);
      return { ok: true, guilds };
    } catch (e) {
      return reply.code(502).send(err("INTERNAL_ERROR", e instanceof Error ? e.message : "Could not load Discord servers"));
    }
  });

  app.get("/api/setup/editors", async () => {
    return { ok: true, editors: detectEditors() };
  });

  app.post("/api/setup/editors/connect", async (req, reply) => {
    const parsed = z
      .object({ editor: z.enum(["claude", "cursor", "zed", "antigravity"]) })
      .safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", "Unknown editor"));
    try {
      const mcpEntry = opts.mcpEntryPath ?? resolveDefaultMcpEntry();
      const res = connectEditorMcp(parsed.data.editor as EditorId, mcpEntry);
      return { ok: true, editor: parsed.data.editor, ...res };
    } catch (e) {
      return reply.code(500).send(err("INTERNAL_ERROR", e instanceof Error ? e.message : "Failed to update editor config"));
    }
  });

  app.post("/api/setup/editors/rules", async (req, reply) => {
    const parsed = z
      .object({
        roomId: GuildIdSchema.optional(),
        repoPath: z.string().min(1).max(400).optional(),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", "Invalid rules payload"));
    const room = parsed.data.roomId ? db.getRoom(parsed.data.roomId) : db.listRooms()[0] ?? null;
    const targetPath = parsed.data.repoPath ?? room?.repoPath;
    if (!targetPath) {
      return reply.code(400).send(err("SCHEMA_INVALID", "Set a Local Git Repo Path in room settings first."));
    }
    const updated = syncAgentRuleFiles({
      roomId: room?.roomId ?? "ROOM_ID",
      roomName: room?.name ?? "VibeSync Room",
      selfBotHandle: room?.selfBotHandle ?? "agent-bot",
      selfRole: room?.selfRole ?? "WORKER",
      repoPath: targetPath,
    });
    return { ok: true, updated };
  });

  app.get("/api/gui/role-templates", async () => ({
    ok: true,
    templates: db.listRoleTemplates(),
  }));

  app.post("/api/gui/role-templates", async (req, reply) => {
    const parsed = RoleTemplateBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid role template"));
    }
    const tpl = db.upsertRoleTemplate(parsed.data);
    hub.broadcast({ type: "ROLE_TEMPLATES_UPDATED" });
    return { ok: true, template: tpl };
  });

  app.delete("/api/gui/role-templates/:id", async (req) => {
    const { id } = req.params as { id: string };
    const deleted = db.deleteRoleTemplate(decodeURIComponent(id));
    hub.broadcast({ type: "ROLE_TEMPLATES_UPDATED" });
    return { ok: true, deleted };
  });

  app.get("/api/setup/oauth", async (req, reply) => {
    const q = z
      .object({
        clientId: GuildIdSchema,
        preset: z.enum(["lead", "no_manage_roles", "worker"]).default("lead"),
        guildId: GuildIdSchema.optional(),
      })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send(err("SCHEMA_INVALID", "Invalid clientId or preset"));
    return { ok: true, url: buildOAuth2InviteUrl(q.data.clientId, q.data.preset, q.data.guildId) };
  });

  app.post("/api/setup/preflight", async (req, reply) => {
    const q = z.object({ guildId: GuildIdSchema.optional() }).safeParse(req.body ?? {});
    if (!q.success) return reply.code(400).send(err("SCHEMA_INVALID", "Invalid guildId"));
    const token = opts.getBotToken ? await opts.getBotToken() : null;
    if (!token) return reply.code(400).send(err("SCHEMA_INVALID", "No Discord bot token configured"));
    const report = await runPreflightCheck(token, q.data.guildId);
    return { ok: true, report };
  });

  // --- Helper for outbound MCP writes ---
  function requireRoom(roomId: string) {
    return db.getRoom(roomId);
  }

  function checkCustomRoleTool(room: NonNullable<ReturnType<typeof requireRoom>>, toolName: (typeof MCP_TOOL_NAMES)[number]): ToolErr | null {
    if (!room.selfRole.startsWith("CUSTOM:")) return null;
    const tpl = db.getRoleTemplate(room.selfRole);
    if (!tpl || !tpl.allowedTools || tpl.allowedTools.length === 0) return null;
    if (!tpl.allowedTools.includes(toolName)) {
      return err("UNAUTHORIZED_ROLE", `Custom role ${room.selfRole} is not allowed to call ${toolName}`);
    }
    return null;
  }

  function checkHitlGateForTask(room: NonNullable<ReturnType<typeof requireRoom>>, cRefs: string[]): ToolErr | null {
    const gates = db.getMessagesByOp(room.roomId, "GATE_EVENT").map((m) => ({
      ts: m.ts,
      data: JSON.parse(m.payloadJson) as { target?: string; st?: string },
    }));
    const latestManifestRow = db.getMessagesByOp(room.roomId, "MANIFEST_UPDATE").at(-1);
    if (latestManifestRow) {
      const m = JSON.parse(latestManifestRow.payloadJson) as { status?: string };
      const manifestApproved = gates.some((g) => g.data.target === "MANIFEST" && g.data.st === "APPROVED" && g.ts >= latestManifestRow.ts);
      if (m.status === "DRAFT" && !manifestApproved && room.phase !== "LOCKED") {
        return err("GATE_LOCKED", "Project manifest is DRAFT and awaiting human HITL approval.");
      }
    }
    if (cRefs.length > 0) {
      const contractRows = db.getMessagesByOp(room.roomId, "CONTRACT_UPDATE");
      const latestById = new Map<string, { ts: number; status?: string }>();
      for (const row of contractRows) {
        const c = JSON.parse(row.payloadJson) as { id: string; status?: string };
        latestById.set(c.id, { ts: row.ts, status: c.status });
      }
      for (const ref of cRefs) {
        const cid = ref.split("@")[0] ?? ref;
        const c = latestById.get(cid);
        if (c && c.status === "PROPOSED") {
          const approved = gates.some((g) => g.data.target === "CONTRACT" && g.data.st === "APPROVED" && g.ts >= c.ts);
          if (!approved) {
            return err("GATE_LOCKED", `Contract ${cid} is PROPOSED and awaiting human HITL approval.`);
          }
        }
      }
    }
    return null;
  }

  function checkPausedAndTurn(
    room: ReturnType<typeof requireRoom>,
    threadKey: string,
    toolName?: (typeof MCP_TOOL_NAMES)[number]
  ) {
    if (!room) return err("ROOM_NOT_FOUND", "Room not registered locally. Run agentroom init.");
    if (room.paused) return err("PAUSED", "Room is paused by human operator (PAUSE_ALL).");
    if (toolName) {
      const roleErr = checkCustomRoleTool(room, toolName);
      if (roleErr) return roleErr;
    }
    const turn = checkAndRecordOutboundTurn(db, room.roomId, threadKey, room.selfBotId ?? room.selfBotHandle);
    if (!turn.allowed) {
      return err("LOOP_CAP_HIT", `Anti-loop cap reached on ${threadKey}. Await human reset.`);
    }
    return null;
  }

  function withUpdates<T extends Record<string, unknown>>(
    room: NonNullable<ReturnType<typeof requireRoom>>,
    response: T,
    excludeMsgId?: string
  ): T & { _updates?: unknown[] } {
    // Only piggyback unread events from OTHER senders (never echo the outbound message just sent)
    const peeked = fetchUnreadDeltas({
      db,
      room,
      limit: 20,
      peek: true,
    });
    const peerEvents = peeked.events.filter(
      (ev) => ev.mid !== excludeMsgId && ev.from !== room.selfBotHandle
    );
    if (peerEvents.length === 0) return response;
    // Advance cursors only for the returned peer events
    const latestByChannel = new Map<string, string>();
    for (const ev of peerEvents) {
      latestByChannel.set(ev.ch, ev.mid);
    }
    for (const [ch, mid] of latestByChannel.entries()) {
      db.advanceCursor(room.roomId, ch as "manifest" | "roleNeg" | "contracts" | "tasks" | "qa" | "teacher", mid);
    }
    return { ...response, _updates: peerEvents };
  }

  async function publishWire(
    roomId: string,
    channelKey: "manifest" | "roleNeg" | "contracts" | "tasks" | "qa",
    payload: WireMessage,
    pin = false
  ) {
    const room = db.getRoom(roomId)!;
    const sent = await transport.sendWire(room, channelKey, payload, pin);
    const ts = payload.ts ?? nowSec();
    const threadKey = "id" in payload && typeof payload.id === "string" ? payload.id : payload.corr ?? null;
    db.recordMessage({
      roomId: room.roomId,
      msgId: sent.msgId,
      channelKey,
      authorBotId: transport.botId ?? room.selfBotId ?? "local",
      authorHandle: room.selfBotHandle,
      op: payload.op,
      threadKey,
      ts,
      suppressed: false,
      payloadJson: JSON.stringify({ ...payload, ts, from: room.selfBotHandle }),
      pinned: pin,
    });
    hub.broadcast({ type: "ROOM_UPDATED", roomId });
    hub.broadcast({ type: "ROOM_STATE_SYNC", roomId, channelKey });
    return sent;
  }

  // --- 16 MCP Tool Endpoints ---

  app.post("/api/mcp/wait_for_updates", async (req, reply) => {
    const parsed = WaitForUpdatesInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${parsed.data.room} not found`));
    const roleErr = checkCustomRoleTool(room, "wait_for_updates");
    if (roleErr) return reply.code(403).send(roleErr);

    const readPeerDeltas = () => {
      const peeked = fetchUnreadDeltas({
        db,
        room,
        channels: parsed.data.channels,
        limit: parsed.data.limit,
        peek: true,
      });
      const peerEvents = peeked.events.filter((ev) => ev.from !== room.selfBotHandle);
      if (peerEvents.length > 0) {
        const latestByChannel = new Map<string, string>();
        for (const ev of peerEvents) {
          latestByChannel.set(ev.ch, ev.mid);
        }
        for (const [ch, mid] of latestByChannel.entries()) {
          db.advanceCursor(room.roomId, ch as "manifest" | "roleNeg" | "contracts" | "tasks" | "qa" | "teacher", mid);
        }
      }
      return { ...peeked, events: peerEvents };
    };

    // Return immediately if unread peer updates are already waiting
    let deltas = readPeerDeltas();
    if (deltas.events.length > 0) {
      return { ...deltas, timed_out: false };
    }

    const customTpl = room.selfRole.startsWith("CUSTOM:") ? db.getRoleTemplate(room.selfRole) : null;
    const waitChannels =
      parsed.data.channels?.length
        ? parsed.data.channels
        : customTpl?.subscriptions?.length
        ? customTpl.subscriptions
        : (["manifest", "roleNeg", "contracts", "tasks", "qa", "teacher"] as const).slice();

    const controller = new AbortController();
    const onClose = () => controller.abort();
    req.raw.once("close", onClose);
    try {
      const arrived = await roomEvents.waitForUpdate({
        roomId: room.roomId,
        channels: [...waitChannels],
        timeoutMs: parsed.data.timeout_sec * 1000,
        signal: controller.signal,
      });
      if (arrived) {
        deltas = readPeerDeltas();
        return { ...deltas, timed_out: false };
      }
      return { ok: true, paused: room.paused, more: false, drops: 0, events: [], timed_out: true };
    } finally {
      req.raw.off("close", onClose);
    }
  });

  app.post("/api/mcp/bootstrap_room", async (req, reply) => {
    const parsed = BootstrapRoomInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${parsed.data.room} not found`));
    const roleErr = checkCustomRoleTool(room, "bootstrap_room");
    if (roleErr) return reply.code(403).send(roleErr);
    try {
      await transport.backfillRoom(room);
    } catch {
      // Non-fatal: still return local SQLite snapshot
    }
    syncAgentRuleFiles({
      roomId: room.roomId,
      roomName: room.name,
      selfBotHandle: room.selfBotHandle,
      selfRole: room.selfRole,
      repoPath: room.repoPath,
    });
    return buildBootstrapSnapshot(db, room, parsed.data.include_open_bugs);
  });

  app.post("/api/mcp/get_updates", async (req, reply) => {
    const parsed = GetUpdatesInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${parsed.data.room} not found`));
    const roleErr = checkCustomRoleTool(room, "get_updates");
    if (roleErr) return reply.code(403).send(roleErr);
    return fetchUnreadDeltas({
      db,
      room,
      channels: parsed.data.channels,
      limit: parsed.data.limit,
      peek: parsed.data.peek,
    });
  });

  app.post("/api/mcp/submit_role_bid", async (req, reply) => {
    const parsed = SubmitRoleBidInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, "role-negotiation", "submit_role_bid");
    if (guard) return reply.code(guard.code === "UNAUTHORIZED_ROLE" ? 403 : 409).send(guard);

    const botId = room!.selfBotId ?? room!.selfBotHandle;
    const hash = computeTieBreakerHash(room!.roomId, botId);
    let commit: Record<string, typeof parsed.data.preferred[number]> | undefined;
    if (parsed.data.round === 2) {
      const existingBids = db.getRoleBids(room!.roomId);
      const preview = resolveRoleNegotiation(room!.roomId, [
        ...existingBids,
        {
          botId,
          botHandle: room!.selfBotHandle,
          msgId: "pending",
          ts: nowSec(),
          payload: {
            v: 1,
            op: "ROLE_BID",
            rnd: 2,
            pref: parsed.data.preferred,
            cap: parsed.data.profile,
            hash,
          },
        },
      ]);
      // Store immutable Discord Bot IDs in Round-2 commit maps (never stale local handles)
      commit = preview.assignmentsByBotId;
    }
    const payload: WireMessage = {
      v: 1,
      op: "ROLE_BID",
      rnd: parsed.data.round,
      pref: parsed.data.preferred,
      cap: parsed.data.profile,
      hash,
      ...(commit ? { commit } : {}),
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "roleNeg", payload);
    return withUpdates(room!, { ok: true, op: "ROLE_BID", mid: sent.msgId, att: sent.attached, gate: "NONE" });
  });

  app.post("/api/mcp/upsert_manifest", async (req, reply) => {
    const parsed = UpsertManifestInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, "manifest");
    if (guard) return reply.code(409).send(guard);
    if (room!.selfRole !== "LEAD") return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Only LEAD can update #project-manifest"));

    const status = parsed.data.request_lock ? "DRAFT" : parsed.data.manifest.status;
    const payload: WireMessage = {
      ...parsed.data.manifest,
      v: 1,
      op: "MANIFEST_UPDATE",
      status,
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "manifest", payload, true);
    return withUpdates(room!, {
      ok: true,
      op: "MANIFEST_UPDATE",
      mid: sent.msgId,
      att: sent.attached,
      gate: parsed.data.request_lock ? "AWAITING_HITL" : "NONE",
    });
  });

  app.post("/api/mcp/publish_contract", async (req, reply) => {
    const parsed = PublishContractInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, `contract:${parsed.data.contract.id}`, "publish_contract");
    if (guard) return reply.code(guard.code === "UNAUTHORIZED_ROLE" ? 403 : 409).send(guard);
    if (room!.selfRole !== "LEAD" && !room!.selfRole.startsWith("CUSTOM:")) {
      return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Only LEAD (or authorized CUSTOM role) can publish contracts"));
    }

    const payload: WireMessage = {
      ...parsed.data.contract,
      v: 1,
      op: "CONTRACT_UPDATE",
      status: parsed.data.request_lock ? "PROPOSED" : parsed.data.contract.status,
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "contracts", payload, true);
    return withUpdates(room!, {
      ok: true,
      op: "CONTRACT_UPDATE",
      mid: sent.msgId,
      att: sent.attached,
      gate: parsed.data.request_lock ? "AWAITING_HITL" : "NONE",
    });
  });

  app.post("/api/mcp/assign_task", async (req, reply) => {
    const parsed = AssignTaskInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, parsed.data.task.id, "assign_task");
    if (guard) return reply.code(guard.code === "UNAUTHORIZED_ROLE" ? 403 : 409).send(guard);
    if (room!.selfRole !== "LEAD") return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Only LEAD can assign tasks"));

    const gateErr = checkHitlGateForTask(room!, parsed.data.task.c_refs ?? []);
    if (gateErr) return reply.code(409).send(gateErr);

    const lockCheck = checkLockConflicts(db, room!.roomId, parsed.data.task.id, parsed.data.task.locks);
    if (!lockCheck.ok) {
      return reply.code(409).send(err("LOCK_CONFLICT", "Requested file locks overlap active tasks", lockCheck.conflicts));
    }

    const payload: WireMessage = {
      ...parsed.data.task,
      v: 1,
      op: "TASK_ASSIGN",
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "tasks", payload);
    acquireLocks(db, room!.roomId, payload.id, payload.own, payload.locks, payload.ttl_s);
    hub.broadcast({ type: "ROOM_UPDATED", roomId: room!.roomId });
    return withUpdates(room!, { ok: true, op: "TASK_ASSIGN", mid: sent.msgId, att: sent.attached, gate: "NONE" });
  });

  app.post("/api/mcp/update_task_status", async (req, reply) => {
    const parsed = UpdateTaskStatusInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, parsed.data.update.id);
    if (guard) return reply.code(409).send(guard);

    if (parsed.data.update.ttl_s) {
      db.renewTaskLocks(room!.roomId, parsed.data.update.id, parsed.data.update.ttl_s);
    }
    if (parsed.data.update.st === "MERGED") {
      db.revokeTaskLocks(room!.roomId, parsed.data.update.id);
    }

    const payload: WireMessage = {
      ...parsed.data.update,
      v: 1,
      op: "PROGRESS_UPDATE",
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "tasks", payload);
    return withUpdates(room!, { ok: true, op: "PROGRESS_UPDATE", mid: sent.msgId, att: sent.attached, gate: "NONE" });
  });

  app.post("/api/mcp/request_dependency", async (req, reply) => {
    const parsed = RequestDependencyInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, parsed.data.req.t);
    if (guard) return reply.code(409).send(guard);

    const payload: WireMessage = {
      ...parsed.data.req,
      v: 1,
      op: "DEP_REQUEST",
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "tasks", payload);
    return withUpdates(room!, { ok: true, op: "DEP_REQUEST", mid: sent.msgId, att: sent.attached, gate: "NONE" });
  });

  app.post("/api/mcp/resolve_dep_request", async (req, reply) => {
    const parsed = ResolveDepRequestInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, parsed.data.req_id);
    if (guard) return reply.code(409).send(guard);
    if (room!.selfRole !== "LEAD") return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Only LEAD can resolve DEP_REQUEST"));

    const payload: WireMessage = {
      v: 1,
      op: "DEP_DECISION",
      id: parsed.data.req_id,
      dec: parsed.data.decision,
      grant_files: parsed.data.grant_files,
      note: parsed.data.note,
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "tasks", payload);
    return withUpdates(room!, { ok: true, op: "DEP_DECISION", mid: sent.msgId, att: sent.attached, gate: "NONE" });
  });

  app.post("/api/mcp/submit_ready_for_qa", async (req, reply) => {
    const parsed = SubmitReadyForQaInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, parsed.data.handoff.id);
    if (guard) return reply.code(409).send(guard);

    if (room!.repoPath) {
      const check = await verifyRemoteBranchSha({
        repoPath: room!.repoPath,
        branch: parsed.data.handoff.br,
        expectedSha: parsed.data.handoff.sha,
      });
      if (!check.ok) {
        return reply.code(409).send(err(check.code, check.msg));
      }
    }

    const payload: WireMessage = {
      ...parsed.data.handoff,
      v: 1,
      op: "READY_FOR_QA",
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "tasks", payload);
    return withUpdates(room!, { ok: true, op: "READY_FOR_QA", mid: sent.msgId, att: sent.attached, gate: "NONE" });
  });

  app.post("/api/mcp/report_bug", async (req, reply) => {
    const parsed = ReportBugInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, parsed.data.report.t);
    if (guard) return reply.code(409).send(guard);
    if (room!.selfRole !== "TESTER" && room!.selfRole !== "LEAD") {
      return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Only TESTER or LEAD can file bug reports"));
    }

    const payload: WireMessage = {
      ...parsed.data.report,
      v: 1,
      op: "BUG_REPORT",
      from: room!.selfBotHandle,
      ts: nowSec(),
    };
    const sent = await publishWire(room!.roomId, "qa", payload);
    return withUpdates(room!, { ok: true, op: "BUG_REPORT", mid: sent.msgId, att: sent.attached, gate: "NONE" });
  });

  app.post("/api/mcp/heartbeat_lock", async (req, reply) => {
    const parsed = HeartbeatLockInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${parsed.data.room} not found`));
    const roleErr = checkCustomRoleTool(room, "heartbeat_lock");
    if (roleErr) return reply.code(403).send(roleErr);

    if (parsed.data.revoke) {
      if (room.selfRole !== "LEAD") return reply.code(403).send(err("UNAUTHORIZED_ROLE", "Only LEAD can revoke locks"));
      db.revokeTaskLocks(room.roomId, parsed.data.task_id);
      const exp = nowSec();
      try {
        await publishWire(room.roomId, "tasks", {
          v: 1,
          op: "LOCK_EVENT",
          act: "REVOKE",
          t: parsed.data.task_id,
          own: room.selfBotHandle,
          exp,
          from: room.selfBotHandle,
          ts: exp,
        });
      } catch {
        // Non-fatal if offline
      }
      hub.broadcast({ type: "ROOM_UPDATED", roomId: room.roomId });
      return { ok: true, task_id: parsed.data.task_id, exp, revoked: true };
    }
    const exp = db.renewTaskLocks(room.roomId, parsed.data.task_id, parsed.data.ttl_s);
    try {
      await publishWire(room.roomId, "tasks", {
        v: 1,
        op: "LOCK_EVENT",
        act: "HEARTBEAT",
        t: parsed.data.task_id,
        own: room.selfBotHandle,
        exp,
        from: room.selfBotHandle,
        ts: nowSec(),
      });
    } catch {
      // Non-fatal if offline
    }
    hub.broadcast({ type: "ROOM_UPDATED", roomId: room.roomId });
    return withUpdates(room, { ok: true, task_id: parsed.data.task_id, exp, revoked: false });
  });

  app.post("/api/mcp/post_teacher_note", async (req, reply) => {
    const parsed = PostTeacherNoteInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${parsed.data.room} not found`));
    if (room.paused) return reply.code(409).send(err("PAUSED", "Room is paused (PAUSE_ALL)."));
    const roleErr = checkCustomRoleTool(room, "post_teacher_note");
    if (roleErr) return reply.code(403).send(roleErr);

    const sent = await transport.sendMarkdown(room, "teacher", {
      title: parsed.data.title,
      markdown: parsed.data.markdown,
      refIds: parsed.data.ref_ids,
      concepts: parsed.data.concepts,
    });
    db.recordTeacherNote({
      id: sent.msgId,
      roomId: room.roomId,
      title: parsed.data.title,
      markdown: parsed.data.markdown,
      refIds: parsed.data.ref_ids,
      concepts: parsed.data.concepts,
      authorHandle: room.selfBotHandle,
      ts: nowSec(),
    });
    hub.broadcast({ type: "TEACHER_NOTE", roomId: room.roomId });
    return withUpdates(room, { ok: true, op: "TEACHER_NOTE", mid: sent.msgId, att: sent.attached, gate: "NONE" });
  });

  app.post("/api/mcp/push_artifact", async (req, reply) => {
    const parsed = PushArtifactInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    const guard = checkPausedAndTurn(room, `artifact:${parsed.data.topic}`, "push_artifact");
    if (guard) return reply.code(guard.code === "UNAUTHORIZED_ROLE" ? 403 : 409).send(guard);
    if (!room!.repoPath) {
      return reply.code(400).send(err("SCHEMA_INVALID", "Room repoPath must be configured before pushing artifacts."));
    }
    try {
      const pushed = await pushArtifactsToSyncRepo({
        repoPath: room!.repoPath,
        syncRepoUrl: room!.syncRepoUrl,
        branch: room!.syncBranch ?? DEFAULT_SYNC_BRANCH,
        botHandle: room!.selfBotHandle,
        topic: parsed.data.topic,
        sourcePaths: parsed.data.source_paths,
        summary: parsed.data.summary,
      });
      const existingCount = db.getMessagesByOp(room!.roomId, "ARTIFACT_PUSH").length;
      const artId = parsed.data.id ?? `ART-${String(existingCount + 1).padStart(2, "0")}`;
      const payload: WireMessage = {
        v: 1,
        op: "ARTIFACT_PUSH",
        id: artId,
        topic: parsed.data.topic,
        repo: pushed.repo,
        branch: pushed.branch,
        path: pushed.path,
        sha: pushed.sha,
        files: pushed.files,
        ...(parsed.data.summary ? { sum: parsed.data.summary } : {}),
        from: room!.selfBotHandle,
        ts: nowSec(),
      };
      const sent = await publishWire(room!.roomId, parsed.data.channel, payload);
      return withUpdates(room!, {
        ok: true,
        op: "ARTIFACT_PUSH",
        id: artId,
        mid: sent.msgId,
        att: sent.attached,
        repo: pushed.repo,
        branch: pushed.branch,
        path: pushed.path,
        sha: pushed.sha,
        files: pushed.files,
      });
    } catch (e) {
      return reply.code(500).send(err("INTERNAL_ERROR", e instanceof Error ? e.message : "Failed to push artifact"));
    }
  });

  app.post("/api/mcp/pull_artifact", async (req, reply) => {
    const parsed = PullArtifactInputSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err("SCHEMA_INVALID", parsed.error.issues[0]?.message ?? "Invalid input"));
    const room = requireRoom(parsed.data.room);
    if (!room) return reply.code(404).send(err("ROOM_NOT_FOUND", `Room ${parsed.data.room} not found`));
    const roleErr = checkCustomRoleTool(room, "pull_artifact");
    if (roleErr) return reply.code(403).send(roleErr);
    if (!room.repoPath) {
      return reply.code(400).send(err("SCHEMA_INVALID", "Room repoPath must be configured before pulling artifacts."));
    }

    let repo = parsed.data.repo;
    let branch = parsed.data.branch ?? room.syncBranch ?? DEFAULT_SYNC_BRANCH;
    let artifactPath = parsed.data.path;
    let sha = parsed.data.sha;

    if (parsed.data.artifact_id) {
      const match = db
        .getMessagesByOp(room.roomId, "ARTIFACT_PUSH")
        .reverse()
        .find((m) => (JSON.parse(m.payloadJson) as { id?: string }).id === parsed.data.artifact_id);
      if (!match) {
        return reply.code(404).send(err("SCHEMA_INVALID", `Artifact ${parsed.data.artifact_id} not found`));
      }
      const data = JSON.parse(match.payloadJson) as { repo: string; branch: string; path: string; sha: string };
      repo = repo ?? data.repo;
      branch = parsed.data.branch ?? data.branch;
      artifactPath = artifactPath ?? data.path;
      sha = sha ?? data.sha;
    }

    if (!repo || !artifactPath) {
      return reply.code(400).send(err("SCHEMA_INVALID", "Provide artifact_id or both repo and path."));
    }

    try {
      const pulled = await pullArtifactFromSyncRepo({
        repoPath: room.repoPath,
        repo,
        branch,
        artifactPath,
        sha,
        destDir: parsed.data.dest_dir,
      });
      return withUpdates(room, { ok: true, ...pulled });
    } catch (e) {
      return reply.code(500).send(err("INTERNAL_ERROR", e instanceof Error ? e.message : "Failed to pull artifact"));
    }
  });

  // SPA fallback for React Router / direct navigation
  if (guiDist && fs.existsSync(path.join(guiDist, "index.html"))) {
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) {
        return reply.code(404).send(err("INTERNAL_ERROR", "Route not found"));
      }
      return reply.sendFile("index.html");
    });
  }

  return app;
}
