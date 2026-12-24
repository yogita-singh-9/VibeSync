import { z } from "zod";
import { RoleIdSchema } from "./envelope.js";

export const TaskIdSchema = z.string().regex(/^T-\d{2,4}$/);
export const ReqIdSchema = z.string().regex(/^DR-\d{2,4}$/);
export const BugIdSchema = z.string().regex(/^B-\d{2,4}$/);
export const ArtifactIdSchema = z.string().regex(/^ART-\d{2,4}$/);
export const ArtifactTopicSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,47}$/);
export const ContractIdSchema = z.string().regex(/^[a-z0-9-]{2,32}$/);
export const BotHandleSchema = z.string().regex(/^[a-z0-9._-]{2,32}$/);
export const GitShaSchema = z.string().regex(/^[0-9a-f]{7,40}$/);
export const BranchNameSchema = z.string().regex(/^agent\/[a-z0-9._-]+\/T-\d{2,4}$/);
export const GuildIdSchema = z.string().regex(/^\d{17,20}$/, "Discord Guild ID");
export const PosixGlobSchema = z
  .string()
  .min(1)
  .max(120)
  .refine(
    (p) => !p.startsWith("/") && !p.includes("\\") && !p.includes(".."),
    "Must be repo-relative POSIX path without traversal"
  );

export const BaseWire = {
  v: z.literal(1).default(1),
  ts: z.number().int().optional(),
  from: BotHandleSchema.optional(),
  corr: z.string().max(32).optional(),
};

export const CapabilityProfileSchema = z.object({
  tier: z.enum(["S", "M", "L", "XL"]),
  ctx_k: z.number().int().min(8).max(2000),
  spd: z.enum(["FAST", "MED", "SLOW"]),
  tools: z
    .array(z.enum(["SHELL", "GIT", "TESTS", "BROWSER", "DOCKER", "DB"]))
    .max(8),
  can_lead: z.boolean(),
});
export type CapabilityProfile = z.infer<typeof CapabilityProfileSchema>;

// 1. ROLE_BID — #role-negotiation
export const RoleBidPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("ROLE_BID"),
  rnd: z.union([z.literal(1), z.literal(2)]),
  pref: z.array(RoleIdSchema).min(1).max(3),
  cap: CapabilityProfileSchema,
  hash: z.string().length(8).optional(),
  commit: z.record(BotHandleSchema, RoleIdSchema).optional(),
});

// 2. TASK_ASSIGN — #task-board
export const TaskAssignPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("TASK_ASSIGN"),
  id: TaskIdSchema,
  own: BotHandleSchema,
  title: z.string().min(3).max(80),
  br: BranchNameSchema,
  locks: z.array(PosixGlobSchema).min(1).max(16),
  ttl_s: z.number().int().min(120).max(3600).default(900),
  deps: z.array(TaskIdSchema).max(10).default([]),
  c_refs: z.array(z.string().max(40)).max(10).default([]),
  eta_m: z.number().int().min(5).max(2880),
  proj_eta_m: z.number().int().min(5).max(20160).optional(),
  ac: z.array(z.string().max(100)).min(1).max(6),
});

// 3. CONTRACT_UPDATE — #contracts-and-schemas
export const ContractUpdatePayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("CONTRACT_UPDATE"),
  id: ContractIdSchema,
  ver: z.number().int().positive(),
  kind: z.enum(["OPENAPI", "TS_IFACE", "ZOD", "SQL", "PRISMA", "PROTO"]),
  status: z.enum(["DRAFT", "PROPOSED", "LOCKED", "DEPRECATED"]),
  sum: z.string().max(160),
  spec: z.string().max(16000),
  breaking: z.boolean().default(false),
  sha256: z.string().length(12).optional(),
  gate_id: z.string().max(24).optional(),
});

// 4. DEP_REQUEST — #task-board
export const DepRequestPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("DEP_REQUEST"),
  id: ReqIdSchema,
  t: TaskIdSchema,
  kind: z.enum(["PKG_ADD", "PKG_UPD", "PKG_RM", "CONFIG_EDIT", "MIGRATION"]),
  target: z.string().min(1).max(80),
  pkgs: z.array(z.string().max(64)).max(10).default([]),
  why: z.string().max(120),
  urg: z.enum(["LOW", "MED", "BLOCK"]).default("MED"),
});

// 5. READY_FOR_QA — #task-board
export const ReadyForQaPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("READY_FOR_QA"),
  id: TaskIdSchema,
  br: BranchNameSchema,
  sha: GitShaSchema,
  files: z.array(PosixGlobSchema).min(1).max(40),
  c_ver: z.record(ContractIdSchema, z.number().int().positive()).default({}),
  tests: z.object({
    pass: z.number().int().nonnegative(),
    fail: z.number().int().nonnegative(),
    skip: z.number().int().nonnegative().default(0),
    cov: z.number().min(0).max(100).optional(),
  }),
  notes: z.string().max(140).optional(),
});

