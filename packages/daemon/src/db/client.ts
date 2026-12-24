import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import type { ChannelKey, RoleBidPayload, RoleId, RoomPhase } from "@agentroom/schemas";
import { DAEMON_DB_PATH } from "../config/runtime.js";
import { resolveRoleNegotiation, type BidEntry } from "../engine/negotiation.js";
import { evaluateTaskMergeReadiness, type BugEventInput } from "../engine/qa-gate.js";
import { buildWorkflowPrompts } from "../engine/prompts.js";

export interface RoomRow {
  room_id: string;
  name: string;
  repo_url: string | null;
  repo_path: string | null;
  sync_repo_url?: string | null;
  sync_branch?: string | null;
  paused: number;
  phase: RoomPhase;
  lead_bot_id: string | null;
  self_bot_id: string | null;
  self_bot_handle: string;
  self_role: RoleId;
  channels_json: string;
  allowlist_bots_json: string;
  allowlist_users_json: string;
  updated_at: number;
}

export interface RoomRecord {
  roomId: string;
  name: string;
  repoUrl: string | null;
  repoPath: string | null;
  syncRepoUrl: string | null;
  syncBranch: string | null;
  paused: boolean;
  phase: RoomPhase;
  leadBotId: string | null;
  selfBotId: string | null;
  selfBotHandle: string;
  selfRole: RoleId;
  channels: Partial<Record<ChannelKey, string>>;
  allowlistBots: string[];
  allowlistUsers: string[];
  updatedAt: number;
}

export interface StoredMessage {
  roomId: string;
  msgId: string;
  channelKey: ChannelKey;
  authorBotId: string;
  authorHandle: string;
  op: string;
  threadKey: string | null;
  ts: number;
  suppressed: boolean;
  payloadJson: string;
  pinned: boolean;
}

export interface LockRecord {
  roomId: string;
  pathGlob: string;
  taskId: string;
  ownerBotHandle: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface RoleTemplateRecord {
  id: string; // e.g. CUSTOM:DEVOPS
  label: string;
  subscriptions: ChannelKey[];
  allowedTools?: string[];
  promptTemplate: string;
  updatedAt: number;
}

export interface TeacherNoteRecord {
  id: string;
  roomId: string;
  title: string;
  markdown: string;
  refIds: string[];
  concepts: string[];
  authorHandle: string;
  ts: number;
}

const MIGRATION_001 = `
CREATE TABLE IF NOT EXISTS rooms (
  room_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo_url TEXT,
  repo_path TEXT,
  paused INTEGER NOT NULL DEFAULT 0,
  phase TEXT NOT NULL DEFAULT 'SETUP',
  lead_bot_id TEXT,
  self_bot_id TEXT,
  self_bot_handle TEXT NOT NULL DEFAULT 'local-bot',
  self_role TEXT NOT NULL DEFAULT 'WORKER',
  channels_json TEXT NOT NULL DEFAULT '{}',
  allowlist_bots_json TEXT NOT NULL DEFAULT '[]',
  allowlist_users_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cursors (
  room_id TEXT NOT NULL,
  channel_key TEXT NOT NULL,
  last_read_msg_id TEXT,
  pinned_snapshot_id TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, channel_key)
);

CREATE TABLE IF NOT EXISTS messages (
  room_id TEXT NOT NULL,
  msg_id TEXT NOT NULL,
  channel_key TEXT NOT NULL,
  author_bot_id TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  op TEXT NOT NULL,
  thread_key TEXT,
  ts INTEGER NOT NULL,
  suppressed INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  UNIQUE (room_id, msg_id)
);

CREATE INDEX IF NOT EXISTS idx_messages_room_ch_seq
  ON messages (room_id, channel_key, seq);

CREATE TABLE IF NOT EXISTS locks (
  room_id TEXT NOT NULL,
  path_glob TEXT NOT NULL,
  task_id TEXT NOT NULL,
  owner_bot_handle TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, path_glob)
);

CREATE TABLE IF NOT EXISTS thread_turns (
  room_id TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  consecutive_bot_turns INTEGER NOT NULL DEFAULT 0,
  last_bot_id TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, thread_key)
);

CREATE TABLE IF NOT EXISTS bot_handles (
  room_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  handle TEXT NOT NULL,
  PRIMARY KEY (room_id, bot_id)
);

CREATE TABLE IF NOT EXISTS role_templates (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  subscriptions_json TEXT NOT NULL,
  prompt_template TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS teacher_notes (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  title TEXT NOT NULL,
  markdown TEXT NOT NULL,
  ref_ids_json TEXT NOT NULL DEFAULT '[]',
  concepts_json TEXT NOT NULL DEFAULT '[]',
  author_handle TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_teacher_room_ts ON teacher_notes (room_id, ts DESC);
`;

function rowToRoom(row: RoomRow): RoomRecord {
  return {
    roomId: row.room_id,
    name: row.name,
    repoUrl: row.repo_url,
    repoPath: row.repo_path,
    syncRepoUrl: row.sync_repo_url ?? null,
    syncBranch: row.sync_branch ?? null,
    paused: row.paused === 1,
    phase: row.phase,
    leadBotId: row.lead_bot_id,
    selfBotId: row.self_bot_id,
    selfBotHandle: row.self_bot_handle,
    selfRole: row.self_role,
    channels: JSON.parse(row.channels_json) as Partial<Record<ChannelKey, string>>,
    allowlistBots: JSON.parse(row.allowlist_bots_json) as string[],
    allowlistUsers: JSON.parse(row.allowlist_users_json) as string[],
    updatedAt: row.updated_at,
  };
}

export class DaemonDatabase {
  public readonly db: Database.Database;

