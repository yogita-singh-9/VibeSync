#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import {
  AGENTROOM_DIR,
  BOT_TOKEN_KEY,
  buildOAuth2InviteUrl,
  getSecretStore,
  readRuntimeInfo,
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
       [--repo-path <PATH>] [--repo-url <URL>] [--allow-bots id1,id2] [--allow-users id1,id2]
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
      const daemonEntry = path.resolve(import.meta.dirname, "../../daemon/dist/index.js");
      const childArgs = [daemonEntry];
      if (mock) childArgs.push("--mock");
      if (port) childArgs.push("--port", String(port));
      const child = spawn(process.execPath, childArgs, { detached: true, stdio: "ignore" });
      child.unref();
      await new Promise((r) => setTimeout(r, 600));
      const info = readRuntimeInfo();
      if (info) {
        console.log(`Daemon running at http://${info.host}:${info.port} (pid ${info.pid})`);
      } else {
        console.log("Spawned daemon. Run `agentroom status` to confirm.");
      }
      return;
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
        throw new Error("Daemon is not running. Start it with: agentroom start");
      }
      const url = `http://${info.host}:${info.port}/?token=${info.token}`;
      console.log(`AgentRoom GUI: ${url}`);
      if (!args.includes("--no-open")) {
        const opener =
          process.platform === "win32"
            ? { cmd: "cmd", args: ["/c", "start", "", url] }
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
