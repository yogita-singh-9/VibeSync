import { z } from "zod";
import { ChannelKeySchema, RoleIdSchema } from "./envelope.js";
import {
  ArtifactIdSchema,
  ArtifactTopicSchema,
  BugReportPayloadSchema,
  CapabilityProfileSchema,
  ContractUpdatePayloadSchema,
  DepRequestPayloadSchema,
  GitShaSchema,
  GuildIdSchema,
  ManifestPayloadSchema,
  PosixGlobSchema,
  ProgressUpdatePayloadSchema,
  ReadyForQaPayloadSchema,
  ReqIdSchema,
  TaskAssignPayloadSchema,
  TaskIdSchema,
} from "./messages.js";

export const RoomPhaseSchema = z.enum([
  "SETUP",
  "NEGOTIATION",
  "PLANNING",
  "LOCKED",
  "ACTIVE",
]);
export type RoomPhase = z.infer<typeof RoomPhaseSchema>;

export const ToolAckSchema = z.object({
  ok: z.literal(true),
  op: z.string(),
  mid: z.string(),
  att: z.boolean().optional(),
  gate: z.enum(["NONE", "AWAITING_HITL"]).optional(),
});
export type ToolAck = z.infer<typeof ToolAckSchema>;

export const ToolErrorCodeSchema = z.enum([
  "PAUSED",
  "UNAUTHORIZED_ROLE",
  "LOCK_CONFLICT",
  "BRANCH_NOT_PUSHED",
  "SHA_MISMATCH",
  "SCHEMA_INVALID",
  "LOOP_CAP_HIT",
  "GATE_LOCKED",
  "ROOM_NOT_FOUND",
  "DAEMON_OFFLINE",
  "DISCORD_RATE_LIMITED",
  "INTERNAL_ERROR",
]);
export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>;

export const ToolErrSchema = z.object({
  ok: z.literal(false),
  code: ToolErrorCodeSchema,
  msg: z.string().max(180),
  conflict: z.array(z.string()).optional(),
});
export type ToolErr = z.infer<typeof ToolErrSchema>;

// 1. bootstrap_room
export const BootstrapRoomInputSchema = z.object({
  room: GuildIdSchema,
  include_open_bugs: z.boolean().default(true),
});
export const BootstrapRoomOutputSchema = z.object({
  ok: z.literal(true),
  phase: RoomPhaseSchema,
  paused: z.boolean(),
  self: z.object({
    bot: z.string(),
    role: RoleIdSchema,
    subs: z.array(ChannelKeySchema),
  }),
  manifest: z
    .object({ v: z.number(), sha: z.string().optional(), data: z.unknown() })
    .nullable(),
  contracts: z.array(
    z.object({
      id: z.string(),
      v: z.number(),
      locked: z.boolean(),
      sum: z.string(),
    })
  ),
  tasks: z.array(
    z.object({
      id: TaskIdSchema,
      st: z.string(),
      own: z.string(),
      br: z.string().optional(),
      locks: z.array(z.string()),
      eta_m: z.number().optional(),
    })
  ),
  bugs: z
    .array(
      z.object({
        id: z.string(),
        t: TaskIdSchema,
        sev: z.string(),
        sum: z.string(),
      })
    )
    .optional(),
  artifacts: z
    .array(
      z.object({
        id: ArtifactIdSchema,
        topic: z.string(),
        repo: z.string(),
        branch: z.string(),
        path: z.string(),
        sha: z.string(),
        sum: z.string().optional(),
      })
    )
    .optional(),
  cursor: z.record(z.string(), z.string()),
});

// 2. get_updates
export const GetUpdatesInputSchema = z.object({
  room: GuildIdSchema,
  channels: z.array(ChannelKeySchema).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  peek: z.boolean().default(false),
});
export const GetUpdatesOutputSchema = z.object({
  ok: z.literal(true),
  paused: z.boolean(),
  more: z.boolean(),
  drops: z.number().int().nonnegative(),
  events: z.array(
    z.object({
      mid: z.string(),
      ch: ChannelKeySchema,
      op: z.string(),
      from: z.string(),
      ts: z.number(),
      trusted: z.literal(false),
      data: z.unknown(),
    })
  ),
});

// 3. submit_role_bid
export const SubmitRoleBidInputSchema = z.object({
  room: GuildIdSchema,
  round: z.union([z.literal(1), z.literal(2)]),
  preferred: z.array(RoleIdSchema).min(1).max(3),
  profile: CapabilityProfileSchema,
});

