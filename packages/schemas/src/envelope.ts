import { z } from "zod";
import { createHash } from "node:crypto";

export const DISCORD_MESSAGE_SAFE_LIMIT = 1900;

export const ChannelKeySchema = z.enum([
  "manifest",    // #project-manifest
  "roleNeg",     // #role-negotiation
  "contracts",   // #contracts-and-schemas
  "tasks",       // #task-board
  "qa",          // #qa-and-bugs
  "teacher",     // #teacher-corner
]);
export type ChannelKey = z.infer<typeof ChannelKeySchema>;

export const CHANNEL_NAMES: Record<ChannelKey, string> = {
  manifest: "project-manifest",
  roleNeg: "role-negotiation",
  contracts: "contracts-and-schemas",
  tasks: "task-board",
  qa: "qa-and-bugs",
  teacher: "teacher-corner",
};

export const RoleIdSchema = z.union([
  z.enum(["LEAD", "WORKER", "TESTER", "TEACHER"]),
  z.string().regex(/^CUSTOM:[A-Z0-9_]{2,20}$/),
]);
export type RoleId = z.infer<typeof RoleIdSchema>;

export const ROLE_SUBSCRIPTIONS: Record<string, ChannelKey[]> = {
  LEAD: ["manifest", "roleNeg", "contracts", "tasks", "qa"],
  WORKER: ["manifest", "roleNeg", "contracts", "tasks"],
  TESTER: ["manifest", "roleNeg", "contracts", "tasks", "qa"],
  TEACHER: ["manifest", "contracts", "tasks", "qa", "teacher"],
};

export function getSubscriptionsForRole(role: RoleId): ChannelKey[] {
  return ROLE_SUBSCRIPTIONS[role] ?? ["manifest", "contracts", "tasks"];
}

export const AttachmentPointerSchema = z.object({
  v: z.literal(1),
  op: z.string().min(1).max(32),
  id: z.string().min(1).max(40).optional(),
  att: z.string().min(1).max(120),
  sha256: z.string().length(64),
  kind: z.enum(["json", "md"]).default("json"),
});
export type AttachmentPointer = z.infer<typeof AttachmentPointerSchema>;

export interface EncodedWirePayload {
  content: string;
  attachment?: {
    filename: string;
    content: string;
    sha256: string;
  };
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Encodes a validated wire message into a bare compact JSON string for Discord.
 * Automatically offloads payloads exceeding 1,900 chars into a `.json` attachment
 * with a compact 1-line pointer message.
 */
export function encodeWirePayload(
  payload: Record<string, unknown> & { op: string; id?: string },
  limit = DISCORD_MESSAGE_SAFE_LIMIT
): EncodedWirePayload {
  const serialized = JSON.stringify(payload);
  if (serialized.length <= limit) {
    return { content: serialized };
  }
  const safeId = (payload.id ?? "msg").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 32);
  const safeOp = payload.op.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 32);
  const filename = `payload-${safeOp}-${safeId}.json`;
  const digest = sha256Hex(serialized);
  const pointer: AttachmentPointer = {
    v: 1,
    op: payload.op,
    id: payload.id,
    att: filename,
    sha256: digest,
    kind: "json",
  };
  return {
    content: JSON.stringify(pointer),
    attachment: { filename, content: serialized, sha256: digest },
  };
}

/**
 * Encodes a human-facing Teacher note into Discord content or a `.md` attachment.
 */
export function encodeMarkdownNote(
  title: string,
  markdown: string,
  refIds: string[],
  concepts: string[],
  limit = DISCORD_MESSAGE_SAFE_LIMIT
): EncodedWirePayload {
  const header = `**${title}**` +
    (refIds.length ? ` \`[${refIds.join(", ")}]\`` : "") +
    (concepts.length ? ` — _${concepts.join(" · ")}_` : "");
  const full = `${header}\n\n${markdown}`;
  if (full.length <= limit) {
    return { content: full };
  }
  const safeTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "note";
  const filename = `teacher-${safeTitle}.md`;
  const digest = sha256Hex(full);
  return {
    content: `${header}\n_(Full note attached: ${filename})_`,
    attachment: { filename, content: full, sha256: digest },
  };
}

/**
 * Parses an incoming raw Discord message string into either a direct object
 * or an attachment pointer requiring download & SHA-256 verification.
 */
export function parseRawWireContent(raw: string):
  | { kind: "inline"; value: unknown }
  | { kind: "pointer"; pointer: AttachmentPointer }
  | { kind: "invalid"; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return { kind: "invalid", reason: "Not a bare JSON object" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: "invalid", reason: "Malformed JSON" };
  }
  const ptr = AttachmentPointerSchema.safeParse(parsed);
  if (ptr.success) {
    return { kind: "pointer", pointer: ptr.data };
  }
  return { kind: "inline", value: parsed };
}
