import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const AGENTROOM_DIR = process.env.AGENTROOM_HOME
  ? path.resolve(process.env.AGENTROOM_HOME)
  : path.join(os.homedir(), ".agentroom");

export const DAEMON_LOCKFILE = path.join(AGENTROOM_DIR, "daemon.json");
export const DAEMON_DB_PATH = path.join(AGENTROOM_DIR, "agentroom.db");
export const DAEMON_LOG_PATH = path.join(AGENTROOM_DIR, "daemon.log");
export const DAEMON_TOKEN_PATH = path.join(AGENTROOM_DIR, ".gui_token");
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

/**
 * Persists a stable 256-bit loopback token per AGENTROOM_HOME so open Chrome tabs
 * and bookmarks keep working across daemon restarts while still blocking CSRF/other origins.
 */
export function getOrCreateLoopbackToken(): string {
  ensureAgentroomDir();
  try {
    if (fs.existsSync(DAEMON_TOKEN_PATH)) {
      const existing = fs.readFileSync(DAEMON_TOKEN_PATH, "utf8").trim();
      if (/^[0-9a-f]{64}$/.test(existing)) {
        return existing;
      }
    }
  } catch {
    // Fall through and regenerate
  }
  const token = generateLoopbackToken();
  fs.writeFileSync(DAEMON_TOKEN_PATH, token, { mode: 0o600 });
  return token;
}

export function appendDaemonLog(line: string): void {
  try {
    ensureAgentroomDir();
    const stamp = new Date().toISOString();
    fs.appendFileSync(DAEMON_LOG_PATH, `[${stamp}] ${line}\n`, "utf8");
  } catch {
    // Never crash daemon on logging error
  }
}
