#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import {
  AGENTROOM_DIR,
  BOT_TOKEN_KEY,
  buildOAuth2InviteUrl,
  DAEMON_LOG_PATH,
  getSecretStore,
  readRuntimeInfo,
  removeRuntimeInfoIfOwned,
  runPreflightCheck,
  startDaemon,
  type InvitePreset,
} from "@agentroom/daemon";
import type { RoleId } from "@agentroom/schemas";

function argVal(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

function listVal(args: string[], flag: string): string[] {
  const v = argVal(args, flag);
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

async function daemonFetch(pathname: string, init?: RequestInit) {
  const info = readRuntimeInfo();
  if (!info) {
    throw new Error("Daemon is not running. Start it with: agentroom start");
  }
  const res = await fetch(`http://${info.host}:${info.port}${pathname}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${info.token}`,
      ...(init?.headers ?? {}),
    },
  });
  const body = await res.json();
  return { status: res.status, body };
}

function printHelp() {
  console.log(`
agentroom — Zero-cost multi-agent coding coordination (Discord + MCP)

Commands:
  token set <BOT_TOKEN>                 Store Discord bot token in OS keychain (or encrypted local file)
  token clear                           Remove stored Discord bot token
  oauth --client-id <ID> [--preset lead|worker|no_manage_roles] [--guild <ID>]
                                        Print 1-click Discord OAuth2 invite URL with exact permission bitfield
  preflight [--guild <ID>]              Verify bot token, MESSAGE_CONTENT intent, and guild reachability
  start [--mock] [--port <N>]           Start persistent local daemon in the background (or foreground with --fg)
  stop                                  Stop running daemon
  status                                Show daemon status and registered rooms
  gui [--no-open]                       Print authenticated localhost Management GUI URL
  mcp                                   Run the thin stdio MCP server (discord-agent-mcp)
  doctor                                Run cross-platform environment diagnostics
  init --guild <ID> --name <NAME> --handle <BOT> [--role LEAD|WORKER|TESTER|TEACHER]
       [--repo-path <PATH>] [--repo-url <URL>] [--sync-repo <URL>] [--sync-branch <BRANCH>]
       [--allow-bots id1,id2] [--allow-users id1,id2]
                                        Provision 6 Discord channels and register room locally
  pause --guild <ID>                    Trigger PAUSE_ALL gate for a room
  resume --guild <ID>                   Resume a paused room
  config [--client claude|cursor|zed] [--npx]
                                        Print ready-to-paste MCP client config JSON
`.trim());
}

