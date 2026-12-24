import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { WireMessageSchema } from "@agentroom/schemas";
import { DaemonDatabase } from "./db/client.js";
import { LocalMockTransport } from "./discord/client.js";
import { buildDaemonServer } from "./server/app.js";

const GUILD_ID = "623456789012345678";
const BOT_A = "600000000000000001";
const BOT_B = "600000000000000002";

test("Phase 6: HITL GATE_LOCKED enforcement, publish_contract role gate, LOCK_EVENT broadcasts, and task override", async () => {
  const db = new DaemonDatabase(":memory:");
  const transport = new LocalMockTransport(db, BOT_A);
  const token = "f".repeat(64);
  const headers = { authorization: `Bearer ${token}` };
  const app = buildDaemonServer({ db, transport, authToken: token });

  await app.inject({
    method: "POST",
    url: "/api/rooms/init",
    headers,
    payload: {
      roomId: GUILD_ID,
      name: "phase6-gates",
      selfBotHandle: "lead-bot",
      selfRole: "LEAD",
      allowlistBots: [BOT_A, BOT_B],
    },
  });

  // Draft manifest awaits HITL -> assign_task returns GATE_LOCKED
  await app.inject({
    method: "POST",
    url: "/api/mcp/upsert_manifest",
    headers,
    payload: {
      room: GUILD_ID,
      request_lock: true,
      manifest: {
        ver: 1,
        repo: "https://github.com/example/gates",
        stack: { node: "24" },
        cmds: { install: "npm i", build: "npm run build", test: "npm test" },
        conventions: ["strict TS"],
        env_keys: ["API_KEY"],
        status: "DRAFT",
      },
    },
  });

  const blocked = await app.inject({
    method: "POST",
    url: "/api/mcp/assign_task",
    headers,
    payload: {
      room: GUILD_ID,
      task: {
        id: "T-01",
        own: "worker-bot",
        title: "Blocked by draft manifest",
        br: "agent/worker-bot/T-01",
        locks: ["src/a/**"],
        eta_m: 15,
        ac: ["Wait for HITL"],
      },
    },
  });
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().code, "GATE_LOCKED");

  // Approve manifest via GUI -> broadcasts GATE_EVENT and unblocks assign_task
  const approve = await app.inject({
    method: "POST",
    url: `/api/gui/rooms/${GUILD_ID}/approve-gate`,
    headers,
    payload: { target: "MANIFEST" },
  });
  assert.equal(approve.statusCode, 200);
  assert.ok(transport.sent.some((m) => m.content.includes('"op":"GATE_EVENT"')));

  const assignOk = await app.inject({
    method: "POST",
    url: "/api/mcp/assign_task",
    headers,
    payload: {
      room: GUILD_ID,
      task: {
        id: "T-01",
        own: "worker-bot",
        title: "Unblocked task",
        br: "agent/worker-bot/T-01",
        locks: ["src/a/**"],
        eta_m: 15,
        ac: ["Runs after HITL"],
      },
    },
  });
  assert.equal(assignOk.statusCode, 200);

  // Heartbeat and revoke broadcast LOCK_EVENT
  const hb = await app.inject({
    method: "POST",
    url: "/api/mcp/heartbeat_lock",
    headers,
    payload: { room: GUILD_ID, task_id: "T-01", ttl_s: 600 },
  });
  assert.equal(hb.statusCode, 200);
  assert.ok(transport.sent.some((m) => m.content.includes('"act":"HEARTBEAT"')));

  // Lead transfer broadcasts LOCK_EVENT (LEAD_TRANSFER)
  const xfer = await app.inject({
    method: "PATCH",
    url: `/api/gui/rooms/${GUILD_ID}`,
    headers,
    payload: { leadBotId: BOT_B },
  });
  assert.equal(xfer.statusCode, 200);
  assert.ok(transport.sent.some((m) => m.content.includes('"act":"LEAD_TRANSFER"')));

  // Manual task override reassigns owner, status, ETA, and releases locks
  const ov = await app.inject({
    method: "PATCH",
    url: `/api/gui/rooms/${GUILD_ID}/tasks/T-01`,
    headers,
    payload: { own: "dev3-bot", st: "BLOCKED", etaM: 45, note: "Reassigned in GUI", releaseLocks: true },
  });
  assert.equal(ov.statusCode, 200);
  const snap = (await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/snapshot`, headers })).json().snapshot;
  const t1 = snap.tasks.find((t: { id: string }) => t.id === "T-01");
  assert.equal(t1.own, "dev3-bot");
  assert.equal(t1.st, "BLOCKED");
  assert.equal(t1.etaM, 45);
  assert.equal(snap.locks.length, 0);

  // Non-LEAD worker cannot call publish_contract
  await app.inject({
    method: "PATCH",
    url: `/api/gui/rooms/${GUILD_ID}`,
    headers,
    payload: { selfRole: "WORKER" },
  });
  const pubDenied = await app.inject({
    method: "POST",
    url: "/api/mcp/publish_contract",
    headers,
    payload: {
      room: GUILD_ID,
      contract: {
        id: "api-v1",
        ver: 1,
        kind: "TS_IFACE",
        status: "PROPOSED",
        sum: "Should fail for WORKER",
        spec: "export interface Foo {}",
      },
    },
  });
  assert.equal(pubDenied.statusCode, 403);
  assert.equal(pubDenied.json().code, "UNAUTHORIZED_ROLE");

  await app.close();
  db.close();
});

test("Phase 6: runtime CUSTOM role subscriptions + allowedTools enforcement + backfill hook + rule files", async () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "agentroom-rules-"));
  const db = new DaemonDatabase(":memory:");
  let backfillCalls = 0;
  const transport = Object.assign(new LocalMockTransport(db, BOT_A), {
    async backfillRoom() {
      backfillCalls += 1;
      return 0;
    },
  });
  const token = "1".repeat(64);
  const headers = { authorization: `Bearer ${token}` };
  const app = buildDaemonServer({ db, transport, authToken: token });

  await app.inject({
    method: "POST",
    url: "/api/gui/role-templates",
    headers,
    payload: {
      id: "CUSTOM:AUDITOR",
      label: "Security Auditor",
      subscriptions: ["qa"],
      allowedTools: ["bootstrap_room", "get_updates"],
      promptTemplate: "Read-only security audit of QA reports.",
    },
  });

  await app.inject({
    method: "POST",
    url: "/api/rooms/init",
    headers,
    payload: {
      roomId: GUILD_ID,
      name: "custom-role-room",
      selfBotHandle: "audit-bot",
      selfRole: "CUSTOM:AUDITOR",
      repoPath: tmpRepo,
    },
  });

  // All 4 agent instruction files written automatically
  for (const name of ["GEMINI.md", ".cursorrules", "CLAUDE.md", "AGENTS.md"]) {
    assert.ok(fs.existsSync(path.join(tmpRepo, name)), `Missing ${name}`);
  }

  // bootstrap_room triggers backfillRoom and returns custom role's subscriptions
  const boot = await app.inject({
    method: "POST",
    url: "/api/mcp/bootstrap_room",
    headers,
    payload: { room: GUILD_ID },
  });
  assert.equal(boot.statusCode, 200);
  assert.ok(backfillCalls >= 1, "backfillRoom should run on init and bootstrap_room");
  assert.deepEqual(boot.json().self.subs, ["qa"]);

  // Disallowed tool blocked at runtime for CUSTOM:AUDITOR
  const denied = await app.inject({
    method: "POST",
    url: "/api/mcp/submit_role_bid",
    headers,
    payload: {
      room: GUILD_ID,
      round: 1,
      preferred: ["CUSTOM:AUDITOR"],
      profile: { tier: "M", ctx_k: 128, spd: "FAST", tools: ["SHELL"], can_lead: false },
    },
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().code, "UNAUTHORIZED_ROLE");

  await app.close();
  db.close();
  fs.rmSync(tmpRepo, { recursive: true, force: true });
});

test("Phase 6: Room Sync Repo ARTIFACT_PUSH push_artifact & pull_artifact round-trip", async () => {
  // Verify Zod rejects path traversal in ARTIFACT_PUSH
  const bad = WireMessageSchema.safeParse({
    op: "ARTIFACT_PUSH",
    id: "ART-01",
    topic: "fixtures",
    repo: "https://github.com/example/sync",
    branch: "agent-room-artifacts",
    path: "../escape",
    sha: "a1b2c3d",
    files: ["a.json"],
  });
  assert.equal(bad.success, false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentroom-art-e2e-"));
  const bareSyncRepo = path.join(tmpRoot, "sync.git");
  const projectRepo = path.join(tmpRoot, "project");
  fs.mkdirSync(projectRepo, { recursive: true });
  fs.mkdirSync(path.join(projectRepo, "fixtures"), { recursive: true });
  fs.writeFileSync(path.join(projectRepo, "fixtures", "sample.json"), '{"hello":"vibesync"}');

  execFileSync("git", ["init", "--bare", bareSyncRepo]);
  execFileSync("git", ["init", projectRepo]);
  const syncUrl = pathToFileURL(bareSyncRepo).href;

  const db = new DaemonDatabase(":memory:");
  const transport = new LocalMockTransport(db, BOT_A);
  const token = "2".repeat(64);
  const headers = { authorization: `Bearer ${token}` };
  const app = buildDaemonServer({ db, transport, authToken: token });

  await app.inject({
    method: "POST",
    url: "/api/rooms/init",
    headers,
    payload: {
      roomId: GUILD_ID,
      name: "artifact-room",
      selfBotHandle: "dev1-bot",
      selfRole: "WORKER",
      repoPath: projectRepo,
      syncRepoUrl: syncUrl,
      syncBranch: "agent-room-artifacts",
    },
  });

  const pushRes = await app.inject({
    method: "POST",
    url: "/api/mcp/push_artifact",
    headers,
    payload: {
      room: GUILD_ID,
      topic: "qa-fixtures",
      source_paths: ["fixtures"],
      summary: "Share test fixtures",
    },
  });
  assert.equal(pushRes.statusCode, 200, pushRes.body);
  const pushed = pushRes.json();
  assert.equal(pushed.op, "ARTIFACT_PUSH");
  assert.equal(pushed.path, "artifacts/dev1-bot/qa-fixtures");
  assert.equal(pushed.branch, "agent-room-artifacts");
  assert.ok(pushed.files.some((f: string) => f.endsWith("sample.json")));

  // bootstrap_room surfaces the artifact pointer
  const boot = (
    await app.inject({ method: "POST", url: "/api/mcp/bootstrap_room", headers, payload: { room: GUILD_ID } })
  ).json();
  assert.equal(boot.artifacts.length, 1);
  assert.equal(boot.artifacts[0].id, pushed.id);

  // pull_artifact fetches by artifact_id into a new folder without touching fixtures/
  const pullRes = await app.inject({
    method: "POST",
    url: "/api/mcp/pull_artifact",
    headers,
    payload: {
      room: GUILD_ID,
      artifact_id: pushed.id,
      dest_dir: "downloaded/qa-fixtures",
    },
  });
  assert.equal(pullRes.statusCode, 200, pullRes.body);
  const pulledContent = fs.readFileSync(
    path.join(projectRepo, "downloaded", "qa-fixtures", "fixtures", "sample.json"),
    "utf8"
  );
  assert.equal(pulledContent, '{"hello":"vibesync"}');

  await app.close();
  db.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
