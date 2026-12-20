import test from "node:test";
import assert from "node:assert/strict";
import {
  encodeWirePayload,
  parseRawWireContent,
  sha256Hex,
  WireMessageSchema,
  DISCORD_MESSAGE_SAFE_LIMIT,
  encodeMarkdownNote,
} from "./index.js";

test("WireMessageSchema accepts all 7 core inter-agent ops", () => {
  const samples = [
    {
      op: "ROLE_BID",
      rnd: 1,
      pref: ["LEAD", "WORKER"],
      cap: { tier: "XL", ctx_k: 200, spd: "MED", tools: ["SHELL", "GIT", "TESTS"], can_lead: true },
    },
    {
      op: "TASK_ASSIGN",
      id: "T-01",
      own: "dev1-bot",
      title: "Implement JWT middleware",
      br: "agent/dev1-bot/T-01",
      locks: ["src/auth/**"],
      eta_m: 45,
      ac: ["Validates Bearer tokens", "Rejects expired JWTs with 401"],
    },
    {
      op: "CONTRACT_UPDATE",
      id: "auth-api",
      ver: 2,
      kind: "TS_IFACE",
      status: "PROPOSED",
      sum: "Added refreshToken response field",
      spec: "export interface AuthRes { access: string; refresh: string; }",
    },
    {
      op: "DEP_REQUEST",
      id: "DR-01",
      t: "T-01",
      kind: "PKG_ADD",
      target: "package.json",
      pkgs: ["jose@^5.9.0"],
      why: "Verify HS256 JWT tokens",
    },
    {
      op: "READY_FOR_QA",
      id: "T-01",
      br: "agent/dev1-bot/T-01",
      sha: "a1b2c3d",
      files: ["src/auth/jwt.ts"],
      tests: { pass: 12, fail: 0 },
    },
    {
      op: "BUG_REPORT",
      id: "B-01",
      t: "T-01",
      br: "agent/dev1-bot/T-01",
      sha: "a1b2c3d",
      verdict: "FAIL",
      sev: "P1",
      own: "dev1-bot",
      items: [
        {
          loc: "src/auth/jwt.ts:42",
          kind: "EDGE",
          exp: "401 on empty token",
          got: "500 unhandled TypeError",
        },
      ],
    },
    {
      op: "PROGRESS_UPDATE",
      id: "T-01",
      st: "IN_PROGRESS",
      pct: 50,
      eta_m: 20,
    },
  ];

  for (const s of samples) {
    const res = WireMessageSchema.safeParse(s);
    assert.equal(res.success, true, `Failed to parse ${s.op}: ${JSON.stringify(res)}`);
  }
});

test("WireMessageSchema rejects path traversal in locks", () => {
  const bad = WireMessageSchema.safeParse({
    op: "TASK_ASSIGN",
    id: "T-02",
    own: "dev2",
    title: "Bad lock",
    br: "agent/dev2/T-02",
    locks: ["../outside/secret.ts"],
    eta_m: 15,
    ac: ["Nope"],
  });
  assert.equal(bad.success, false);
});

test("encodeWirePayload stays inline under limit and offloads to attachment above limit", () => {
  const small = encodeWirePayload({ v: 1, op: "ACK", id: "T-01", ref: "T-01" });
  assert.equal(small.attachment, undefined);
  assert.equal(parseRawWireContent(small.content).kind, "inline");

  const hugeSpec = "x".repeat(DISCORD_MESSAGE_SAFE_LIMIT + 500);
  const large = encodeWirePayload({
    v: 1,
    op: "CONTRACT_UPDATE",
    id: "big-api",
    spec: hugeSpec,
  });
  assert.ok(large.attachment, "expected attachment offload");
  assert.ok(large.content.length < 300, "pointer should be tiny");
  assert.equal(large.attachment.sha256, sha256Hex(large.attachment.content));

  const decoded = parseRawWireContent(large.content);
  assert.equal(decoded.kind, "pointer");
  if (decoded.kind === "pointer") {
    assert.equal(decoded.pointer.sha256, large.attachment.sha256);
    assert.equal(decoded.pointer.att, "payload-CONTRACT_UPDATE-big-api.json");
  }
});

test("encodeMarkdownNote offloads long teacher explanations", () => {
  const md = "Concept explanation. ".repeat(150);
  const encoded = encodeMarkdownNote("JWT Middleware", md, ["T-01"], ["Auth", "Middleware"]);
  assert.ok(encoded.attachment);
  assert.ok(encoded.attachment.filename.endsWith(".md"));
});
