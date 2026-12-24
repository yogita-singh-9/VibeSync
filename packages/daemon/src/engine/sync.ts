import {
  getSubscriptionsForRole,
  type ArtifactPushPayload,
  type BugReportPayload,
  type ChannelKey,
  type ContractUpdatePayload,
  type ManifestPayload,
  type ProgressUpdatePayload,
  type TaskAssignPayload,
} from "@agentroom/schemas";
import type { DaemonDatabase, RoomRecord } from "../db/client.js";

/**
 * Builds the single-call bootstrap snapshot for session start or late joiners.
 */
export function buildBootstrapSnapshot(
  db: DaemonDatabase,
  room: RoomRecord,
  includeOpenBugs: boolean
) {
  const customTpl = room.selfRole.startsWith("CUSTOM:") ? db.getRoleTemplate(room.selfRole) : null;
  const subs = customTpl?.subscriptions?.length ? customTpl.subscriptions : getSubscriptionsForRole(room.selfRole);

  // Latest manifest
  const manifestRows = db.getMessagesByOp(room.roomId, "MANIFEST_UPDATE");
  const latestManifestRow = manifestRows.at(-1);
  let manifest: { v: number; sha?: string; data: unknown } | null = null;
  if (latestManifestRow) {
    const parsed = JSON.parse(latestManifestRow.payloadJson) as ManifestPayload;
    manifest = { v: parsed.ver, data: parsed };
  }

  // Latest contract per contract id
  const contractMap = new Map<string, { id: string; v: number; locked: boolean; sum: string }>();
  for (const row of db.getMessagesByOp(room.roomId, "CONTRACT_UPDATE")) {
    const c = JSON.parse(row.payloadJson) as ContractUpdatePayload;
    const prev = contractMap.get(c.id);
    if (!prev || c.ver >= prev.v) {
      contractMap.set(c.id, {
        id: c.id,
        v: c.ver,
        locked: c.status === "LOCKED",
        sum: c.sum,
      });
    }
  }

  // Task board snapshot
  const taskMap = new Map<
    string,
    { id: string; st: string; own: string; br?: string; locks: string[]; eta_m?: number }
  >();
  for (const row of db.getMessagesByOp(room.roomId, "TASK_ASSIGN")) {
    const t = JSON.parse(row.payloadJson) as TaskAssignPayload;
    taskMap.set(t.id, {
      id: t.id,
      st: "ASSIGNED",
      own: t.own,
      br: t.br,
      locks: t.locks,
      eta_m: t.eta_m,
    });
  }
  for (const row of db.getMessagesByOp(room.roomId, "PROGRESS_UPDATE")) {
    const p = JSON.parse(row.payloadJson) as ProgressUpdatePayload;
    const existing = taskMap.get(p.id);
    if (existing) {
      existing.st = p.st;
      if (p.eta_m !== undefined) existing.eta_m = p.eta_m;
    }
  }
  for (const row of db.getMessagesByOp(room.roomId, "READY_FOR_QA")) {
    const q = JSON.parse(row.payloadJson) as { id: string };
    const existing = taskMap.get(q.id);
    if (existing) existing.st = "READY_FOR_QA";
  }

  // Optional open bugs summary
  let bugs: Array<{ id: string; t: string; sev: string; sum: string }> | undefined;
  if (includeOpenBugs) {
    const bugMap = new Map<string, { id: string; t: string; sev: string; sum: string; verdict: string }>();
    for (const row of db.getMessagesByOp(room.roomId, "BUG_REPORT")) {
      const b = JSON.parse(row.payloadJson) as BugReportPayload;
      bugMap.set(b.id, {
        id: b.id,
        t: b.t,
        sev: b.sev,
        sum: b.items[0]?.got ?? b.verdict,
        verdict: b.verdict,
      });
    }
    bugs = [...bugMap.values()]
      .filter((b) => b.verdict !== "PASS")
      .map(({ id, t, sev, sum }) => ({ id, t, sev, sum }));
  }

  // Latest shared artifact pointers (Room Sync Repo / orphan branch)
  const artifactMap = new Map<
    string,
    { id: string; topic: string; repo: string; branch: string; path: string; sha: string; sum?: string }
  >();
  for (const row of db.getMessagesByOp(room.roomId, "ARTIFACT_PUSH")) {
    const a = JSON.parse(row.payloadJson) as ArtifactPushPayload;
    artifactMap.set(a.id, {
      id: a.id,
      topic: a.topic,
      repo: a.repo,
      branch: a.branch,
      path: a.path,
      sha: a.sha,
      ...(a.sum ? { sum: a.sum } : {}),
    });
  }

  return {
    ok: true as const,
    phase: room.phase,
    paused: room.paused,
    self: {
      bot: room.selfBotHandle,
      role: room.selfRole,
      subs,
    },
    manifest,
    contracts: [...contractMap.values()],
    tasks: [...taskMap.values()],
    ...(bugs !== undefined ? { bugs } : {}),
    ...(artifactMap.size > 0 ? { artifacts: [...artifactMap.values()] } : {}),
    cursor: db.getCursors(room.roomId),
  };
}

/**
 * Returns unread, role-filtered, anti-loop-safe deltas wrapped with `trusted: false`.
 */
export function fetchUnreadDeltas(params: {
  db: DaemonDatabase;
  room: RoomRecord;
  channels?: ChannelKey[];
  limit: number;
  peek: boolean;
}) {
  const { db, room, limit, peek } = params;
  const customTpl = room.selfRole.startsWith("CUSTOM:") ? db.getRoleTemplate(room.selfRole) : null;
  const roleSubs = customTpl?.subscriptions?.length ? customTpl.subscriptions : getSubscriptionsForRole(room.selfRole);
  const targetChannels = params.channels?.length ? params.channels : roleSubs;

  const res = db.getUnreadMessages(room.roomId, targetChannels, limit);

  if (!peek && res.events.length > 0) {
    const latestByChannel = new Map<ChannelKey, string>();
    for (const ev of res.events) {
      latestByChannel.set(ev.channelKey, ev.msgId);
    }
    for (const [ch, msgId] of latestByChannel.entries()) {
      db.advanceCursor(room.roomId, ch, msgId);
    }
  }

  return {
    ok: true as const,
    paused: room.paused,
    more: res.hasMore,
    drops: res.droppedCount,
    events: res.events.map((ev) => ({
      mid: ev.msgId,
      ch: ev.channelKey,
      op: ev.op,
      from: ev.authorHandle,
      ts: ev.ts,
      trusted: false as const,
      data: JSON.parse(ev.payloadJson) as unknown,
    })),
  };
}
