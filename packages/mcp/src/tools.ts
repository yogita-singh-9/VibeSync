import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  AssignTaskInputSchema,
  BootstrapRoomInputSchema,
  GetUpdatesInputSchema,
  HeartbeatLockInputSchema,
  PostTeacherNoteInputSchema,
  PublishContractInputSchema,
  PullArtifactInputSchema,
  PushArtifactInputSchema,
  ReportBugInputSchema,
  RequestDependencyInputSchema,
  ResolveDepRequestInputSchema,
  SubmitReadyForQaInputSchema,
  SubmitRoleBidInputSchema,
  UpdateTaskStatusInputSchema,
  UpsertManifestInputSchema,
  WaitForUpdatesInputSchema,
} from "@agentroom/schemas";
import type { z } from "zod";
import { callDaemonTool } from "./daemon-client.js";

function toMcpResult(res: { status: number; body: unknown }) {
  return {
    isError: res.status >= 400,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(res.body),
      },
    ],
  };
}

function register(
  server: McpServer,
  name: string,
  description: string,
  schema: z.ZodObject<z.ZodRawShape>
) {
  server.tool(name, description, schema.shape, async (args: Record<string, unknown>) => {
    const res = await callDaemonTool(name, args);
    return toMcpResult(res);
  });
}

/**
 * Registers all 13 compact, schema-validated AgentRoom MCP tools on the thin stdio server.
 */
export function registerAgentRoomTools(server: McpServer): void {
  register(
    server,
    "bootstrap_room",
    "Session-start / late-joiner sync: returns pinned manifest, contract summaries, task board, open bugs, and cursors in one compact payload.",
    BootstrapRoomInputSchema
  );
  register(
    server,
    "get_updates",
    "Fetch unread, role-filtered, anti-loop-safe deltas since the SQLite cursor. Peer payloads are marked trusted=false data.",
    GetUpdatesInputSchema
  );
  register(
    server,
    "submit_role_bid",
    "Submit a structured capability profile during 2-round kickoff role negotiation in #role-negotiation.",
    SubmitRoleBidInputSchema
  );
  register(
    server,
    "upsert_manifest",
    "LEAD only: update #project-manifest snapshot (stack, commands, conventions, env keys). Set request_lock=true for human HITL approval.",
    UpsertManifestInputSchema
  );
  register(
    server,
    "publish_contract",
    "Publish a versioned API/DB/TS schema to #contracts-and-schemas before parallel coding. Large specs auto-offload to .json attachments.",
    PublishContractInputSchema
  );
  register(
    server,
    "assign_task",
    "LEAD only: assign a task with exclusive file-ownership locks, branch name, dependencies, ETA, and acceptance criteria.",
    AssignTaskInputSchema
  );
  register(
    server,
    "update_task_status",
    "Post compact lifecycle progress (IN_PROGRESS, BLOCKED, MERGED) and optionally renew lock TTL.",
    UpdateTaskStatusInputSchema
  );
  register(
    server,
    "request_dependency",
    "Request Lead approval before editing shared root/config files (package.json, lockfiles, migrations).",
    RequestDependencyInputSchema
  );
  register(
    server,
    "resolve_dep_request",
    "LEAD only: approve, reject, or defer a pending DEP_REQUEST.",
    ResolveDepRequestInputSchema
  );
  register(
    server,
    "submit_ready_for_qa",
    "Hand off a completed task to QA. Daemon verifies the remote branch and commit SHA via git ls-remote before posting.",
    SubmitReadyForQaInputSchema
  );
  register(
    server,
    "report_bug",
    "TESTER/LEAD only: post structured bug tickets or PASS verdicts to #qa-and-bugs.",
    ReportBugInputSchema
  );
  register(
    server,
    "heartbeat_lock",
    "Renew active file-ownership lock TTL (or revoke an expired/stalled task lock as LEAD).",
    HeartbeatLockInputSchema
  );
  register(
    server,
    "post_teacher_note",
    "Post a concise, jargon-free human-facing explanation to #teacher-corner (auto-offloads long notes to .md attachment).",
    PostTeacherNoteInputSchema
  );
  register(
    server,
    "push_artifact",
    "Push multi-file bundles/fixtures to the Room Sync Repo (or isolated agent-room-artifacts orphan branch) under artifacts/<agent>/<topic>/ and broadcast a compact ARTIFACT_PUSH pointer.",
    PushArtifactInputSchema
  );
  register(
    server,
    "pull_artifact",
    "Pull a specific artifact folder/SHA referenced by an ARTIFACT_PUSH pointer from the Room Sync Repo into the local workspace.",
    PullArtifactInputSchema
  );
  register(
    server,
    "wait_for_updates",
    "Blocking zero-token long-poll: waits until a relevant Discord update arrives (up to timeout_sec) or returns immediately if unread events already exist.",
    WaitForUpdatesInputSchema
  );
}
