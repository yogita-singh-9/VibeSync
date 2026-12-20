import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DaemonDatabase } from "./db/client.js";
import { LocalMockTransport } from "./discord/client.js";
import { OutboundRateLimitQueue } from "./discord/queue.js";
import { buildDaemonServer } from "./server/app.js";

const GUILD_ID = "423456789012345678";
const BOT_A = "500000000000000001";

test("Encrypted local secret store fallback round-trips without storing plaintext", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "agentroom-sec-"));
  const secretsUrl = pathToFileURL(path.resolve(import.meta.dirname, "./config/secrets.js")).href;
  const runtimeUrl = pathToFileURL(path.resolve(import.meta.dirname, "./config/runtime.js")).href;

  try {
    const script = `
      import assert from "node:assert/strict";
      import fs from "node:fs";
      import { getSecretStore, BOT_TOKEN_KEY } from ${JSON.stringify(secretsUrl)};
      import { SECRETS_FALLBACK_PATH } from ${JSON.stringify(runtimeUrl)};
      const store = await getSecretStore();
      assert.equal(store.backend, "encrypted-file");
      const fake = "fake-discord-bot-token-DO-NOT-STORE-PLAIN";
      await store.set(BOT_TOKEN_KEY, fake);
      assert.equal(await store.get(BOT_TOKEN_KEY), fake);
      const raw = fs.readFileSync(SECRETS_FALLBACK_PATH, "utf8");
      assert.equal(raw.includes(fake), false, "secret must never be plaintext");
      await store.delete(BOT_TOKEN_KEY);
      assert.equal(await store.get(BOT_TOKEN_KEY), null);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, AGENTROOM_HOME: tmpHome, AGENTROOM_DISABLE_KEYCHAIN: "1" },
      stdio: "pipe",
    });
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("OutboundRateLimitQueue retries HTTP 429 and preserves per-channel order", async () => {
  const queue = new OutboundRateLimitQueue({ maxAttempts: 3, minSpacingMs: 5 });
  const order: string[] = [];
  let firstAttempts = 0;

  const p1 = queue.enqueue("ch1", async () => {
    firstAttempts += 1;
    if (firstAttempts === 1) {
      throw { status: 429, rawError: { retry_after: 0.02 } };
    }
    order.push("first");
    return "ok-1";
  });

  const p2 = queue.enqueue("ch1", async () => {
    order.push("second");
    return "ok-2";
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, "ok-1");
  assert.equal(r2, "ok-2");
  assert.equal(firstAttempts, 2);
  assert.deepEqual(order, ["first", "second"]);
});

test("Phase 5: Teacher >1900-char .md attachment offload and custom role allowedTools validation", async () => {
  const db = new DaemonDatabase(":memory:");
  const transport = new LocalMockTransport(db, BOT_A);
  const token = "d".repeat(64);
  const headers = { authorization: `Bearer ${token}` };

  const app = buildDaemonServer({ db, transport, authToken: token });
  await app.inject({
    method: "POST",
    url: "/api/rooms/init",
    headers,
    payload: { roomId: GUILD_ID, name: "phase5-room", selfBotHandle: "teacher-bot", selfRole: "TEACHER" },
  });

  // Long Teacher explanation offloads to .md attachment and persists in full
  const longMarkdown = "Rate limiting protects APIs from bursts using token buckets. ".repeat(45);
  const noteRes = await app.inject({
    method: "POST",
    url: "/api/mcp/post_teacher_note",
    headers,
    payload: {
      room: GUILD_ID,
      title: "Rate Limiting 101",
      markdown: longMarkdown,
      ref_ids: ["T-05"],
      concepts: ["Rate Limiting", "Backoff"],
    },
  });
  assert.equal(noteRes.statusCode, 200);
  assert.equal(noteRes.json().att, true);
  assert.ok(transport.sent[0]?.attachment?.filename.endsWith(".md"));

  const snap = (await app.inject({ method: "GET", url: `/api/gui/rooms/${GUILD_ID}/snapshot`, headers })).json().snapshot;
  assert.equal(snap.teacherNotes.length, 1);
  assert.equal(snap.teacherNotes[0].markdown, longMarkdown);

  // Custom role template with valid allowedTools persists
  const okTpl = await app.inject({
    method: "POST",
    url: "/api/gui/role-templates",
    headers,
    payload: {
      id: "CUSTOM:DEVOPS",
      label: "DevOps Engineer",
      subscriptions: ["manifest", "tasks"],
      allowedTools: ["bootstrap_room", "get_updates", "request_dependency"],
      promptTemplate: "Maintain CI/CD pipelines and verify build/test commands on pushed branches.",
    },
  });
  assert.equal(okTpl.statusCode, 200);
  assert.deepEqual(okTpl.json().template.allowedTools, [
    "bootstrap_room",
    "get_updates",
    "request_dependency",
  ]);

  // Unknown MCP tool rejected by Zod validation
  const badTpl = await app.inject({
    method: "POST",
    url: "/api/gui/role-templates",
    headers,
    payload: {
      id: "CUSTOM:BAD",
      label: "Bad Role",
      subscriptions: ["tasks"],
      allowedTools: ["nonexistent_shell_exec"],
      promptTemplate: "Should fail strict Zod MCP tool allowlist validation.",
    },
  });
  assert.equal(badTpl.statusCode, 400);

  await app.close();
  db.close();
});

test("Demo simulation runs only in mock mode and populates 4-agent workflow", async () => {
  const db = new DaemonDatabase(":memory:");
  const transport = new LocalMockTransport(db, BOT_A);
  const token = "e".repeat(64);
  const headers = { authorization: `Bearer ${token}` };
  const app = buildDaemonServer({ db, transport, authToken: token });

  const roomId = "123456789012345678";
  await app.inject({
    method: "POST",
    url: "/api/rooms/init",
    headers,
    payload: { roomId, name: "demo-hackathon-app", selfBotHandle: "lead-bot", selfRole: "LEAD" },
  });

  const health = (await app.inject({ method: "GET", url: "/health" })).json();
  assert.equal(health.mockMode, true);

  const sim = await app.inject({
    method: "POST",
    url: `/api/gui/rooms/${roomId}/demo-simulate`,
    headers,
  });
  assert.equal(sim.statusCode, 200);
  const snap = sim.json().snapshot;
  assert.equal(snap.agents.length, 4);
  assert.equal(snap.negotiation.round, 2);
  assert.equal(snap.negotiation.finalized, true);
  assert.equal(snap.negotiation.consensusMatch, true);
  assert.equal(snap.tasks.length, 2);
  assert.equal(snap.locks.length, 1);
  assert.equal(snap.locks[0].pathGlob, "src/auth/login.ts");
  assert.equal(snap.bugs.length, 1);
  assert.equal(snap.teacherNotes.length, 1);

  // Confirm idempotent second click does not duplicate rows
  const sim2 = await app.inject({
    method: "POST",
    url: `/api/gui/rooms/${roomId}/demo-simulate`,
    headers,
  });
  assert.equal(sim2.json().snapshot.tasks.length, 2);
  assert.equal(sim2.json().snapshot.bugs.length, 1);
  assert.equal(sim2.json().snapshot.teacherNotes.length, 1);

  // Confirm rejected when not in mock mode
  const liveTransport = Object.assign(new LocalMockTransport(db, BOT_A), { isMock: false });
  const liveApp = buildDaemonServer({ db, transport: liveTransport, authToken: token });
  const blocked = await liveApp.inject({
    method: "POST",
    url: `/api/gui/rooms/${roomId}/demo-simulate`,
    headers,
  });
  assert.equal(blocked.statusCode, 403);

  await liveApp.close();
  await app.close();
  db.close();
});