  constructor(dbPath: string = DAEMON_DB_PATH) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(MIGRATION_001);
    // Safe additive migration for Phase 5 allowed_tools_json column
    try {
      this.db.exec("ALTER TABLE role_templates ADD COLUMN allowed_tools_json TEXT NOT NULL DEFAULT '[]'");
    } catch {
      // Column already exists
    }
    // Safe additive migrations for Room Sync Repo columns
    try {
      this.db.exec("ALTER TABLE rooms ADD COLUMN sync_repo_url TEXT");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec("ALTER TABLE rooms ADD COLUMN sync_branch TEXT");
    } catch {
      // Column already exists
    }
  }

  close(): void {
    this.db.close();
  }

  upsertRoom(input: {
    roomId: string;
    name: string;
    repoUrl?: string | null;
    repoPath?: string | null;
    syncRepoUrl?: string | null;
    syncBranch?: string | null;
    phase?: RoomPhase;
    paused?: boolean;
    leadBotId?: string | null;
    selfBotId?: string | null;
    selfBotHandle?: string;
    selfRole?: RoleId;
    channels?: Partial<Record<ChannelKey, string>>;
    allowlistBots?: string[];
    allowlistUsers?: string[];
  }): RoomRecord {
    const existing = this.getRoom(input.roomId);
    const now = Math.floor(Date.now() / 1000);
    const merged: RoomRecord = {
      roomId: input.roomId,
      name: input.name,
      repoUrl: input.repoUrl ?? existing?.repoUrl ?? null,
      repoPath: input.repoPath ?? existing?.repoPath ?? null,
      syncRepoUrl: input.syncRepoUrl !== undefined ? input.syncRepoUrl : existing?.syncRepoUrl ?? null,
      syncBranch: input.syncBranch !== undefined ? input.syncBranch : existing?.syncBranch ?? null,
      paused: input.paused ?? existing?.paused ?? false,
      phase: input.phase ?? existing?.phase ?? "SETUP",
      leadBotId: input.leadBotId ?? existing?.leadBotId ?? null,
      selfBotId: input.selfBotId ?? existing?.selfBotId ?? null,
      selfBotHandle: input.selfBotHandle ?? existing?.selfBotHandle ?? "local-bot",
      selfRole: input.selfRole ?? existing?.selfRole ?? "WORKER",
      channels: input.channels ? { ...(existing?.channels ?? {}), ...input.channels } : existing?.channels ?? {},
      allowlistBots: input.allowlistBots ?? existing?.allowlistBots ?? [],
      allowlistUsers: input.allowlistUsers ?? existing?.allowlistUsers ?? [],
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO rooms (
          room_id, name, repo_url, repo_path, sync_repo_url, sync_branch, paused, phase, lead_bot_id,
          self_bot_id, self_bot_handle, self_role, channels_json,
          allowlist_bots_json, allowlist_users_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(room_id) DO UPDATE SET
          name = excluded.name,
          repo_url = excluded.repo_url,
          repo_path = excluded.repo_path,
          sync_repo_url = excluded.sync_repo_url,
          sync_branch = excluded.sync_branch,
          paused = excluded.paused,
          phase = excluded.phase,
          lead_bot_id = excluded.lead_bot_id,
          self_bot_id = excluded.self_bot_id,
          self_bot_handle = excluded.self_bot_handle,
          self_role = excluded.self_role,
          channels_json = excluded.channels_json,
          allowlist_bots_json = excluded.allowlist_bots_json,
          allowlist_users_json = excluded.allowlist_users_json,
          updated_at = excluded.updated_at`
      )
      .run(
        merged.roomId,
        merged.name,
        merged.repoUrl,
        merged.repoPath,
        merged.syncRepoUrl,
        merged.syncBranch,
        merged.paused ? 1 : 0,
        merged.phase,
        merged.leadBotId,
        merged.selfBotId,
        merged.selfBotHandle,
        merged.selfRole,
        JSON.stringify(merged.channels),
        JSON.stringify(merged.allowlistBots),
        JSON.stringify(merged.allowlistUsers),
        merged.updatedAt
      );

    return merged;
  }

  getRoom(roomId: string): RoomRecord | null {
    const row = this.db
      .prepare("SELECT * FROM rooms WHERE room_id = ?")
      .get(roomId) as RoomRow | undefined;
    return row ? rowToRoom(row) : null;
  }

  listRooms(): RoomRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM rooms ORDER BY updated_at DESC")
      .all() as RoomRow[];
    return rows.map(rowToRoom);
  }

  setPaused(roomId: string, paused: boolean): boolean {
    const info = this.db
      .prepare("UPDATE rooms SET paused = ?, updated_at = ? WHERE room_id = ?")
      .run(paused ? 1 : 0, Math.floor(Date.now() / 1000), roomId);
    return info.changes > 0;
  }

  setPhase(roomId: string, phase: RoomPhase): void {
    this.db
      .prepare("UPDATE rooms SET phase = ?, updated_at = ? WHERE room_id = ?")
      .run(phase, Math.floor(Date.now() / 1000), roomId);
  }

  recordMessage(msg: StoredMessage): boolean {
    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO messages (
          room_id, msg_id, channel_key, author_bot_id, author_handle,
          op, thread_key, ts, suppressed, payload_json, pinned
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        msg.roomId,
        msg.msgId,
        msg.channelKey,
        msg.authorBotId,
        msg.authorHandle,
        msg.op,
        msg.threadKey,
        msg.ts,
        msg.suppressed ? 1 : 0,
        msg.payloadJson,
        msg.pinned ? 1 : 0
      );
    return info.changes > 0;
  }

  getUnreadMessages(
    roomId: string,
    channels: ChannelKey[],
    limit: number
  ): {
    events: Array<{
      seq: number;
      msgId: string;
      channelKey: ChannelKey;
      authorHandle: string;
      op: string;
      ts: number;
      payloadJson: string;
    }>;
    droppedCount: number;
    hasMore: boolean;
  } {
    if (channels.length === 0) {
      return { events: [], droppedCount: 0, hasMore: false };
    }

    const cursorStmt = this.db.prepare(
      "SELECT last_read_msg_id FROM cursors WHERE room_id = ? AND channel_key = ?"
    );
    const seqStmt = this.db.prepare(
      "SELECT seq FROM messages WHERE room_id = ? AND msg_id = ?"
    );

    let allRows: Array<{
      seq: number;
      msg_id: string;
      channel_key: ChannelKey;
      author_handle: string;
      op: string;
      ts: number;
      suppressed: number;
      payload_json: string;
    }> = [];

    for (const ch of channels) {
      const c = cursorStmt.get(roomId, ch) as { last_read_msg_id: string | null } | undefined;
      let afterSeq = 0;
      if (c?.last_read_msg_id) {
        const s = seqStmt.get(roomId, c.last_read_msg_id) as { seq: number } | undefined;
        if (s) afterSeq = s.seq;
      }
      const rows = this.db
        .prepare(
          `SELECT seq, msg_id, channel_key, author_handle, op, ts, suppressed, payload_json
           FROM messages
           WHERE room_id = ? AND channel_key = ? AND seq > ?
           ORDER BY seq ASC`
        )
        .all(roomId, ch, afterSeq) as typeof allRows;
      allRows.push(...rows);
    }

    allRows.sort((a, b) => a.seq - b.seq);

    let droppedCount = 0;
    const unsuppressed: typeof allRows = [];
    for (const row of allRows) {
      if (row.suppressed === 1) {
        droppedCount++;
      } else {
        unsuppressed.push(row);
      }
    }

    const hasMore = unsuppressed.length > limit;
    const slice = unsuppressed.slice(0, limit);

    return {
      events: slice.map((r) => ({
        seq: r.seq,
        msgId: r.msg_id,
        channelKey: r.channel_key,
        authorHandle: r.author_handle,
        op: r.op,
        ts: r.ts,
        payloadJson: r.payload_json,
      })),
      droppedCount,
      hasMore,
    };
  }

  advanceCursor(roomId: string, channelKey: ChannelKey, msgId: string): void {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO cursors (room_id, channel_key, last_read_msg_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(room_id, channel_key) DO UPDATE SET
           last_read_msg_id = excluded.last_read_msg_id,
           updated_at = excluded.updated_at`
      )
      .run(roomId, channelKey, msgId, now);
  }

  getCursors(roomId: string): Record<string, string> {
    const rows = this.db
      .prepare(
        "SELECT channel_key, last_read_msg_id FROM cursors WHERE room_id = ? AND last_read_msg_id IS NOT NULL"
      )
      .all(roomId) as Array<{ channel_key: string; last_read_msg_id: string }>;
    const out: Record<string, string> = {};
    for (const r of rows) {
      out[r.channel_key] = r.last_read_msg_id;
    }
    return out;
  }

  getMessagesByOp(roomId: string, op: string): Array<{ msgId: string; payloadJson: string; ts: number }> {
    const rows = this.db
      .prepare(
        "SELECT msg_id, payload_json, ts FROM messages WHERE room_id = ? AND op = ? ORDER BY seq ASC"
      )
      .all(roomId, op) as Array<{ msg_id: string; payload_json: string; ts: number }>;
    return rows.map((r) => ({ msgId: r.msg_id, payloadJson: r.payload_json, ts: r.ts }));
  }

  getLocks(roomId: string): LockRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM locks WHERE room_id = ?")
      .all(roomId) as Array<{
      room_id: string;
      path_glob: string;
      task_id: string;
      owner_bot_handle: string;
      acquired_at: number;
      expires_at: number;
    }>;
    return rows.map((r) => ({
      roomId: r.room_id,
      pathGlob: r.path_glob,
      taskId: r.task_id,
      ownerBotHandle: r.owner_bot_handle,
      acquiredAt: r.acquired_at,
      expiresAt: r.expires_at,
    }));
  }