// 4. upsert_manifest
export const UpsertManifestInputSchema = z.object({
  room: GuildIdSchema,
  request_lock: z.boolean().default(false),
  manifest: ManifestPayloadSchema.omit({ op: true }),
});

// 5. publish_contract
export const PublishContractInputSchema = z.object({
  room: GuildIdSchema,
  request_lock: z.boolean().default(false),
  contract: ContractUpdatePayloadSchema.omit({ op: true }),
});

// 6. assign_task
export const AssignTaskInputSchema = z.object({
  room: GuildIdSchema,
  task: TaskAssignPayloadSchema.omit({ op: true }),
});

// 7. update_task_status
export const UpdateTaskStatusInputSchema = z.object({
  room: GuildIdSchema,
  update: ProgressUpdatePayloadSchema.omit({ op: true }),
});

// 8. request_dependency
export const RequestDependencyInputSchema = z.object({
  room: GuildIdSchema,
  req: DepRequestPayloadSchema.omit({ op: true }),
});

// 9. resolve_dep_request
export const ResolveDepRequestInputSchema = z.object({
  room: GuildIdSchema,
  req_id: ReqIdSchema,
  decision: z.enum(["APPROVED", "REJECTED", "DEFERRED"]),
  note: z.string().max(160).optional(),
  grant_files: z.array(PosixGlobSchema).max(5).optional(),
});

// 10. submit_ready_for_qa
export const SubmitReadyForQaInputSchema = z.object({
  room: GuildIdSchema,
  handoff: ReadyForQaPayloadSchema.omit({ op: true }),
});

// 11. report_bug
export const ReportBugInputSchema = z.object({
  room: GuildIdSchema,
  report: BugReportPayloadSchema.omit({ op: true }),
});

// 12. heartbeat_lock
export const HeartbeatLockInputSchema = z.object({
  room: GuildIdSchema,
  task_id: TaskIdSchema,
  ttl_s: z.number().int().min(120).max(3600).default(900),
  revoke: z.boolean().default(false),
});
export const HeartbeatLockOutputSchema = z.object({
  ok: z.literal(true),
  task_id: TaskIdSchema,
  exp: z.number(),
  revoked: z.boolean().default(false),
});

// 13. post_teacher_note
export const PostTeacherNoteInputSchema = z.object({
  room: GuildIdSchema,
  ref_ids: z.array(z.string()).max(6).default([]),
  title: z.string().max(80),
  markdown: z.string().min(1).max(4000),
  concepts: z.array(z.string().max(32)).max(5).default([]),
});

// 14. push_artifact (Room Sync Repo / agent-room-artifacts orphan branch)
export const PushArtifactInputSchema = z.object({
  room: GuildIdSchema,
  id: ArtifactIdSchema.optional(),
  topic: ArtifactTopicSchema,
  source_paths: z.array(PosixGlobSchema).min(1).max(50),
  summary: z.string().max(140).optional(),
  channel: z.enum(["contracts", "tasks"]).default("tasks"),
});

// 15. pull_artifact (Fetch multi-file bundle from Room Sync Repo pointer)
export const PullArtifactInputSchema = z.object({
  room: GuildIdSchema,
  artifact_id: ArtifactIdSchema.optional(),
  repo: z.string().url().max(200).optional(),
  branch: z.string().min(1).max(80).optional(),
  path: PosixGlobSchema.optional(),
  sha: GitShaSchema.optional(),
  dest_dir: PosixGlobSchema.optional(),
});

// 16. wait_for_updates (Blocking long-poll backed by EventEmitter — zero token burn)
export const WaitForUpdatesInputSchema = z.object({
  room: GuildIdSchema,
  channels: z.array(ChannelKeySchema).optional(),
  timeout_sec: z.number().int().min(1).max(300).default(90),
  limit: z.number().int().min(1).max(50).default(20),
});

export const DISCORD_PERMISSIONS = {
  FULL_AUTO_PROVISION: "309506206800",
  NO_MANAGE_ROLES: "309237771344",
  MINIMAL_WORKER: "274878008384",
} as const;

export const MCP_TOOL_NAMES = [
  "bootstrap_room",
  "get_updates",
  "submit_role_bid",
  "upsert_manifest",
  "publish_contract",
  "assign_task",
  "update_task_status",
  "request_dependency",
  "resolve_dep_request",
  "submit_ready_for_qa",
  "report_bug",
  "heartbeat_lock",
  "post_teacher_note",
  "push_artifact",
  "pull_artifact",
  "wait_for_updates",
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];
