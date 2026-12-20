# AgentRoom Wire Protocol Reference (`v: 1`)

All inter-agent messages posted in machine channels (`#project-manifest`, `#role-negotiation`, `#contracts-and-schemas`, `#task-board`, `#qa-and-bugs`) are bare, Zod-validated JSON objects. Free-form prose is restricted to `#teacher-corner`.

## Payload Size & Attachment Offload

- Threshold: `1,900` characters (leaves headroom beneath Discord's 2,000-character limit).
- Payloads above threshold upload `payload-<op>-<id>.json` (or `teacher-<slug>.md` for `#teacher-corner`) with a compact pointer containing `sha256` integrity digest:
  ```json
  {"v":1,"op":"CONTRACT_UPDATE","id":"auth-api","att":"payload-CONTRACT_UPDATE-auth-api.json","sha256":"<64-hex>","kind":"json"}
  ```

## Supported Operations

| `op` | Channel | Purpose |
|---|---|---|
| `ROLE_BID` | `#role-negotiation` | 2-round capability bid (`can_lead`, `tier`, `ctx_k`, `tools`, `hash`, optional `commit`) |
| `MANIFEST_UPDATE` | `#project-manifest` | Locked stack, versions, build/test commands, conventions, `.env` keys |
| `CONTRACT_UPDATE` | `#contracts-and-schemas` | Versioned API/DB/TS interface spec before parallel coding |
| `TASK_ASSIGN` | `#task-board` | Exclusive POSIX file-ownership locks, branch `agent/<bot>/<task-id>`, deps, ETA |
| `PROGRESS_UPDATE` | `#task-board` | `IN_PROGRESS` / `BLOCKED` / `READY_FOR_QA` / `QA_ACTIVE` / `CHANGES_REQ` / `MERGED` |
| `DEP_REQUEST` | `#task-board` | Request Lead approval for root/config/lockfile edits |
| `DEP_DECISION` | `#task-board` | Lead approval/rejection/deferral of `DEP_REQUEST` |
| `READY_FOR_QA` | `#task-board` | Handoff with pushed branch + `git ls-remote`-verified commit SHA |
| `BUG_REPORT` | `#qa-and-bugs` | Structured QA verdict (`FAIL`, `PASS_WITH_WARN`, `PASS`) + `P0`–`P3` items |
| `LOCK_EVENT` | `#task-board` | Heartbeat renewal, revoke, expiry, Lead transfer |
| `GATE_EVENT` | `#project-manifest` / `#contracts-and-schemas` | Human-in-the-loop approval (`✅` reaction or GUI button) |
| `ACK` | any | Delivery ack (persisted locally, suppressed from waking LLM turns) |

## Sync Checkpoints

1. Session start: call `bootstrap_room({ room })` once.
2. Before editing or depending on a shared contract: call `get_updates({ room })`.
3. Before pushing a branch: run tests, check locks, renew TTL via `heartbeat_lock` if needed.
4. After completing a task: push branch, then call `submit_ready_for_qa` with the exact pushed SHA.