  upsertLock(lock: LockRecord): void {
    this.db
      .prepare(
        `INSERT INTO locks (room_id, path_glob, task_id, owner_bot_handle, acquired_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_id, path_glob) DO UPDATE SET
           task_id = excluded.task_id,
           owner_bot_handle = excluded.owner_bot_handle,
           acquired_at = excluded.acquired_at,
           expires_at = excluded.expires_at`
      )
      .run(
        lock.roomId,
        lock.pathGlob,
        lock.taskId,
        lock.ownerBotHandle,
        lock.acquiredAt,
        lock.expiresAt
      );
  }

  renewTaskLocks(roomId: string, taskId: string, ttlSeconds: number): number {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    this.db
      .prepare("UPDATE locks SET expires_at = ? WHERE room_id = ? AND task_id = ?")
      .run(exp, roomId, taskId);
    return exp;
  }

  revokeTaskLocks(roomId: string, taskId: string): number {
    const info = this.db
      .prepare("DELETE FROM locks WHERE room_id = ? AND task_id = ?")
      .run(roomId, taskId);
    return info.changes;
  }

  getThreadTurns(roomId: string, threadKey: string): { consecutiveBotTurns: number; lastBotId: string | null } {
    const row = this.db
      .prepare(
        "SELECT consecutive_bot_turns, last_bot_id FROM thread_turns WHERE room_id = ? AND thread_key = ?"
      )
      .get(roomId, threadKey) as { consecutive_bot_turns: number; last_bot_id: string | null } | undefined;
    return {
      consecutiveBotTurns: row?.consecutive_bot_turns ?? 0,
      lastBotId: row?.last_bot_id ?? null,
    };
  }

