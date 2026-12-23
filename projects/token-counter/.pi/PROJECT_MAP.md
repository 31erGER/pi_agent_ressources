# PROJECT_MAP — token-counter extension project

## Tech Stack
- TypeScript, pi coding agent extension API (docs: `~/.pi/agent/install/releases/1.5.2/node_modules/@earendil-works/pi-coding-agent/docs/extensions.md`)
- Extensions are plain `.ts` files (or dirs with `index.ts`) in `/home/julian/.pi/agent/extensions/`, loaded by pi via jiti
- Node v26.13.1: native TS type-stripping + `node --test` (no tsc anywhere in the tree, no package.json in project)
- `getAgentDir()` honors `PI_CODING_AGENT_DIR` (verified in pi's `dist/config.js`) — used for hermetic tests

## Core Directories
- `/home/julian/.pi/agent/extensions/` — global extensions (`token-counter.ts` = the only extension file we change)
- `/home/julian/.pi/agent/extensions/token-counter-ledger/` — helper modules (NOT an extension: no index.ts, pi discovery skips it): `ledger.ts`, `paperclip.ts`, user config `paperclip.json`
- `/home/julian/.pi/agent/projects/token-counter/` — project root for this work (`.pi/PLAN.md`, `.pi/LOG.md`, `test/`)
- `/home/julian/.pi/agent/token-ledger.jsonl` — append-only ledger, one line per pi call (runtime data)
- `/home/julian/projects/internal/paperclip/` — Paperclip repo (read-only for this project; local server `127.0.0.1:3100`, `local_trusted` = no auth from loopback)

## Domain-to-Path Mapping
- "global token counter" → `extensions/token-counter.ts` (event handlers append ledger lines; footer shows ledger sum + paperclip segment)
- "count at the source" → events `turn_end` / `session_compact` / `session_tree` (usage verified in pi's `dist/core/extensions/types.d.ts`)
- "one-time seed" → `seedIfNeeded()` in `extensions/token-counter-ledger/ledger.ts` (scans sessions/ + discarded-sessions/ exactly once)
- "usage semantics" → `usageOf()` in `ledger.ts` (assistant message.usage + compaction/branch_summary/usage entries)
- "paperclip segment" → `extensions/token-counter-ledger/paperclip.ts` (API poller: `/api/companies` → per company `/agents` [pi filter] + `/costs/by-agent?period=all`; config `paperclip.json`)
- "paperclip pi receipts" → paperclip server: `server/src/routes/costs.ts` (`byAgent`, `period=all`), `packages/paperclip-runner/src/drivers/acpx/pi-acp-runtime.ts` (usage receipts, `--no-extensions` launch)
- "nuke / nuke-exit session" → `extensions/nuke-session.ts` (NOT modified)

## Verification Commands
- All tests: `cd /home/julian/.pi/agent/projects/token-counter && node --test test/ 2>&1 | tail -30`
- Single test file: `cd /home/julian/.pi/agent/projects/token-counter && node --test test/paperclip.test.ts 2>&1 | tail -30`
- Paperclip live smoke: `node -e 'import("/home/julian/.pi/agent/extensions/token-counter-ledger/paperclip.ts").then(async m=>console.log(await m.fetchPaperclipTotals(m.loadPaperclipConfig().config)))'`
- Ledger sanity: `jq -c . /home/julian/.pi/agent/token-ledger.jsonl | tail -5`
- Extension loads cleanly: start `pi` in any project (no "valid factory function" errors; footer shows Σ totals)
