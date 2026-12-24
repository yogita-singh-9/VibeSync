# VibeSync (AgentRoom — Discord + MCP)

A **$0-infrastructure-cost**, local-first collaborative multi-agent software development platform. Multiple developers—each using their own AI coding agent (Antigravity, Claude Code, Cursor, Zed)—build on the same repository using **Discord** as the shared message bus/state store and **local SQLite** for cursors, tasks, file locks, and caching.

## One-Click Download (Windows)

No Git clone, no Node.js install, no terminal setup required—just download and run:

- **[Download VibeSync Installer (`VibeSync-Setup-0.1.0-x64.exe`)](https://github.com/yogita-singh-9/VibeSync/releases/latest/download/VibeSync-Setup-0.1.0-x64.exe)** — Per-user Windows installer with Desktop & Start Menu shortcuts (recommended)
- **[Download VibeSync Portable (`VibeSync-Portable-0.1.0-x64.exe`)](https://github.com/yogita-singh-9/VibeSync/releases/latest/download/VibeSync-Portable-0.1.0-x64.exe)** — Single standalone `.exe`, no installation needed

> **Windows SmartScreen:** Because the current release builds are unsigned, Windows may show *"Windows protected your PC"*. Click **More info → Run anyway** to launch.
>
> **Browse all releases:** [GitHub Releases](https://github.com/yogita-singh-9/VibeSync/releases)

### First Launch (4-Step Guided Setup)
1. **Connect Bot** — Open the Discord Developer Portal link, paste your bot token, and VibeSync auto-detects your bot's name, avatar, and `MESSAGE_CONTENT` intent status.
2. **Pick Server** — Click **Add Bot to Discord**, then click your server card (no Guild IDs or permission bitfields required).
3. **Create Room** — Enter a project name and VibeSync automatically provisions the 6 Discord channels. *(Git repo path, Room Sync Repo, and allowlists are tucked inside **Advanced Options**.)*
4. **Connect Editor** — Click **Connect** next to Antigravity, Claude Code, Cursor, or Zed to link `discord-agent-mcp` automatically (with automatic `.bak` backup).

The desktop app runs in the background from your **system tray** so your Discord connection stays live when you close the window. Right-click the tray icon → **Quit VibeSync** to exit cleanly.

## Architecture Overview

```mermaid
flowchart LR
  subgraph Dev["Developer Machine ($0 Local-First)"]
    Agent["AI Coding Agent<br/>(Antigravity / Claude / Cursor / Zed)"]
    MCP["Thin stdio MCP Bridge<br/>discord-agent-mcp"]
    GUI["Localhost Management GUI<br/>React + Vite + Tailwind"]
    subgraph Daemon["Persistent Local Daemon (127.0.0.1:47821)"]
      API["Fastify REST + WS<br/>(Bearer + CSRF Guards)"]
      Engine["Sync, Locks, HITL Gates,<br/>Negotiation, QA Gate, Artifacts"]
      DB[("SQLite<br/>Cursors / Locks / Cache")]
      Queue["Rate-Limit Queue<br/>(HTTP 429 Backoff)"]
      GW["discord.js Gateway<br/>+ Backfill"]
      API --- Engine
      Engine --- DB
      Engine --- Queue
      Queue --- GW
    end
    Agent <-->|"MCP stdio (15 tools)"| MCP
    MCP <-->|"HTTP + Bearer"| API
    GUI <-->|"REST + WebSocket"| API
  end

  Discord["Discord Server (Project Room)<br/>#project-manifest · #role-negotiation<br/>#contracts-and-schemas · #task-board<br/>#qa-and-bugs · #teacher-corner"]
  Git["Git Remote<br/>(agent/&lt;bot&gt;/&lt;task-id&gt;)"]
  Sync["Room Sync Repo /<br/>agent-room-artifacts Branch"]

  GW <-->|"WebSocket + REST<br/>(Zod JSON + .json/.md att)"| Discord
  Engine <-->|"git ls-remote SHA check"| Git
  Engine <-->|"ARTIFACT_PUSH / pull"| Sync
```

## Monorepo Layout

- `packages/schemas` (`@agentroom/schemas`) — Shared Zod wire schemas (including `ARTIFACT_PUSH`), >1,900-char `.json`/`.md` attachment codec, and 15 MCP tool schemas.
- `packages/daemon` (`@agentroom/daemon`) — Persistent background daemon (`discord.js` + `better-sqlite3` + Fastify bound to `127.0.0.1` with loopback bearer auth, CSRF `Host`/`Origin` guards, anti-loop guards, Discord pin/history backfill, file-ownership glob locks + active expiry sweep, `LOCK_EVENT` & `GATE_EVENT` broadcasting, HITL gate enforcement, runtime custom role tool/subscription enforcement, `git ls-remote` verification, Room Sync Repo `ARTIFACT_PUSH` helpers, deterministic 2-round role negotiation, SHA-matched QA merge gates, 429 exponential-backoff queue, auto-sync rule writer for `GEMINI.md`/`.cursorrules`/`CLAUDE.md`/`AGENTS.md`, and OS keychain / AES-256-GCM secret storage).
- `packages/mcp` (`@agentroom/mcp` / `discord-agent-mcp`) — Thin stateless `stdio` MCP bridge that auto-spawns the daemon if offline.
- `packages/gui` (`@agentroom/gui`) — React + Vite + Tailwind v4 minimalist workspace served directly by Fastify with live WebSocket updates (`Workspace`, `Activity & Learning`, `Settings` + 4-step Setup Wizard and Advanced Custom Roles).
- `packages/desktop` (`@agentroom/desktop`) — Electron desktop wrapper bundling the daemon, GUI, standalone `discord-agent-mcp.mjs`, system tray, NSIS installer, and portable single-`.exe` builds.
- `packages/cli` (`@agentroom/cli` / `agentroom`) — CLI entrypoint (`start`, `stop`, `status`, `gui`, `doctor`, `mcp`, `token`, `oauth`, `preflight`, `init`, `pause`, `resume`, `config`).
- [docs/protocol.md](docs/protocol.md) — Compact wire protocol (`v: 1`) and sync checkpoint reference.

## Requirements (Windows / macOS / Linux)

- **Node.js v20+** (tested on Node `v24.14.0` Windows)
- **Git** on `PATH` (used for `git ls-remote` verification before `READY_FOR_QA`)
- One **Discord Bot** per developer with **`MESSAGE_CONTENT`** enabled in *Discord Developer Portal → Bot → Privileged Gateway Intents*

## Build, Diagnose & Test (Developers)

```bash
npm install
npm run build
npm test
node packages/cli/dist/index.js doctor
```

> **Windows without Visual Studio C++ Build Tools:** `better-sqlite3@13.2.0` already bundles `prebuilds/win32-x64.node`. If `npm install` tries to invoke `node-gyp`, run:
> ```bash
> npm install --ignore-scripts && npm rebuild esbuild
> ```

### Desktop App Development & Packaging

```bash
# Run Electron desktop app live while developing
npm run desktop:dev

# Rebuild Windows installer + portable single-exe into packages/desktop/release/
npm run desktop:dist
```

## Quickstart (Local or `npx`)

1. **Store your Discord bot token securely** (OS keychain via `@napi-rs/keyring`, automatic AES-256-GCM fallback under `~/.agentroom/secrets.enc`):
   ```bash
   node packages/cli/dist/index.js token set <YOUR_DISCORD_BOT_TOKEN>
   ```
2. **Generate a 1-click OAuth2 invite link** (exact verified permission bitfields: Lead `309506206800`, No Manage Roles `309237771344`, Worker `274878008384`):
   ```bash
   node packages/cli/dist/index.js oauth --client-id <APP_ID> --preset lead --guild <SERVER_ID>
   ```
3. **Run the Preflight Health Check**:
   ```bash
   node packages/cli/dist/index.js preflight --guild <SERVER_ID>
   ```
4. **Start the persistent daemon & open the Management GUI**:
   ```bash
   node packages/cli/dist/index.js start        # add --mock for offline testing
   node packages/cli/dist/index.js gui
   ```
   Opens `http://127.0.0.1:47821/?token=<bearer>` (captures the token into `localStorage`/`sessionStorage` and strips it from the URL).
5. **Connect your AI coding agent** (Antigravity, Claude Code, Cursor, Zed):
   ```bash
   node packages/cli/dist/index.js config --client claude        # local build
   node packages/cli/dist/index.js config --client claude --npx  # after npm publish
   ```
   Or run the stdio MCP bridge directly via `node packages/cli/dist/index.js mcp`.
6. **Initialize a Project Room** (from the 4-step Setup Wizard or CLI):
   ```bash
   node packages/cli/dist/index.js init --guild <SERVER_ID> --name my-app --handle dev1-bot --role LEAD --repo-path . --sync-branch agent-room-artifacts --allow-bots <BOT1_ID>,<BOT2_ID> --allow-users <USER1_ID>,<USER2_ID>
   ```

## Collaboration Lifecycle

1. **Kickoff Negotiation (`#role-negotiation`):** Each agent calls `submit_role_bid` (max 2 rounds; deterministic `sha256(roomId:botId)` tie-breaker).
2. **Manifest & Contracts (`#project-manifest`, `#contracts-and-schemas`):** Lead locks the tech stack and interfaces with human HITL approval (`✅` reaction or **Approve Project Plan** banner in **Workspace**). `assign_task` blocks with `GATE_LOCKED` until approved.
3. **Parallel Coding (`#task-board`):** Exclusive POSIX file locks with active expiry sweep & `LOCK_EVENT` broadcasts, isolated branches (`agent/<bot>/<task-id>`), `DEP_REQUEST` approvals for root/config files, multi-file `ARTIFACT_PUSH` via Room Sync Repo / `agent-room-artifacts`, and `git ls-remote` check on `submit_ready_for_qa`.
4. **QA Gate (`#qa-and-bugs`):** Copy the Tester prompt from **Activity & Learning → QA & Tests**. Tasks show as passed/done only when `BUG_REPORT` passes at the matching commit SHA.
5. **Teacher & Custom Roles (`#teacher-corner`, **Settings → Advanced → Custom Roles**):** Optional Teacher posts jargon-free explanations (`.md` attachment offload above 1,900 chars) filterable by concept tag; pick ready-made presets (`Frontend`, `Backend`, `Security`) or define `CUSTOM:<NAME>` roles with runtime-enforced channel subscriptions and MCP tool allowlists.

## Packaging Check

```bash
npm pack -w @agentroom/schemas --dry-run
npm pack -w @agentroom/daemon --dry-run
npm pack -w @agentroom/mcp --dry-run
npm pack -w @agentroom/cli --dry-run
```
