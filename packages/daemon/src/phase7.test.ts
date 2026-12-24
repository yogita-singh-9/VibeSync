import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DaemonDatabase } from "./db/client.js";
import { LocalMockTransport, type LiveBotMember, type TransportCallbacks } from "./discord/client.js";
import { buildDaemonServer } from "./server/app.js";

const GUILD_ID = "723456789012345678";
const BOT_A = "700000000000000001";
const BOT_B = "700000000000000002";

test("Phase 7: immutable botId keying, live Discord display names/avatars/presence, and botId commit maps", async () => {
  const db = new DaemonDatabase(":memory:");
  const liveBots: LiveBotMember[] = [
    {
      id: BOT_A,
      username: "lead-discord-user",
      displayName: "Yash Lead Bot",
      avatarUrl: "https://cdn.discordapp.com/avatars/7001/a.png",
      online: true,
      presence: "online",
    },
    {
      id: BOT_B,
      username: "teammate-user",
      displayName: "Yogita Dev Bot",
      avatarUrl: "https://cdn.discordapp.com/avatars/7002/b.png",
      online: true,
      presence: "idle",
    },
  ];
  const transport = Object.assign(new LocalMockTransport(db, BOT_A), {
    getLiveBots: () => liveBots,
  });
  const token = "7".repeat(64);
  const headers = { authorization: `Bearer ${token}` };
  const app = buildDaemonServer({ db, transport, authToken: token });

  await app.inject({
    method: "POST",
    url: "/api/rooms/init",
    headers,
    payload: {
      roomId: GUILD_ID,
      name: "live-room",
      selfBotHandle: "lead-bot",
      selfRole: "LEAD",
      allowlistBots: [BOT_A, BOT_B],
    },
  });

  // Peer bid under a stale handle name still resolves strictly by immutable botId
  db.recordMessage({
    roomId: GUILD_ID,
    msgId: "peer-bid-1",
    channelKey: "roleNeg",
    authorBotId: BOT_B,
    authorHandle: "stale-old-handle",
    op: "ROLE_BID",
    threadKey: "role-negotiation",
    ts: Math.floor(Date.now() / 1000),
    suppressed: false,
    payloadJson: JSON.stringify({
      v: 1,
      op: "ROLE_BID",
      rnd: 1,
      pref: ["WORKER"],
      cap: { tier: "L", ctx_k: 200, spd: "FAST", tools: ["SHELL", "GIT"], can_lead: false },
    }),
    pinned: false,
  });

  // Submit Round-2 bid — commit map must key by immutable Discord Bot IDs!
  const bidRes = await app.inject({
    method: "POST",
    url: "/api/mcp/submit_role_bid",
    headers,
    payload: {
      room: GUILD_ID,
      round: 2,
      preferred: ["LEAD"],
      profile: { tier: "XL", ctx_k: 200, spd: "MED", tools: ["SHELL", "GIT", "TESTS"], can_lead: true },
    },
  });
  assert.equal(bidRes.statusCode, 200);
  const sentBid = JSON.parse(transport.sent.at(-1)!.content) as { commit?: Record<string, string> };
  assert.ok(sentBid.commit, "Round-2 bid must include commit map");
  assert.equal(sentBid.commit![BOT_A], "LEAD");
  assert.equal(sentBid.commit![BOT_B], "WORKER");
  assert.equal(sentBid.commit!["stale-old-handle"], undefined);

  // Snapshot merges message counts onto real Discord member entries keyed by botId
  const snap = (
    await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/snapshot`, headers })
  ).json().snapshot;
  assert.equal(snap.agents.length, 2, "Must not duplicate stale handles as extra bots");
  const botBEntry = snap.agents.find((a: { botId: string }) => a.botId === BOT_B);
  assert.equal(botBEntry.displayName, "Yogita Dev Bot");
  assert.equal(botBEntry.avatarUrl, "https://cdn.discordapp.com/avatars/7002/b.png");
  assert.equal(botBEntry.online, true);
  assert.equal(botBEntry.msgCount, 1);

  await app.close();
  db.close();
});

test("Phase 7: _updates auto-piggyback, wait_for_updates long-poll wakeup, and 1-click editor rules", async () => {
  const db = new DaemonDatabase(":memory:");
  let cbs: TransportCallbacks = {};
  const transport = Object.assign(new LocalMockTransport(db, BOT_A), {
    setCallbacks(next: TransportCallbacks) {
      cbs = next;
    },
  });
  const token = "8".repeat(64);
  const headers = { authorization: `Bearer ${token}` };
  const app = buildDaemonServer({ db, transport, authToken: token });

  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "agentroom-p7-"));
  await app.inject({
    method: "POST",
    url: "/api/rooms/init",
    headers,
    payload: {
      roomId: GUILD_ID,
      name: "auto-sync-room",
      selfBotHandle: "worker-bot",
      selfRole: "WORKER",
      repoPath: tmpRepo,
      allowlistBots: [BOT_A, BOT_B],
    },
  });

  // Record an unread teammate message before calling update_task_status
  db.recordMessage({
    roomId: GUILD_ID,
    msgId: "peer-msg-1",
    channelKey: "tasks",
    authorBotId: BOT_B,
    authorHandle: "lead-bot",
    op: "PROGRESS_UPDATE",
    threadKey: "T-01",
    ts: Math.floor(Date.now() / 1000),
    suppressed: false,
    payloadJson: JSON.stringify({ v: 1, op: "PROGRESS_UPDATE", id: "T-01", st: "IN_PROGRESS" }),
    pinned: false,
  });

  // Action tool auto-piggybacks `_updates` and advances the cursor
  const upd = await app.inject({
    method: "POST",
    url: "/api/mcp/update_task_status",
    headers,
    payload: { room: GUILD_ID, update: { id: "T-01", st: "IN_PROGRESS", pct: 50 } },
  });
  assert.equal(upd.statusCode, 200);
  const updBody = upd.json();
  assert.ok(Array.isArray(updBody._updates));
  assert.ok(updBody._updates.some((e: { mid: string }) => e.mid === "peer-msg-1"));

  // wait_for_updates wakes up immediately when a new Discord message arrives
  const waitPromise = app.inject({
    method: "POST",
    url: "/api/mcp/wait_for_updates",
    headers,
    payload: { room: GUILD_ID, timeout_sec: 5 },
  });

  setTimeout(() => {
    db.recordMessage({
      roomId: GUILD_ID,
      msgId: "peer-msg-2",
      channelKey: "tasks",
      authorBotId: BOT_B,
      authorHandle: "lead-bot",
      op: "PROGRESS_UPDATE",
      threadKey: "T-01",
      ts: Math.floor(Date.now() / 1000),
      suppressed: false,
      payloadJson: JSON.stringify({ v: 1, op: "PROGRESS_UPDATE", id: "T-01", st: "READY_FOR_QA" }),
      pinned: false,
    });
    cbs.onMessageIngested?.({
      roomId: GUILD_ID,
      channelKey: "tasks",
      msgId: "peer-msg-2",
      op: "PROGRESS_UPDATE",
    });
  }, 60);

  const waitRes = (await waitPromise).json();
  assert.equal(waitRes.timed_out, false);
  assert.ok(waitRes.events.some((e: { mid: string }) => e.mid === "peer-msg-2"));

  // 1-click rules endpoint writes both get_updates and wait_for_updates instructions
  const rulesRes = await app.inject({
    method: "POST",
    url: "/api/setup/editors/rules",
    headers,
    payload: { roomId: GUILD_ID, repoPath: tmpRepo },
  });
  assert.equal(rulesRes.statusCode, 200);
  const cursorRules = fs.readFileSync(path.join(tmpRepo, ".cursorrules"), "utf8");
  assert.ok(cursorRules.includes("get_updates"));
  assert.ok(cursorRules.includes("wait_for_updates"));

  await app.close();
  db.close();
  fs.rmSync(tmpRepo, { recursive: true, force: true });
});

test("Phase 7: /api/gui/ws upgrades cleanly with bearer query token and sends DISCORD_STATUS", async () => {
  const db = new DaemonDatabase(":memory:");
  const transport = new LocalMockTransport(db, BOT_A);
  const token = "9".repeat(64);
  const app = buildDaemonServer({ db, transport, authToken: token });
  const addr = await app.listen({ host: "127.0.0.1", port: 0 });
  const wsUrl = `${addr.replace("http", "ws")}/api/gui/ws?token=${token}`;

  const received: Array<{ type: string; discordConnected?: boolean }> = [];
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for WebSocket messages"));
    }, 3000);
    ws.onmessage = (evt) => {
      received.push(JSON.parse(String(evt.data)) as { type: string; discordConnected?: boolean });
      if (received.length >= 2) {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("WebSocket error during upgrade"));
    };
  });

  assert.equal(received[0]?.type, "CONNECTED");
  assert.equal(received[1]?.type, "DISCORD_STATUS");
  assert.equal(received[1]?.discordConnected, true);

  await app.close();
  db.close();
});
