import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

export interface DaemonRuntimeInfo {
  pid: number;
  host: string;
  port: number;
  token: string;
  version: string;
  startedAt: number;
}

const AGENTROOM_DIR = process.env.AGENTROOM_HOME
  ? path.resolve(process.env.AGENTROOM_HOME)
  : path.join(os.homedir(), ".agentroom");
const LOCKFILE = path.join(AGENTROOM_DIR, "daemon.json");

export function readDaemonLockfile(): DaemonRuntimeInfo | null {
  try {
    return JSON.parse(fs.readFileSync(LOCKFILE, "utf8")) as DaemonRuntimeInfo;
  } catch {
    return null;
  }
}

const readLockfile = readDaemonLockfile;

async function pingHealth(info: DaemonRuntimeInfo): Promise<boolean> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`http://${info.host}:${info.port}/health`, {
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

function resolveDaemonEntry(): string {
  const require = createRequire(import.meta.url);
  try {
    return require.resolve("@agentroom/daemon");
  } catch {
    return path.resolve(import.meta.dirname, "../../daemon/dist/index.js");
  }
}

/**
 * Ensures the persistent background daemon is running; auto-spawns it detached if needed.
 */
export async function ensureDaemonRunning(timeoutMs = 5000): Promise<DaemonRuntimeInfo> {
  const existing = readLockfile();
  if (existing && (await pingHealth(existing))) {
    return existing;
  }

  const entry = resolveDaemonEntry();
  const child = spawn(process.execPath, [entry], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const info = readLockfile();
    if (info && (await pingHealth(info))) {
      return info;
    }
  }
  throw new Error("Timed out waiting for agentroom-daemon to start");
}

export async function callDaemonTool(
  toolName: string,
  payload: unknown
): Promise<{ status: number; body: unknown }> {
  let info: DaemonRuntimeInfo;
  try {
    info = await ensureDaemonRunning();
  } catch (err) {
    return {
      status: 503,
      body: {
        ok: false,
        code: "DAEMON_OFFLINE",
        msg: err instanceof Error ? err.message : "Daemon unavailable",
      },
    };
  }

  const res = await fetch(`http://${info.host}:${info.port}/api/mcp/${toolName}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${info.token}`,
    },
    body: JSON.stringify(payload),
  });

  const body = (await res.json()) as unknown;
  return { status: res.status, body };
}
