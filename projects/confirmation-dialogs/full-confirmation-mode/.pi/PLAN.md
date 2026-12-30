# PLAN.md — Active Technical Implementation Plan & State Anchor
> Created: 2026-12-27 16:53 · Baseline: `.pi/baseline/2026-12-27_1653/` · Git: none (project dir is not its own repo; parent `~/.pi/agent` repo untouched) · Status: completed · Last verified: 2026-12-27 16:58

## 1. Human Requirement (Original Intent)
> An extension that catches **every** `bash` tool execution and makes the user confirm each terminal command manually in a dialog — no timer, no auto-approval, wait indefinitely for the answer. Toggleable per slash command between `loose` (no prompts) and `strict` (prompt for every bash command), with the current mode shown in the footer under the model line as `mode: loose` / `mode: strict`. Modelled on `confirmation-dialog.ts` / `plan-confirm.ts`, minus their timer/risk filtering.

Decisions (user: "as recommended"):
- Default `loose` on every `session_start`; session-only state, no persistence.
- Footer via `ctx.ui.setStatus("mode", …)` — the line directly under the model/stats line. Right-alignment is not possible via `setStatus` (pi's built-in footer renders extension statuses left-aligned and collapses padding); a custom `setFooter` would fight `session-name-border.ts` for pi's single footer slot.
- One slash command `/confirmation-mode`: no argument toggles; `strict`/`on` → strict, `loose`/`off` → loose; anything else → usage error, mode unchanged.

## 2. Technical Architecture & Data Flow
- **Core Mechanism:** A `tool_call` handler (same hook as `confirmation-dialog.ts`) that, in `strict` mode only, awaits a no-timer `ui.custom()` Yes/No dialog showing the full command before allowing the call; any non-Yes (No, Esc, dialog error, no UI) blocks with `{ block: true }`. A module-level mode variable plus `session_start`/`session_shutdown` handlers drive the footer status.
- **Data / Control Flow:** `bash tool_call` → mode check → `askConfirmation()` (`ui.custom`, fallback `ui.confirm`) → Yes: allow / otherwise: block. `/confirmation-mode` → parse args → update mode → `setStatus` + notify.
- **Reuse & Conventions:** Dialog shape, Yes-default, `↑↓`/`k`/`j`, Enter/Esc handling, cache/invalidate/render pattern and `wrapTextWithAnsi` from `confirmation-dialog.ts:askConfirmation`; bell + toast on popup via `chime()`/`toast()` from `notify-on-settle.ts` (same dependency `confirmation-dialog.ts` already has); `setStatus` + `ctx.ui.theme` styling from `token-counter.ts:applyStatus`; test harness (jiti alias map, fake `ui.custom`) from `plan-confirm/test/plan-confirm.test.mjs`.
- **Acceptance Criteria:**
  1. In `loose` mode no dialog appears for any bash command; in `strict` mode every bash command prompts once and only runs on explicit Yes; No/Esc/error/no-UI blocks. No `setInterval`/`setTimeout` anywhere in the dialog path.
  2. `/confirmation-mode` (no arg) toggles; explicit args set the mode; invalid args change nothing. Footer shows exactly `mode: loose` or `mode: strict` after `session_start` and after every toggle.
  3. `npm test` and `npm run loader-check` pass; extension loads without `session-name-border.ts`/`token-counter.ts` footer breakage (no `setFooter` call).

## 3. Surgical File Map (Strict Scope Boundary)
- `~/.pi/agent/extensions/full-confirmation-mode.ts` (new) — default factory: `tool_call` gate, `registerCommand("confirmation-mode")`, `session_start`/`session_shutdown` status handling; exports `parseModeArg`, `nextMode`, `formatStatus` for tests.
- `test/full-confirmation-mode.test.mjs` (new) — unit + wiring tests (fake `ui.custom`/`ui.confirm`, fake ctx), following `plan-confirm/test/` pattern.
- `package.json` (new) — `test` / `loader-check` scripts, mirroring `~/.pi/agent/projects/confirmation-dialogs/plan-confirm/package.json`.
- `README.md` (new) — behaviour, commands, live-test checklist.
- Do NOT touch: `confirmation-dialog.ts`, `plan-confirm.ts`, `notify-on-settle.ts`, `session-name-border.ts`, `token-counter.ts`, any other extension.

## 4. Atomic Execution Checklist
> Bookkeeping: the baseline snapshot is the single source of truth; these boxes mirror it for humans. Tick a box only when `diff -u` against the snapshot shows the step's change (or the planned new file exists) AND its verification command passed. Then move `(CURRENT)` to the next open step, update section 6 and `Last verified:`, and append a log entry. Every failed attempt goes into `.pi/LOG.md`; lessons for the future also go into section 5.
- [x] **Step 1:** Create `~/.pi/agent/extensions/full-confirmation-mode.ts` (gate + dialog + command + status, no timer). Verify: `node ~/.pi/agent/bin/pi-ext-loadtest.mjs` exits 0. — Verified 2026-12-27: file loads OK; overall exit 1 only from pre-existing `infvr.ts`/`lmstudio.ts` failures (missing `@earendil-works/pi-ai`, files untouched — see LOG).
- [x] **Step 2:** Create `test/full-confirmation-mode.test.mjs` + `package.json`. Verify: `npm test` passes (in this project dir). — Verified 2026-12-27: 20/20 tests pass.
- [x] **Step 3:** Write `README.md`; run full verification (`npm test` + `npm run loader-check`). Verify: `npm test` exits 0 and the new extension loads OK in loader-check (pre-existing `infvr`/`lmstudio` failures excepted); manual live-test checklist documented in README (reload, toggle, approve/deny, footer). — Verified 2026-12-27: 20/20 tests pass; `full-confirmation-mode.ts` OK in loader-check.

## 5. Negative Knowledge (Guardrails & Taboos)
- **Do NOT touch:** `confirmation-dialog.ts`, `plan-confirm.ts`, `notify-on-settle.ts`, `session-name-border.ts`, `token-counter.ts` — reuse their exports/patterns, never edit them.
- **Known Pitfalls / Failed Approaches:**
  - `setFooter` is a single slot: calling it would silently replace `session-name-border`'s footer (or be replaced by it). Use `setStatus` only.
  - No timer: unlike `plan-confirm.ts`, never add `setInterval`/`setTimeout`/countdown — the dialog must wait indefinitely.
  - In `strict` mode a risky command (`git reset --hard`, `rm -r`) will prompt twice: once here (every bash), once in `confirmation-dialog.ts` (risky only). Acceptable, documented; no shared state exists to deduplicate.
  - `notify-on-settle.ts` import is a hard dependency (same as `confirmation-dialog.ts`): if it is removed, this extension fails to load. Bell/toast failures are caught and never block the dialog itself.

## 6. Next Immediate Action
- **Target File & Symbol:** — (all steps done)
- **Next Command:** `/reload` in pi, then `/confirmation-mode strict` and run a harmless bash command to live-test the dialog.