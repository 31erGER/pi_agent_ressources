# PROJECT_MAP — turn-stats

## Tech Stack
- TypeScript extension for pi (`@earendil-works/pi-coding-agent` / `pi-tui`), Node >= 23.6 type-stripping for tests.
- Extension lives outside this project: `~/.pi/agent/extensions/turn-stats.ts` (auto-loaded globally).

## Core Directories
- `~/.pi/agent/extensions/turn-stats.ts` — the extension (pure core + event handlers).
- `test/` — `turn-stats.test.ts`: pure-core unit tests + mock-ExtensionAPI integration tests.
- `.pi/` — `SPEC.md` (v1–v4 history), `PLAN.md`, `LOG.md`, `baseline/`.

## Domain-to-Path Mapping
- Turn-end `⏱` line (`agent_settled`) → `turn-stats.ts` `finishTurn` / `formatTurnLine`, entry type `turn-stats`.
- Live widget above input → `turn-stats.ts` ticker + `ctx.ui.setWidget`, `liveStats` / `formatLiveLine`.
- Thinking `🧠` line (`thinking_end`) → `turn-stats.ts` `thinkingStats` / `formatThinkingLine`, entry type `turn-thinking`.
- Pi rendering quirk (why entries land above streaming messages) → pi core `interactive-mode.js` `addCustomEntryToChat` (splices before `streamingComponent`); extension handlers run before the interactive handler (`agent-session.js` `_handleAgentEvent`).

## Verification Commands
- All tests: `node test/turn-stats.test.ts`
- Typecheck: `npm run typecheck`
- Real-loader smoke check: `npm run loader-check`