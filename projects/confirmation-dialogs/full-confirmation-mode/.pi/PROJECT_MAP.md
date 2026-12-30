# PROJECT_MAP — full-confirmation-mode

## Tech Stack
- Pi extension in TypeScript (`.ts`, loaded via jiti by pi, no build step)
- Tests: `node --test` (`.mjs`, jiti alias map to the active pi release, like `plan-confirm/test/`)
- Node >= 23.6 (native TS type-stripping in sibling projects)

## Core Directories
- `~/.pi/agent/extensions/` — shipped extension files (global, loaded by every pi session)
- `~/.pi/agent/projects/confirmation-dialogs/full-confirmation-mode/` — this project: tests, README, plan (`.pi/`)

## Domain-to-Path Mapping
- New gate (every `bash` call, strict mode) → `~/.pi/agent/extensions/full-confirmation-mode.ts` (new)
- Risky-command gate (git data-loss, `rm -r`, no timer, `ui.custom` dialog) → `~/.pi/agent/extensions/confirmation-dialog.ts` (`askConfirmation`, `tool_call`)
- Plan-execution dialog with 5-min auto-approve (contrast: NOT to copy) → `~/.pi/agent/extensions/plan-confirm.ts` (`askCustomDialog`)
- Shared bell/toast on dialog popup → `~/.pi/agent/extensions/notify-on-settle.ts` (`chime`, `toast`)
- Footer status pattern (`setStatus`, line under model line) → `~/.pi/agent/extensions/token-counter.ts` (`applyStatus`)
- Footer single-slot conflict (`setFooter` replaces the whole footer) → `~/.pi/agent/extensions/session-name-border.ts` (`setFooter`)

## Verification Commands
- All tests: `npm test` (= `node --test test/`, run in this project dir)
- Loader check: `npm run loader-check` (= `node ~/.pi/agent/bin/pi-ext-loadtest.mjs`)
- Type/parse sanity: covered by jiti load in `npm test` + loader-check (no separate tsc in sibling projects)