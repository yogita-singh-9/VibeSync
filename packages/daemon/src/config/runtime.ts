import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const AGENTROOM_DIR = process.env.AGENTROOM_HOME
  ? path.resolve(process.env.AGENTROOM_HOME)
  : path.join(os.homedir(), ".agentroom");

export const DAEMON_LOCKFILE = path.join(AGENTROOM_DIR, "daemon.json");
export const DAEMON_DB_PATH = path.join(AGENTROOM_DIR, "agentroom.db");
export const SECRETS_FALLBACK_PATH = path.join(AGENTROOM_DIR, "secrets.enc");
export const KEY_FALLBACK_PATH = path.join(AGENTROOM_DIR, ".key");

export interface DaemonRuntimeInfo {
  pid: number;
  host: string;
  port: number;
  token: string;
  version: string;
  startedAt: number;
}

export function ensureAgentroomDir(): void {
  fs.mkdirSync(AGENTROOM_DIR, { recursive: true, mode: 0o700 });
}

export function writeRuntimeInfo(info: DaemonRuntimeInfo): void {
  ensureAgentroomDir();
  const tmp = `${DAEMON_LOCKFILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DAEMON_LOCKFILE);
}

export function readRuntimeInfo(): DaemonRuntimeInfo | null {
  try {
    const raw = fs.readFileSync(DAEMON_LOCKFILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<DaemonRuntimeInfo>;
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.port === "number" &&
      typeof parsed.host === "string" &&
      typeof parsed.token === "string" &&
      typeof parsed.version === "string" &&
      typeof parsed.startedAt === "number"
    ) {
      return parsed as DaemonRuntimeInfo;
    }
    return null;
  } catch {
    return null;
  }
}

export function removeRuntimeInfoIfOwned(pid: number): void {
  const existing = readRuntimeInfo();
  if (existing && existing.pid === pid) {
    try {
      fs.unlinkSync(DAEMON_LOCKFILE);
    } catch {
      // ignore
    }
  }
}

export function generateLoopbackToken(): string {
  return crypto.randomBytes(32).toString("hex");
}
