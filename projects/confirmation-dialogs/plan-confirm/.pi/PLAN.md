# PLAN.md — plan-confirm extension project
> Created: 2026-12-23 19:08 · Baseline: none (docs + test harness only) · Git: none · Status: completed · Last verified: 2026-12-23 19:08

## 1. Human Requirement (Original Intent)
The plan skill's Phase 5 handoff should use a confirmation dialog with a 5-minute timeout: no reaction = auto-execute the plan. The agent had no tool to pop a dialog, so the extension had to be built alongside the skill change.

## 2. Technical Architecture & Data Flow
- **Core Mechanism:** `confirm_plan` tool → custom `ui.custom()` dialog with live countdown + progress bar → Yes/No/timeout choice → `decideFromChoice` → approved / auto-approved-timeout / rejected.
- **Data / Control Flow:** `plan skill Phase 5` → `confirm_plan` tool → `runPlanConfirmation` → `askCustomDialog` (or `askConfirmFallback`) → tool result → Phase 6 or halt.
- **Reuse & Conventions:** dialog pattern from `extensions/confirmation-dialog.ts` (ui.custom, keybindings, blocked kind); tests use the jiti harness from `session-name-border/test/`.
- **Acceptance Criteria:**
  1. 16 unit tests pass (`npm test`), covering outcomes, countdown, tick-down, pause, expiry, fallback, no-UI.
  2. Live 10-second test auto-approves without input (verified 2026-12-23, three runs).
  3. `pi-ext-loadtest` loads `plan-confirm.ts`.

## 3. Surgical File Map (Strict Scope Boundary)
- `extensions/plan-confirm.ts` (Symbols: `confirmPlanTool`, `askCustomDialog`, `askConfirmFallback`, `runPlanConfirmation`)
- `projects/confirmation-dialogs/plan-confirm/test/plan-confirm.test.mjs` (Symbol: `customCtx` harness)
- `skills/plan/SKILL.md` (Phase 5, Phase 6 gate)

## 4. Atomic Execution Checklist
- [x] **Step 1 (done):** Extension + skill Phase 5 dialog gate — verified: `npm test` 13/13, live 10 s auto-approve.
- [x] **Step 2 (done):** Live countdown + progress bar (custom dialog) — verified: `npm test` 14/14, live 10 s run.
- [x] **Step 3 (done):** Pause timer on first arrow keystroke — verified: `npm test` 16/16.
- [x] **Step 4 (done):** Project scaffold (package.json, README, .pi/) — verified: `npm test` in project dir.

## 5. Negative Knowledge (Guardrails & Taboos)
- **Do NOT touch:** `confirmation-dialog.ts` (bash gate, unrelated); do not shorten `PLAN_TIMEOUT_MS` outside a live test, and always restore it to 300_000 afterwards.
- **Known Pitfalls / Failed Approaches:** `ui.confirm({timeout})` returns `false` on timeout — indistinguishable from No; use ui.custom (explicit "timeout" choice) or AbortSignal fallback. Signal-based dialogs show no countdown, hence the custom component.

## 6. Next Immediate Action
- **Target File & Symbol:** `extensions/plan-confirm.ts` (`askCustomDialog`)
- **Next Command:** Live-test the arrow-key pause: set `PLAN_TIMEOUT_MS = 10_000`, `/reload`, call `confirm_plan`, press ↓ — countdown must freeze.