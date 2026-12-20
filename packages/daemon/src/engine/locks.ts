import type { DaemonDatabase, LockRecord } from "../db/client.js";

/**
 * Normalizes a POSIX repo-relative path or glob pattern for overlap checking.
 */
export function normalizeLockPattern(pattern: string): string {
  return pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/");
}

function prefixBeforeWildcard(pattern: string): string {
  const idx = pattern.search(/[*?[\]]/);
  return idx === -1 ? pattern : pattern.slice(0, idx);
}

/**
 * Conservative overlap check between two POSIX path globs.
 * Prefers false positives over missed conflicts so two agents never edit the same file.
 */
export function globsOverlap(rawA: string, rawB: string): boolean {
  const a = normalizeLockPattern(rawA);
  const b = normalizeLockPattern(rawB);
  if (a === b) return true;

  const aWild = /[*?[\]]/.test(a);
  const bWild = /[*?[\]]/.test(b);
  const pA = prefixBeforeWildcard(a);
  const pB = prefixBeforeWildcard(b);

  if (!aWild && !bWild) {
    return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
  }
  if (aWild && !bWild) {
    if (pA === "") return true;
    return b.startsWith(pA) || (pA.endsWith("/") && (b + "/").startsWith(pA));
  }
  if (!aWild && bWild) {
    if (pB === "") return true;
    return a.startsWith(pB) || (pB.endsWith("/") && (a + "/").startsWith(pB));
  }
  // Both contain wildcards: compare static prefixes
  if (pA === "" || pB === "") return true;
  return pA.startsWith(pB) || pB.startsWith(pA);
}

export interface LockConflictResult {
  ok: boolean;
  conflicts: string[];
}

export function checkLockConflicts(
  db: DaemonDatabase,
  roomId: string,
  taskId: string,
  requestedGlobs: string[],
  nowSec: number = Math.floor(Date.now() / 1000)
): LockConflictResult {
  const activeLocks = db
    .getLocks(roomId)
    .filter((l) => l.expiresAt > nowSec && l.taskId !== taskId);

  const conflicts: string[] = [];
  for (const req of requestedGlobs) {
    for (const existing of activeLocks) {
      if (globsOverlap(req, existing.pathGlob)) {
        conflicts.push(`${req} <-> ${existing.pathGlob} (${existing.taskId}:${existing.ownerBotHandle})`);
      }
    }
  }
  return { ok: conflicts.length === 0, conflicts };
}

export function acquireLocks(
  db: DaemonDatabase,
  roomId: string,
  taskId: string,
  ownerBotHandle: string,
  globs: string[],
  ttlSeconds: number
): LockRecord[] {
  const now = Math.floor(Date.now() / 1000);
  const acquired: LockRecord[] = [];
  for (const raw of globs) {
    const lock: LockRecord = {
      roomId,
      pathGlob: normalizeLockPattern(raw),
      taskId,
      ownerBotHandle,
      acquiredAt: now,
      expiresAt: now + ttlSeconds,
    };
    db.upsertLock(lock);
    acquired.push(lock);
  }
  return acquired;
}