async function main() {
  const [, , cmd, ...args] = process.argv;

  switch (cmd) {
    case "token": {
      const sub = args[0];
      const store = await getSecretStore();
      if (sub === "set" && args[1]) {
        await store.set(BOT_TOKEN_KEY, args[1]);
        console.log(`Stored Discord bot token using backend: ${store.backend}`);
      } else if (sub === "clear") {
        await store.delete(BOT_TOKEN_KEY);
        console.log(`Cleared Discord bot token from backend: ${store.backend}`);
      } else {
        throw new Error("Usage: agentroom token set <BOT_TOKEN> | clear");
      }
      return;
    }

    case "oauth": {
      const clientId = argVal(args, "--client-id");
      if (!clientId) throw new Error("Missing --client-id <DISCORD_APP_ID>");
      const preset = (argVal(args, "--preset") ?? "lead") as InvitePreset;
      const guildId = argVal(args, "--guild");
      console.log(buildOAuth2InviteUrl(clientId, preset, guildId));
      return;
    }

    case "preflight": {
      const store = await getSecretStore();
      const token = process.env.DISCORD_BOT_TOKEN ?? (await store.get(BOT_TOKEN_KEY));
      if (!token) throw new Error("No bot token found. Run: agentroom token set <BOT_TOKEN>");
      const report = await runPreflightCheck(token, argVal(args, "--guild"));
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.ok ? 0 : 1;
      return;
    }

    case "start": {
      const mock = args.includes("--mock");
      const port = argVal(args, "--port") ? Number(argVal(args, "--port")) : undefined;
      if (args.includes("--fg")) {
        await startDaemon({ mock, port });
        return;
      }

      // Check if a healthy daemon is already running for this AGENTROOM_HOME
      const existing = readRuntimeInfo();
      if (existing) {
        const alive = await fetch(`http://${existing.host}:${existing.port}/health`).catch(() => null);
        if (alive?.ok) {
          console.log(`Daemon already running at http://${existing.host}:${existing.port} (pid ${existing.pid})`);
          return;
        }
        // Clean up stale Windows lockfile before launching a new daemon
        removeRuntimeInfoIfOwned(existing.pid);
      }

      const daemonEntry = path.resolve(import.meta.dirname, "../../daemon/dist/index.js");
      const childArgs = [daemonEntry];
      if (mock) childArgs.push("--mock");
      if (port) childArgs.push("--port", String(port));
      const logFd = fs.openSync(DAEMON_LOG_PATH, "a");
      const child = spawn(process.execPath, childArgs, {
        detached: true,
        stdio: ["ignore", logFd, logFd],
        env: process.env,
      });
      child.unref();
      fs.closeSync(logFd);

      // Poll up to 12s until the new daemon writes daemon.json and answers /health
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 250));
        const info = readRuntimeInfo();
        if (info && info.pid === child.pid) {
          const ok = await fetch(`http://${info.host}:${info.port}/health`).catch(() => null);
          if (ok?.ok) {
            console.log(`Daemon running at http://${info.host}:${info.port} (pid ${info.pid})`);
            return;
          }
        }
        if (child.exitCode !== null) {
          throw new Error(`Daemon exited early (code ${child.exitCode}). Check ${DAEMON_LOG_PATH}`);
        }
      }
      throw new Error(`Timed out waiting for daemon startup. Check ${DAEMON_LOG_PATH}`);
    }

    case "stop": {
      const info = readRuntimeInfo();
      if (!info) {
        console.log("Daemon is not running.");
        return;
      }
      try {
        process.kill(info.pid, "SIGTERM");
        console.log(`Sent SIGTERM to daemon pid ${info.pid}`);
      } catch (err) {
        console.log(`Could not stop pid ${info.pid}: ${err instanceof Error ? err.message : String(err)}`);
      }
      // On Windows, SIGTERM terminates immediately without running handlers, so remove lockfile explicitly
      await new Promise((r) => setTimeout(r, 300));
      const alive = await fetch(`http://${info.host}:${info.port}/health`).catch(() => null);
      if (!alive?.ok) {
        removeRuntimeInfoIfOwned(info.pid);
      }
      return;
    }

    case "status": {
      const info = readRuntimeInfo();
      if (!info) {
        console.log(JSON.stringify({ running: false }, null, 2));
        return;
      }
      const healthRes = await fetch(`http://${info.host}:${info.port}/health`).catch(() => null);
      if (!healthRes || !healthRes.ok) {
        console.log(JSON.stringify({ running: false, staleLockfile: true, pid: info.pid }, null, 2));
        return;
      }
      const health = await healthRes.json();
      const rooms = await daemonFetch("/api/rooms");
      console.log(JSON.stringify({ running: true, pid: info.pid, port: info.port, health, rooms: rooms.body }, null, 2));
      return;
    }

    case "gui": {
      const info = readRuntimeInfo();
      if (!info) {
        throw new Error("Daemon is not running. Start it with: node packages/cli/dist/index.js start");
      }
      const health = await fetch(`http://${info.host}:${info.port}/health`).catch(() => null);
      if (!health?.ok) {
        removeRuntimeInfoIfOwned(info.pid);
        throw new Error(`Daemon lockfile was stale (pid ${info.pid} unreachable). Run: node packages/cli/dist/index.js start`);
      }
      const url = `http://${info.host}:${info.port}/?token=${info.token}`;
      console.log(`AgentRoom GUI: ${url}`);
      if (!args.includes("--no-open")) {
        const opener =
          process.platform === "win32"
            ? {
                cmd: "powershell.exe",
                args: ["-NoProfile", "-Command", `Start-Process '${url.replace(/'/g, "''")}'`],
              }
            : process.platform === "darwin"
            ? { cmd: "open", args: [url] }
            : { cmd: "xdg-open", args: [url] };
        try {
          const child = spawn(opener.cmd, opener.args, { detached: true, stdio: "ignore" });
          child.unref();
        } catch {
          // URL already printed above
        }
      }
      return;
    }

    case "init": {
      const roomId = argVal(args, "--guild");
      const name = argVal(args, "--name");
      const handle = argVal(args, "--handle") ?? "local-bot";
      if (!roomId || !name) throw new Error("Usage: agentroom init --guild <ID> --name <NAME> --handle <BOT>");
      const res = await daemonFetch("/api/rooms/init", {
        method: "POST",
        body: JSON.stringify({
          roomId,
          name,
          selfBotHandle: handle,
          selfRole: (argVal(args, "--role") ?? "WORKER") as RoleId,
          repoPath: argVal(args, "--repo-path"),
          repoUrl: argVal(args, "--repo-url"),
          syncRepoUrl: argVal(args, "--sync-repo"),
          syncBranch: argVal(args, "--sync-branch"),
          allowlistBots: listVal(args, "--allow-bots"),
          allowlistUsers: listVal(args, "--allow-users"),
          provisionChannels: !args.includes("--no-provision"),
        }),
      });
      console.log(JSON.stringify(res.body, null, 2));
      process.exitCode = res.status >= 400 ? 1 : 0;
      return;
    }

    case "pause":
    case "resume": {
      const guildId = argVal(args, "--guild");
      if (!guildId) throw new Error(`Usage: agentroom ${cmd} --guild <ID>`);
      const res = await daemonFetch(`/api/rooms/${guildId}/pause`, {
        method: "POST",
        body: JSON.stringify({ paused: cmd === "pause" }),
      });
      console.log(JSON.stringify(res.body, null, 2));
      process.exitCode = res.status >= 400 ? 1 : 0;
      return;
    }

    case "mcp": {
      const mcpEntry = path.resolve(import.meta.dirname, "../../mcp/dist/index.js");
      const child = spawn(process.execPath, [mcpEntry], { stdio: "inherit", env: process.env });
      await new Promise<void>((resolve, reject) => {
        child.once("exit", (code) => {
          process.exitCode = code ?? 0;
          resolve();
        });
        child.once("error", reject);
      });
      return;
    }

    case "doctor": {
      const nodeMajor = Number(process.versions.node.split(".")[0]);
      const store = await getSecretStore();
      const hasToken = Boolean(process.env.DISCORD_BOT_TOKEN ?? (await store.get(BOT_TOKEN_KEY)));
      const guiIndex = path.resolve(import.meta.dirname, "../../gui/dist/index.html");
      const mcpEntry = path.resolve(import.meta.dirname, "../../mcp/dist/index.js");
      let gitVersion: string | null = null;
      try {
        gitVersion = execFileSync("git", ["--version"], { encoding: "utf8", timeout: 3000 }).trim();
      } catch {
        gitVersion = null;
      }
      const runtime = readRuntimeInfo();
      const report = {
        ok: nodeMajor >= 20 && Boolean(gitVersion) && fs.existsSync(mcpEntry),
        platform: `${process.platform}-${process.arch}`,
        node: process.versions.node,
        nodeSupported: nodeMajor >= 20,
        git: gitVersion ?? "MISSING",
        homeDir: AGENTROOM_DIR,
        secretBackend: store.backend,
        botTokenConfigured: hasToken,
        mcpBridgeBuilt: fs.existsSync(mcpEntry),
        guiBundleBuilt: fs.existsSync(guiIndex),
        daemonLockfile: runtime ? { pid: runtime.pid, port: runtime.port } : null,
      };
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.ok ? 0 : 1;
      return;
    }

    case "config": {
      const client = argVal(args, "--client") ?? "claude";
      const useNpx = args.includes("--npx");
      const mcpEntry = path.resolve(import.meta.dirname, "../../mcp/dist/index.js");
      const command = useNpx ? "npx" : "node";
      const cmdArgs = useNpx ? ["-y", "@agentroom/mcp"] : [mcpEntry];
      const snippet =
        client === "zed"
          ? {
              context_servers: {
                "discord-agent-mcp": {
                  command: { path: command, args: cmdArgs },
                },
              },
            }
          : {
              mcpServers: {
                "discord-agent-mcp": {
                  command,
                  args: cmdArgs,
                },
              },
            };
      console.log(JSON.stringify(snippet, null, 2));
      return;
    }

    default:
      printHelp();
  }
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
