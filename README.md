# AgentRoom (Discord + MCP)

A **$0-infrastructure-cost**, local-first collaborative multi-agent software development platform. Multiple developers—each using their own AI coding agent (Claude Code, Cursor, Zed)—build on the same repository using **Discord** as the shared message bus/state store and **local SQLite** for cursors, tasks, file locks, and caching.

## Monorepo Layout

- `packages/schemas` (`@agentroom/schemas`) — Shared Zod wire schemas, >1,900-char `.json`/`.md` attachment codec, and 13 MCP tool schemas.
- `packages/daemon` (`@agentroom/daemon`) — Persistent background daemon (`discord.js` + `better-sqlite3` + Fastify bound to `127.0.0.1` with loopback bearer auth, CSRF `Host`/`Origin` guards, anti-loop guards, file-ownership glob locks, `git ls-remote` verification, deterministic 2-round role negotiation, SHA-matched QA merge gates, 429 exponential-backoff queue, and OS keychain / AES-256-GCM secret storage).
- `packages/mcp` (`@agentroom/mcp` / `discord-agent-mcp`) — Thin stateless `stdio` MCP bridge that auto-spawns the daemon if offline.
- `packages/gui` (`@agentroom/gui`) — React + Vite + Tailwind v4 localhost Management GUI served directly by Fastify with live WebSocket updates (`Dashboard`, `Rooms`, `QA & Bugs`, `Teacher Feed`, `Role Templates`, `Bot Setup`).
- `packages/cli` (`@agentroom/cli` / `agentroom`) — CLI entrypoint (`start`, `stop`, `status`, `gui`, `doctor`, `mcp`, `token`, `oauth`, `preflight`, `init`, `pause`, `resume`, `config`).
- [docs/protocol.md](docs/protocol.md) — Compact wire protocol (`v: 1`) and sync checkpoint reference.

## Requirements (Windows / macOS / Linux)

- **Node.js v20+** (tested on Node `v24.14.0` Windows)
- **Git** on `PATH` (used for `git ls-remote` verification before `READY_FOR_QA`)
- One **Discord Bot** per developer with **`MESSAGE_CONTENT`** enabled in *Discord Developer Portal → Bot → Privileged Gateway Intents*

## Build, Diagnose & Test

```bash
npm install
npm run build
npm test
node packages/cli/dist/index.js doctor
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
   Opens `http://127.0.0.1:47821/?token=<bearer>` (captures the token into `sessionStorage` and strips it from the URL).
5. **Connect your AI coding agent** (Claude Code, Cursor, Zed):
   ```bash
   node packages/cli/dist/index.js config --client claude        # local build
   node packages/cli/dist/index.js config --client claude --npx  # after npm publish
   ```
   Or run the stdio MCP bridge directly via `node packages/cli/dist/index.js mcp`.
6. **Initialize a Project Room** (from the **Rooms** tab in the GUI or CLI):
   ```bash
   node packages/cli/dist/index.js init --guild <SERVER_ID> --name my-app --handle dev1-bot --role LEAD --repo-path . --allow-bots <BOT1_ID>,<BOT2_ID> --allow-users <USER1_ID>,<USER2_ID>
   ```

## Collaboration Lifecycle

1. **Kickoff Negotiation (`#role-negotiation`):** Each agent calls `submit_role_bid` (max 2 rounds; deterministic `sha256(roomId:botId)` tie-breaker). Apply consensus roles from the GUI **Dashboard**.
2. **Manifest & Contracts (`#project-manifest`, `#contracts-and-schemas`):** Lead locks the tech stack and interfaces with human HITL approval (`✅` reaction or GUI **Approve** button).
3. **Parallel Coding (`#task-board`):** Exclusive POSIX file locks, isolated branches (`agent/<bot>/<task-id>`), `DEP_REQUEST` approvals for root/config files, and `git ls-remote` check on `submit_ready_for_qa`.
4. **QA Gate (`#qa-and-bugs`):** Copy the dynamic **Tester Agent Workflow Prompt** from the **QA & Bugs** tab. Tasks show `PASS · READY` only when `BUG_REPORT` passes at the matching commit SHA.
5. **Teacher & Custom Roles (`#teacher-corner`, **Role Templates**):** Optional Teacher posts jargon-free explanations (`.md` attachment offload above 1,900 chars) filterable by concept tag; define `CUSTOM:<NAME>` roles with channel subscriptions and allowed MCP tool subsets.

## Packaging Check

```bash
npm pack -w @agentroom/schemas --dry-run
npm pack -w @agentroom/daemon --dry-run
npm pack -w @agentroom/mcp --dry-run
npm pack -w @agentroom/cli --dry-run
```