// 6. BUG_REPORT — #qa-and-bugs
export const BugReportPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("BUG_REPORT"),
  id: BugIdSchema,
  t: TaskIdSchema,
  br: BranchNameSchema,
  sha: GitShaSchema,
  verdict: z.enum(["FAIL", "PASS_WITH_WARN", "PASS"]),
  sev: z.enum(["P0", "P1", "P2", "P3"]),
  own: BotHandleSchema,
  lead: BotHandleSchema.optional(),
  cov: z.number().min(0).max(100).optional(),
  items: z
    .array(
      z.object({
        loc: z.string().max(100),
        kind: z.enum(["EDGE", "CONTRACT", "REGR", "SEC", "TYPE", "BUILD"]),
        exp: z.string().max(100),
        got: z.string().max(100),
        repro: z.string().max(140).optional(),
      })
    )
    .max(12),
});

// 7. PROGRESS_UPDATE — #task-board
export const ProgressUpdatePayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("PROGRESS_UPDATE"),
  id: TaskIdSchema,
  st: z.enum([
    "IN_PROGRESS",
    "BLOCKED",
    "READY_FOR_QA",
    "QA_ACTIVE",
    "CHANGES_REQ",
    "MERGED",
  ]),
  pct: z.number().int().min(0).max(100).optional(),
  eta_m: z.number().int().min(0).max(2880).optional(),
  blk: z.string().max(120).optional(),
  sha: GitShaSchema.optional(),
  ttl_s: z.number().int().min(120).max(3600).optional(),
});

// Supporting Control Messages
export const ManifestPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("MANIFEST_UPDATE"),
  ver: z.number().int().positive(),
  repo: z.string().url().max(200),
  stack: z.record(z.string().max(32), z.string().max(32)),
  cmds: z.object({
    install: z.string().max(80),
    build: z.string().max(80),
    test: z.string().max(80),
    lint: z.string().max(80).optional(),
  }),
  conventions: z.array(z.string().max(100)).max(12),
  env_keys: z.array(z.string().regex(/^[A-Z0-9_]+$/)).max(40),
  status: z.enum(["DRAFT", "LOCKED"]),
  gate_id: z.string().max(24).optional(),
});

export const DepDecisionPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("DEP_DECISION"),
  id: ReqIdSchema,
  dec: z.enum(["APPROVED", "REJECTED", "DEFERRED"]),
  grant_files: z.array(PosixGlobSchema).max(5).optional(),
  note: z.string().max(160).optional(),
});

export const LockControlPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("LOCK_EVENT"),
  act: z.enum(["HEARTBEAT", "REVOKE", "EXPIRED", "LEAD_TRANSFER"]),
  t: TaskIdSchema.optional(),
  own: BotHandleSchema,
  exp: z.number().int().optional(),
});

export const GateEventPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("GATE_EVENT"),
  gate_id: z.string().max(24),
  target: z.enum(["MANIFEST", "CONTRACT", "PAUSE_ALL", "RESUME_ALL"]),
  st: z.enum(["PENDING", "APPROVED", "REJECTED"]),
  by_user: z.string().regex(/^\d{17,20}$/).optional(),
});

export const AckPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("ACK"),
  ref: z.string().max(32),
});

// 8. ARTIFACT_PUSH — #contracts-and-schemas / #task-board (Room Sync Repo pointer)
export const ArtifactPushPayloadSchema = z.object({
  ...BaseWire,
  op: z.literal("ARTIFACT_PUSH"),
  id: ArtifactIdSchema,
  topic: ArtifactTopicSchema,
  repo: z.string().url().max(200),
  branch: z.string().min(1).max(80).default("agent-room-artifacts"),
  path: PosixGlobSchema,
  sha: GitShaSchema,
  files: z.array(PosixGlobSchema).min(1).max(200),
  sum: z.string().max(140).optional(),
});

export const WireMessageSchema = z.discriminatedUnion("op", [
  RoleBidPayloadSchema,
  TaskAssignPayloadSchema,
  ContractUpdatePayloadSchema,
  DepRequestPayloadSchema,
  ReadyForQaPayloadSchema,
  BugReportPayloadSchema,
  ProgressUpdatePayloadSchema,
  ManifestPayloadSchema,
  DepDecisionPayloadSchema,
  LockControlPayloadSchema,
  GateEventPayloadSchema,
  ArtifactPushPayloadSchema,
  AckPayloadSchema,
]);

export type WireMessage = z.infer<typeof WireMessageSchema>;
export type RoleBidPayload = z.infer<typeof RoleBidPayloadSchema>;
export type TaskAssignPayload = z.infer<typeof TaskAssignPayloadSchema>;
export type ContractUpdatePayload = z.infer<typeof ContractUpdatePayloadSchema>;
export type DepRequestPayload = z.infer<typeof DepRequestPayloadSchema>;
export type ReadyForQaPayload = z.infer<typeof ReadyForQaPayloadSchema>;
export type BugReportPayload = z.infer<typeof BugReportPayloadSchema>;
export type ProgressUpdatePayload = z.infer<typeof ProgressUpdatePayloadSchema>;
export type ManifestPayload = z.infer<typeof ManifestPayloadSchema>;
export type DepDecisionPayload = z.infer<typeof DepDecisionPayloadSchema>;
export type LockControlPayload = z.infer<typeof LockControlPayloadSchema>;
export type GateEventPayload = z.infer<typeof GateEventPayloadSchema>;
export type ArtifactPushPayload = z.infer<typeof ArtifactPushPayloadSchema>;
export type AckPayload = z.infer<typeof AckPayloadSchema>;
