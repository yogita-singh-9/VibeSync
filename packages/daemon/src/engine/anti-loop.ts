import { WireMessageSchema, type WireMessage } from "@agentroom/schemas";
import type { DaemonDatabase, RoomRecord } from "../db/client.js";

export const DEFAULT_MAX_BOT_TURNS_PER_THREAD = 6;

export type IngestDecision =
  | { accept: true; suppressed: boolean; parsed: WireMessage; reason?: string }
  | { accept: false; reason: string };

/**
 * Enforces allowlist, self-message filtering, strict Zod validation,
 * and ACK suppression (ACKs are logged locally but never wake an LLM turn).
 */
export function evaluateInboundMessage(params: {
  room: RoomRecord;
  authorId: string;
  authorIsBot: boolean;
  rawValue: unknown;
  allowSelf?: boolean;
}): IngestDecision {
  const { room, authorId, authorIsBot, rawValue, allowSelf } = params;

  // Never ingest own bot messages during live listening (backfill may pass allowSelf=true)
  if (!allowSelf && room.selfBotId && authorId === room.selfBotId) {
    return { accept: false, reason: "SELF_MESSAGE" };
  }

  // Strictly enforce allowlist (always allow own bot id when allowSelf=true)
  if (authorIsBot) {
    const isSelf = Boolean(allowSelf && room.selfBotId && authorId === room.selfBotId);
    if (!isSelf && !room.allowlistBots.includes(authorId)) {
      return { accept: false, reason: "BOT_NOT_ALLOWLISTED" };
    }
  } else {
    if (!room.allowlistUsers.includes(authorId)) {
      return { accept: false, reason: "USER_NOT_ALLOWLISTED" };
    }
  }

  const parsed = WireMessageSchema.safeParse(rawValue);
  if (!parsed.success) {
    return { accept: false, reason: "SCHEMA_INVALID" };
  }

  // Suppress ACK-only messages from triggering LLM turns
  if (parsed.data.op === "ACK") {
    return { accept: true, suppressed: true, parsed: parsed.data, reason: "ACK_SUPPRESSED" };
  }

  // GATE_EVENT approvals only trusted from allowlisted human users
  if (parsed.data.op === "GATE_EVENT" && parsed.data.st !== "PENDING" && authorIsBot) {
    return { accept: false, reason: "BOT_CANNOT_APPROVE_GATE" };
  }

  return { accept: true, suppressed: false, parsed: parsed.data };
}

/**
 * Prevents runaway bot-to-bot loops by capping consecutive exchanges per thread/task.
 */
export function checkAndRecordOutboundTurn(
  db: DaemonDatabase,
  roomId: string,
  threadKey: string,
  botId: string,
  maxTurns: number = DEFAULT_MAX_BOT_TURNS_PER_THREAD
): { allowed: true; turn: number } | { allowed: false; turn: number } {
  const current = db.getThreadTurns(roomId, threadKey);
  const wouldIncrement = current.lastBotId !== botId;
  const next = wouldIncrement ? current.consecutiveBotTurns + 1 : current.consecutiveBotTurns;
  if (next > maxTurns) {
    return { allowed: false, turn: current.consecutiveBotTurns };
  }
  const saved = db.bumpThreadTurn(roomId, threadKey, botId);
  return { allowed: true, turn: saved };
}