  bumpThreadTurn(roomId: string, threadKey: string, botId: string): number {
    const current = this.getThreadTurns(roomId, threadKey);
    const next = current.lastBotId === botId ? current.consecutiveBotTurns : current.consecutiveBotTurns + 1;
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO thread_turns (room_id, thread_key, consecutive_bot_turns, last_bot_id, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(room_id, thread_key) DO UPDATE SET
           consecutive_bot_turns = excluded.consecutive_bot_turns,
           last_bot_id = excluded.last_bot_id,
           updated_at = excluded.updated_at`
      )
      .run(roomId, threadKey, next, botId, now);
    return next;
  }

  resetThreadTurns(roomId: string, threadKey: string): void {
    this.db
      .prepare("DELETE FROM thread_turns WHERE room_id = ? AND thread_key = ?")
      .run(roomId, threadKey);
  }

  recordTeacherNote(note: TeacherNoteRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO teacher_notes (id, room_id, title, markdown, ref_ids_json, concepts_json, author_handle, ts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        note.id,
        note.roomId,
        note.title,
        note.markdown,
        JSON.stringify(note.refIds),
        JSON.stringify(note.concepts),
        note.authorHandle,
        note.ts
      );
  }

  listTeacherNotes(roomId: string, limit = 50): TeacherNoteRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM teacher_notes WHERE room_id = ? ORDER BY ts DESC LIMIT ?")
      .all(roomId, limit) as Array<{
      id: string;
      room_id: string;
      title: string;
      markdown: string;
      ref_ids_json: string;
      concepts_json: string;
      author_handle: string;
      ts: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      roomId: r.room_id,
      title: r.title,
      markdown: r.markdown,
      refIds: JSON.parse(r.ref_ids_json) as string[],
      concepts: JSON.parse(r.concepts_json) as string[],
      authorHandle: r.author_handle,
      ts: r.ts,
    }));
  }

  listRoleTemplates(): RoleTemplateRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM role_templates ORDER BY id ASC")
      .all() as Array<{
      id: string;
      label: string;
      subscriptions_json: string;
      allowed_tools_json?: string;
      prompt_template: string;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      subscriptions: JSON.parse(r.subscriptions_json) as ChannelKey[],
      allowedTools: JSON.parse(r.allowed_tools_json ?? "[]") as string[],
      promptTemplate: r.prompt_template,
      updatedAt: r.updated_at,
    }));
  }

  upsertRoleTemplate(tpl: Omit<RoleTemplateRecord, "updatedAt">): RoleTemplateRecord {
    const now = Math.floor(Date.now() / 1000);
    const allowedTools = tpl.allowedTools ?? [];
    this.db
      .prepare(
        `INSERT INTO role_templates (id, label, subscriptions_json, allowed_tools_json, prompt_template, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label,
           subscriptions_json = excluded.subscriptions_json,
           allowed_tools_json = excluded.allowed_tools_json,
           prompt_template = excluded.prompt_template,
           updated_at = excluded.updated_at`
      )
      .run(
        tpl.id,
        tpl.label,
        JSON.stringify(tpl.subscriptions),
        JSON.stringify(allowedTools),
        tpl.promptTemplate,
        now
      );
    return { ...tpl, allowedTools, updatedAt: now };
  }

  deleteRoleTemplate(id: string): boolean {
    const info = this.db.prepare("DELETE FROM role_templates WHERE id = ?").run(id);
    return info.changes > 0;
  }

  getRoleTemplate(id: string): RoleTemplateRecord | null {
    const r = this.db
      .prepare("SELECT * FROM role_templates WHERE id = ?")
      .get(id) as
      | {
          id: string;
          label: string;
          subscriptions_json: string;
          allowed_tools_json?: string;
          prompt_template: string;
          updated_at: number;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      label: r.label,
      subscriptions: JSON.parse(r.subscriptions_json) as ChannelKey[],
      allowedTools: JSON.parse(r.allowed_tools_json ?? "[]") as string[],
      promptTemplate: r.prompt_template,
      updatedAt: r.updated_at,
    };
  }

  getExpiredLocks(nowSec: number = Math.floor(Date.now() / 1000)): LockRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM locks WHERE expires_at <= ?")
      .all(nowSec) as Array<{
      room_id: string;
      path_glob: string;
      task_id: string;
      owner_bot_handle: string;
      acquired_at: number;
      expires_at: number;
    }>;
    return rows.map((r) => ({
      roomId: r.room_id,
      pathGlob: r.path_glob,
      taskId: r.task_id,
      ownerBotHandle: r.owner_bot_handle,
      acquiredAt: r.acquired_at,
      expiresAt: r.expires_at,
    }));
  }

  getRoleBids(roomId: string): BidEntry[] {
    const rows = this.db
      .prepare(
        "SELECT msg_id, author_bot_id, author_handle, ts, payload_json FROM messages WHERE room_id = ? AND op = 'ROLE_BID' ORDER BY seq ASC"
      )
      .all(roomId) as Array<{
      msg_id: string;
      author_bot_id: string;
      author_handle: string;
      ts: number;
      payload_json: string;
    }>;
    const bids: BidEntry[] = [];
    for (const r of rows) {
      try {
        bids.push({
          msgId: r.msg_id,
          botId: r.author_bot_id,
          botHandle: r.author_handle,
          ts: r.ts,
          payload: JSON.parse(r.payload_json) as RoleBidPayload,
        });
      } catch {
        // skip malformed
      }
    }
    return bids;
  }

  getRoomDashboard(
    roomId: string,
    liveBots: Array<{
      id: string;
      username: string;
      displayName: string;
      avatarUrl: string;
      online: boolean;
      presence: "online" | "idle" | "dnd" | "offline";
    }> = []
  ) {
    const room = this.getRoom(roomId);
    if (!room) return null;

    const now = Math.floor(Date.now() / 1000);
    const rows = this.db
      .prepare(
        "SELECT msg_id, channel_key, author_bot_id, author_handle, op, ts, payload_json FROM messages WHERE room_id = ? ORDER BY seq ASC"
      )
      .all(roomId) as Array<{
      msg_id: string;
      channel_key: ChannelKey;
      author_bot_id: string;
      author_handle: string;
      op: string;
      ts: number;
      payload_json: string;
    }>;

    let manifest: { msgId: string; ts: number; data: Record<string, unknown> } | null = null;
    const contracts = new Map<string, { msgId: string; ts: number; data: Record<string, unknown> }>();
    const tasks = new Map<
      string,
      {
        id: string;
        title: string;
        own: string;
        br: string;
        st: string;
        pct: number;
        etaM: number;
        locks: string[];
        sha?: string;
        qaSha?: string;
        blk?: string;
        ac: string[];
        updatedAt: number;
      }
    >();
    const bugs: Array<{ msgId: string; ts: number; data: Record<string, unknown> }> = [];
    const bugEvents: BugEventInput[] = [];
    // Key EVERY agent strictly by immutable Discord Bot ID
    const agents = new Map<
      string,
      {
        botId: string;
        handle: string;
        displayName: string;
        avatarUrl: string | null;
        role: string;
        online: boolean;
        presence: "online" | "idle" | "dnd" | "offline";
        lastSeen: number;
        msgCount: number;
      }
    >();
    const gates: Array<{ msgId: string; target: string; status: string; ts: number; by?: string }> = [];
    const depRequests = new Map<string, { id: string; task: string; target: string; why: string; status: string; pkgs: string[] }>();

    // Seed live Discord guild bots first (single source of truth for names, avatars & presence)
    for (const bot of liveBots) {
      agents.set(bot.id, {
        botId: bot.id,
        handle: bot.username,
        displayName: bot.displayName,
        avatarUrl: bot.avatarUrl,
        role:
          bot.id === room.selfBotId
            ? room.selfRole
            : bot.id === room.leadBotId
            ? "LEAD"
            : "WORKER",
        online: bot.online,
        presence: bot.presence,
        lastSeen: bot.online ? now : room.updatedAt,
        msgCount: 0,
      });
    }

    // Ensure self agent is present even offline / in mock mode
    const selfId = room.selfBotId ?? "local";
    if (!agents.has(selfId)) {
      agents.set(selfId, {
        botId: selfId,
        handle: room.selfBotHandle,
        displayName: room.selfBotHandle,
        avatarUrl: null,
        role: room.selfRole,
        online: false,
        presence: "offline",
        lastSeen: room.updatedAt,
        msgCount: 0,
      });
    }

    for (const r of rows) {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(r.payload_json) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (!r.author_handle.startsWith("human:") && r.author_bot_id !== "local-human") {
        const a = agents.get(r.author_bot_id) ?? {
          botId: r.author_bot_id,
          handle: r.author_handle,
          displayName: r.author_handle,
          avatarUrl: null,
          role: r.author_bot_id === room.leadBotId ? "LEAD" : "WORKER",
          online: now - r.ts < 600,
          presence: now - r.ts < 600 ? "online" : "offline",
          lastSeen: r.ts,
          msgCount: 0,
        };
        a.lastSeen = Math.max(a.lastSeen, r.ts);
        a.msgCount += 1;
        if (r.author_bot_id === selfId) a.role = room.selfRole;
        agents.set(r.author_bot_id, a);
      }

      switch (r.op) {
        case "MANIFEST_UPDATE":
          manifest = { msgId: r.msg_id, ts: r.ts, data };
          break;
        case "CONTRACT_UPDATE":
          contracts.set(String(data.id ?? r.msg_id), { msgId: r.msg_id, ts: r.ts, data });
          break;
        case "TASK_ASSIGN": {
          const id = String(data.id);
          tasks.set(id, {
            id,
            title: String(data.title ?? id),
            own: String(data.own ?? "unassigned"),
            br: String(data.br ?? ""),
            st: "ASSIGNED",
            pct: 0,
            etaM: Number(data.eta_m ?? 0),
            locks: Array.isArray(data.locks) ? (data.locks as string[]) : [],
            ac: Array.isArray(data.ac) ? (data.ac as string[]) : [],
            updatedAt: r.ts,
          });
          break;
        }
        case "PROGRESS_UPDATE": {
          const t = tasks.get(String(data.id));
          if (t) {
            t.st = String(data.st ?? t.st);
            if (typeof data.pct === "number") t.pct = data.pct;
            if (typeof data.eta_m === "number") t.etaM = data.eta_m;
            if (typeof data.sha === "string") t.sha = data.sha;
            if (typeof data.blk === "string") t.blk = data.blk;
            t.updatedAt = r.ts;
          }
          break;
        }
        case "READY_FOR_QA": {
          const t = tasks.get(String(data.id));
          if (t) {
            t.st = "READY_FOR_QA";
            t.pct = 100;
            if (typeof data.sha === "string") {
              t.sha = data.sha;
              t.qaSha = data.sha;
            }
            t.updatedAt = r.ts;
          }
          break;
        }
        case "BUG_REPORT":
          bugs.unshift({ msgId: r.msg_id, ts: r.ts, data });
          bugEvents.push({
            id: String(data.id ?? r.msg_id),
            taskId: String(data.t ?? ""),
            sha: String(data.sha ?? ""),
            verdict: (data.verdict as BugEventInput["verdict"]) ?? "FAIL",
            sev: String(data.sev ?? "P2"),
            ts: r.ts,
            itemCount: Array.isArray(data.items) ? data.items.length : 0,
          });
          break;
        case "GATE_EVENT":
          gates.unshift({
            msgId: r.msg_id,
            target: String(data.target ?? "MANIFEST"),
            status: String(data.st ?? "PENDING"),
            ts: r.ts,
            by: typeof data.by_user === "string" ? data.by_user : undefined,
          });
          break;
        case "DEP_REQUEST":
          depRequests.set(String(data.id), {
            id: String(data.id),
            task: String(data.t ?? ""),
            target: String(data.target ?? ""),
            why: String(data.why ?? ""),
            pkgs: Array.isArray(data.pkgs) ? (data.pkgs as string[]) : [],
            status: "PENDING",
          });
          break;
        case "DEP_DECISION": {
          const dr = depRequests.get(String(data.id));
          if (dr) dr.status = String(data.dec ?? "APPROVED");
          break;
        }
      }
    }

    const activeTasks = [...tasks.values()].map((t) => {
      const qa = evaluateTaskMergeReadiness(
        { taskId: t.id, status: t.st, latestQaSha: t.qaSha ?? t.sha },
        bugEvents
      );
      return {
        ...t,
        qaVerdict: qa.qaVerdict,
        qaReportSha: qa.qaSha,
        openBugs: qa.openBugs,
        mergeReady: qa.mergeReady,
      };
    });
    const mergeSummary = {
      ready: activeTasks.filter((t) => t.mergeReady).length,
      blocked: activeTasks.filter((t) => t.qaVerdict === "FAIL" && t.st !== "MERGED").length,
      awaitingQa: activeTasks.filter((t) => t.qaVerdict === "AWAITING_QA").length,
      merged: activeTasks.filter((t) => t.st === "MERGED").length,
    };
    const negotiation = resolveRoleNegotiation(roomId, this.getRoleBids(roomId));
    // Reconcile negotiated roles onto every agent card by immutable botId
    for (const [botId, assignedRole] of Object.entries(negotiation.assignmentsByBotId)) {
      const a = agents.get(botId);
      if (!a) continue;
      if (botId === selfId) {
        a.role = room.selfRole;
      } else if (botId === room.leadBotId) {
        a.role = "LEAD";
      } else {
        a.role = assignedRole;
      }
    }
    const manifestCmds = (manifest?.data?.cmds as { test?: string } | undefined) ?? undefined;
    const workflowPrompts = buildWorkflowPrompts({
      roomId,
      repoUrl: room.repoUrl ?? (typeof manifest?.data?.repo === "string" ? manifest.data.repo : null),
      testCmd: manifestCmds?.test,
    });
    const totalEtaM = activeTasks
      .filter((t) => t.st !== "MERGED")
      .reduce((sum, t) => sum + (t.etaM || 0), 0);
    const locks = this.getLocks(roomId).map((l) => ({
      ...l,
      expired: l.expiresAt <= now,
      remainingS: Math.max(0, l.expiresAt - now),
    }));

    return {
      room,
      agents: [...agents.values()],
      manifest,
      contracts: [...contracts.values()],
      tasks: activeTasks,
      mergeSummary,
      negotiation,
      workflowPrompts,
      totalEtaM,
      locks,
      bugs: bugs.slice(0, 50),
      gates: gates.slice(0, 20),
      depRequests: [...depRequests.values()],
      teacherNotes: this.listTeacherNotes(roomId, 30),
      cursors: this.getCursors(roomId),
    };
  }
}
