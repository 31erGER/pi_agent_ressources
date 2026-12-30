# PROJECT_MAP — plan-confirm extension project

## Tech Stack
- TypeScript, pi coding agent extension API (`defineTool`, `ctx.ui.custom`, `ctx.ui.confirm`)
- Extension is a plain `.ts` file in `/home/julian/.pi/agent/extensions/`, loaded by pi via jiti
- Node: `node --test` with a jiti harness (mirrors pi's extension loader alias map); no tsc, no deps
- pi release: `~/.pi/agent/install/releases/1.9.0/`

## Core Directories
- `/home/julian/.pi/agent/extensions/plan-confirm.ts` — the extension (single file, only file changed)
- `/home/julian/.pi/agent/projects/confirmation-dialogs/plan-confirm/` — project root: `test/`, `package.json`, `README.md`, `.pi/`
- `/home/julian/.pi/agent/skills/plan/SKILL.md` — plan skill; Phase 5 calls `confirm_plan`
- `/home/julian/.pi/agent/bin/pi-ext-loadtest.mjs` — loads every extension like pi does

## Domain-to-Path Mapping
- "confirm_plan tool" → `extensions/plan-confirm.ts` (`confirmPlanTool`, `runPlanConfirmation`)
- "countdown dialog" → `extensions/plan-confirm.ts` (`askCustomDialog`, `formatCountdown`, `renderProgressBar`)
- "pause on arrow" → `extensions/plan-confirm.ts` (`askCustomDialog` handleInput: navigation sets `paused`)
- "5-minute auto-approve" → `extensions/plan-confirm.ts` (`PLAN_TIMEOUT_MS`, `decideFromChoice`)
- "plan handoff" → `skills/plan/SKILL.md` Phase 5

## Verification Commands
- All tests: `cd ~/.pi/agent/projects/confirmation-dialogs/plan-confirm && npm test` (16 tests)
- Single test file: `node --test test/plan-confirm.test.mjs`
- Loader check: `node ~/.pi/agent/bin/pi-ext-loadtest.mjs` (expect `OK plan-confirm.ts`)
- Live test: temporary `PLAN_TIMEOUT_MS = 10_000` + `/reload`, then call `confirm_plan` (see README)