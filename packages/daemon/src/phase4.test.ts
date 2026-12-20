import test from "node:test";
import assert from "node:assert/strict";
import { DaemonDatabase } from "./db/client.js";
import { LocalMockTransport } from "./discord/client.js";
import { buildDaemonServer } from "./server/app.js";
import { computeTieBreakerHash, resolveRoleNegotiation } from "./engine/negotiation.js";

const GUILD_ID = "323456789012345678";
const LEAD_BOT = "100000000000000001";
const WORKER_BOT = "100000000000000002";
const TESTER_BOT = "100000000000000003";

test("resolveRoleNegotiation uses deterministic sha256 tie-breaker when capabilities match", () => {
  const h1 = computeTieBreakerHash(GUILD_ID, LEAD_BOT);
  const h2 = computeTieBreakerHash(GUILD_ID, WORKER_BOT);
  const expectedWinner = h1.localeCompare(h2) <= 0 ? "alpha-bot" : "beta-bot";

  const sharedCap = {
    tier: "XL" as const,
    ctx_k: 200,
    spd: "MED" as const,
    tools: ["SHELL", "GIT", "TESTS"] as Array<"SHELL" | "GIT" | "TESTS">,
    can_lead: true,
  };

  const result = resolveRoleNegotiation(GUILD_ID, [
    {
      botId: WORKER_BOT,
      botHandle: "beta-bot",
      msgId: "m2",
      ts: 100,
      payload: { v: 1, op: "ROLE_BID", rnd: 1, pref: ["LEAD", "WORKER"], cap: sharedCap, hash: h2 },
    },
    {
      botId: LEAD_BOT,
      botHandle: "alpha-bot",
      msgId: "m1",
      ts: 101,
      payload: { v: 1, op: "ROLE_BID", rnd: 1, pref: ["LEAD", "WORKER"], cap: sharedCap, hash: h1 },
    },
  ]);

  assert.equal(result.tieBreakerUsed, true);
  assert.equal(result.leadBotHandle, expectedWinner);
});

