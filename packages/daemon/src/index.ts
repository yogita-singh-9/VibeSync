#!/usr/bin/env node
import {
  appendDaemonLog,
  getOrCreateLoopbackToken,
  readRuntimeInfo,
  removeRuntimeInfoIfOwned,
  writeRuntimeInfo,
} from "./config/runtime.js";
import { BOT_TOKEN_KEY, getSecretStore } from "./config/secrets.js";
import { DaemonDatabase } from "./db/client.js";
import {
  DiscordRoomTransport,
  LocalMockTransport,
  type RoomTransport,
} from "./discord/client.js";
import { buildDaemonServer, DAEMON_VERSION } from "./server/app.js";

export * from "./config/runtime.js";
export * from "./config/secrets.js";
export * from "./db/client.js";
export * from "./discord/client.js";
export * from "./discord/oauth.js";
export * from "./discord/preflight.js";
export * from "./engine/anti-loop.js";
export * from "./engine/locks.js";
export * from "./engine/negotiation.js";
export * from "./engine/prompts.js";
export * from "./engine/qa-gate.js";
export * from "./engine/sync.js";
export * from "./server/app.js";

export async function startDaemon(opts?: { port?: number; mock?: boolean }): Promise<void> {
  const existing = readRuntimeInfo();
  if (existing && existing.pid !== process.pid) {
    try {
      const res = await fetch(`http://${existing.host}:${existing.port}/health`);
      if (res.ok) {
        process.stderr.write(`[agentroom-daemon] Already running on ${existing.host}:${existing.port} (pid ${existing.pid})\n`);
        return;
      }
    } catch {
      // Stale lockfile; proceed
    }
  }

  const db = new DaemonDatabase();
  const secrets = await getSecretStore();
  const botToken = process.env.DISCORD_BOT_TOKEN ?? (await secrets.get(BOT_TOKEN_KEY));

  let transport: RoomTransport;
  if (opts?.mock || !botToken) {
    transport = new LocalMockTransport(db);
    if (!botToken) {
      const msg = "[agentroom-daemon] No bot token found; running in local mock mode.";
      process.stderr.write(`${msg}\n`);
      appendDaemonLog(msg);
    }
  } else {
    const discord = new DiscordRoomTransport(db);
    await discord.login(botToken);
    transport = discord;
  }

  const authToken = getOrCreateLoopbackToken();
  const host = "127.0.0.1";
  const desiredPort = opts?.port ?? Number(process.env.AGENTROOM_PORT ?? 47821);

  const app = buildDaemonServer({
    db,
    transport,
    authToken,
    secretBackend: secrets.backend,
    getBotToken: async () => process.env.DISCORD_BOT_TOKEN ?? (await secrets.get(BOT_TOKEN_KEY)),
    setBotToken: async (token) => {
      if (token) {
        await secrets.set(BOT_TOKEN_KEY, token);
      } else {
        await secrets.delete(BOT_TOKEN_KEY);
      }
    },
  });

  const address = await app.listen({ host, port: desiredPort });
  const addrInfo = app.server.address();
  const actualPort = typeof addrInfo === "object" && addrInfo ? addrInfo.port : desiredPort;

  writeRuntimeInfo({
    pid: process.pid,
    host,
    port: actualPort,
    token: authToken,
    version: DAEMON_VERSION,
    startedAt: Date.now(),
  });

  const listenMsg = `[agentroom-daemon] Listening at ${address} (pid ${process.pid}, mock: ${Boolean(transport.isMock)}, secret backend: ${secrets.backend})`;
  process.stderr.write(`${listenMsg}\n`);
  appendDaemonLog(listenMsg);

  const shutdown = async () => {
    removeRuntimeInfoIfOwned(process.pid);
    await app.close();
    await transport.close();
    db.close();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

// Run when executed directly
const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith("daemon/dist/index.js") ||
    process.argv[1].endsWith("daemon\\dist\\index.js") ||
    process.argv[1].endsWith("agentroom-daemon"));

if (isMain) {
  const mock = process.argv.includes("--mock");
  const portIdx = process.argv.indexOf("--port");
  const port = portIdx !== -1 ? Number(process.argv[portIdx + 1]) : undefined;
  void startDaemon({ mock, port }).catch((err) => {
    const msg = `[agentroom-daemon] Fatal: ${err instanceof Error ? err.message : String(err)}`;
    process.stderr.write(`${msg}\n`);
    appendDaemonLog(msg);
    process.exit(1);
  });
}