test("Phase 4 E2E: 3-agent negotiation -> task -> READY_FOR_QA -> BUG_REPORT FAIL -> fix -> PASS -> MERGED", async () => {
  const db = new DaemonDatabase(":memory:");
  const transport = new LocalMockTransport(db, LEAD_BOT);
  const token = "c".repeat(64);
  const headers = { authorization: `Bearer ${token}` };

  const app = buildDaemonServer({ db, transport, authToken: token });

  // Register room starting in NEGOTIATION phase
  await app.inject({
    method: "POST",
    url: "/api/rooms/init",
    headers,
    payload: {
      roomId: GUILD_ID,
      name: "phase4-app",
      selfBotHandle: "lead-bot",
      selfRole: "LEAD",
      allowlistBots: [LEAD_BOT, WORKER_BOT, TESTER_BOT],
    },
  });
  db.setPhase(GUILD_ID, "NEGOTIATION");

  // Publish manifest with custom test command
  await app.inject({
    method: "POST",
    url: "/api/mcp/upsert_manifest",
    headers,
    payload: {
      room: GUILD_ID,
      manifest: {
        ver: 1,
        repo: "https://github.com/example/phase4-app",
        stack: { node: "24", ts: "5.7" },
        cmds: { install: "npm i", build: "npm run build", test: "npx vitest run" },
        conventions: ["strict TS"],
        env_keys: ["API_KEY"],
        status: "LOCKED",
      },
    },
  });

  // Record Round 1 bids from Worker & Tester, plus Round 2 bid from Lead via MCP API
  const now = Math.floor(Date.now() / 1000);
  db.recordMessage({
    roomId: GUILD_ID,
    msgId: "bid-worker-1",
    channelKey: "roleNeg",
    authorBotId: WORKER_BOT,
    authorHandle: "worker-bot",
    op: "ROLE_BID",
    threadKey: "role-negotiation",
    ts: now,
    suppressed: false,
    payloadJson: JSON.stringify({
      v: 1,
      op: "ROLE_BID",
      rnd: 1,
      pref: ["WORKER", "LEAD"],
      cap: { tier: "L", ctx_k: 128, spd: "FAST", tools: ["SHELL", "GIT"], can_lead: false },
    }),
    pinned: false,
  });
  db.recordMessage({
    roomId: GUILD_ID,
    msgId: "bid-tester-1",
    channelKey: "roleNeg",
    authorBotId: TESTER_BOT,
    authorHandle: "tester-bot",
    op: "ROLE_BID",
    threadKey: "role-negotiation",
    ts: now + 1,
    suppressed: false,
    payloadJson: JSON.stringify({
      v: 1,
      op: "ROLE_BID",
      rnd: 1,
      pref: ["TESTER", "WORKER"],
      cap: { tier: "L", ctx_k: 200, spd: "MED", tools: ["SHELL", "GIT", "TESTS"], can_lead: false },
    }),
    pinned: false,
  });

  const leadBid = await app.inject({
    method: "POST",
    url: "/api/mcp/submit_role_bid",
    headers,
    payload: {
      room: GUILD_ID,
      round: 2,
      preferred: ["LEAD", "WORKER"],
      profile: { tier: "XL", ctx_k: 200, spd: "MED", tools: ["SHELL", "GIT", "TESTS"], can_lead: true },
    },
  });
  assert.equal(leadBid.statusCode, 200);

  // Verify negotiation finalized in <= 2 rounds with all 3 roles assigned
  const negRes = await app.inject({
    method: "GET",
    url: `/api/gui/rooms/${GUILD_ID}/negotiation`,
    headers,
  });
  const neg = negRes.json().negotiation;
  assert.equal(neg.finalized, true);
  assert.equal(neg.assignments["lead-bot"], "LEAD");
  assert.equal(neg.assignments["worker-bot"], "WORKER");
  assert.equal(neg.assignments["tester-bot"], "TESTER");

  // Apply consensus -> transitions phase to PLANNING
  const applyRes = await app.inject({
    method: "POST",
    url: `/api/gui/rooms/${GUILD_ID}/negotiation/apply`,
    headers,
  });
  assert.equal(applyRes.statusCode, 200);
  assert.equal(applyRes.json().room.phase, "PLANNING");

  // Lead assigns T-01
  const assign = await app.inject({
    method: "POST",
    url: "/api/mcp/assign_task",
    headers,
    payload: {
      room: GUILD_ID,
      task: {
        id: "T-01",
        own: "worker-bot",
        title: "Add token validator",
        br: "agent/worker-bot/T-01",
        locks: ["src/auth/**"],
        eta_m: 25,
        ac: ["Rejects empty Bearer token with 401"],
      },
    },
  });
  assert.equal(assign.statusCode, 200);

  // Worker marks READY_FOR_QA at sha 1111111
  const handoff1 = await app.inject({
    method: "POST",
    url: "/api/mcp/submit_ready_for_qa",
    headers,
    payload: {
      room: GUILD_ID,
      handoff: {
        id: "T-01",
        br: "agent/worker-bot/T-01",
        sha: "1111111",
        files: ["src/auth/validator.ts"],
        tests: { pass: 5, fail: 0 },
      },
    },
  });
  assert.equal(handoff1.statusCode, 200);

  let snap = (await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/snapshot`, headers })).json().snapshot;
  assert.equal(snap.tasks[0].qaVerdict, "AWAITING_QA");
  assert.equal(snap.tasks[0].mergeReady, false);

  // Tester finds intentional edge-case bug at 1111111
  const failBug = await app.inject({
    method: "POST",
    url: "/api/mcp/report_bug",
    headers,
    payload: {
      room: GUILD_ID,
      report: {
        id: "B-01",
        t: "T-01",
        br: "agent/worker-bot/T-01",
        sha: "1111111",
        verdict: "FAIL",
        sev: "P1",
        own: "worker-bot",
        cov: 82,
        items: [
          { loc: "src/auth/validator.ts:18", kind: "EDGE", exp: "401", got: "500 TypeError on empty string" },
        ],
      },
    },
  });
  assert.equal(failBug.statusCode, 200);

  snap = (await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/snapshot`, headers })).json().snapshot;
  assert.equal(snap.tasks[0].qaVerdict, "FAIL");
  assert.equal(snap.tasks[0].openBugs, 1);
  assert.equal(snap.tasks[0].mergeReady, false);
  assert.equal(snap.mergeSummary.blocked, 1);

  // Worker fixes and pushes new SHA 2222222
  await app.inject({
    method: "POST",
    url: "/api/mcp/submit_ready_for_qa",
    headers,
    payload: {
      room: GUILD_ID,
      handoff: {
        id: "T-01",
        br: "agent/worker-bot/T-01",
        sha: "2222222",
        files: ["src/auth/validator.ts"],
        tests: { pass: 6, fail: 0 },
      },
    },
  });
  snap = (await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/snapshot`, headers })).json().snapshot;
  assert.equal(snap.tasks[0].qaVerdict, "AWAITING_QA");
  assert.equal(snap.tasks[0].mergeReady, false);

  // Tester verifies fix at 2222222 and closes B-01 with PASS
  await app.inject({
    method: "POST",
    url: "/api/mcp/report_bug",
    headers,
    payload: {
      room: GUILD_ID,
      report: {
        id: "B-01",
        t: "T-01",
        br: "agent/worker-bot/T-01",
        sha: "2222222",
        verdict: "PASS",
        sev: "P3",
        own: "worker-bot",
        cov: 94,
        items: [],
      },
    },
  });

  snap = (await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/snapshot`, headers })).json().snapshot;
  assert.equal(snap.tasks[0].qaVerdict, "PASS");
  assert.equal(snap.tasks[0].openBugs, 0);
  assert.equal(snap.tasks[0].mergeReady, true);
  assert.equal(snap.mergeSummary.ready, 1);

  // Lead merges T-01 -> locks released
  await app.inject({
    method: "POST",
    url: "/api/mcp/update_task_status",
    headers,
    payload: { room: GUILD_ID, update: { id: "T-01", st: "MERGED", sha: "2222222" } },
  });
  snap = (await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/snapshot`, headers })).json().snapshot;
  assert.equal(snap.mergeSummary.merged, 1);
  assert.equal(snap.locks.length, 0);

  // Verify dynamic Tester prompt reflects manifest test command
  const promptsRes = await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/prompts`, headers });
  const tester = promptsRes.json().prompts.find((p: { role: string }) => p.role === "TESTER");
  assert.ok(tester.prompt.includes("npx vitest run"));

  await app.close();
  db.close();
});
