# plan-confirm project

Tests + docs for the `confirm_plan` pi extension.

The actual extension lives in `~/.pi/agent/extensions/plan-confirm.ts`:
it registers one agent-callable tool, `confirm_plan`, used by the plan
skill (Phase 5) to ask whether a plan in `.pi/PLAN.md` should be executed.

## Behavior

- Custom `ui.custom()` dialog with a live countdown (`⏳ Auto-approves in 4:59`)
  and a progress bar at the top, re-rendered every 250 ms.
- Waits up to 5 minutes (`PLAN_TIMEOUT_MS = 300_000`):
  - **Yes** (Enter on Yes) → `approved`
  - **No / Esc** → `rejected` — plan stays unexecuted, no retry
  - **No reaction** → `auto-approved-timeout` — the plan executes anyway
- **First arrow keypress (↑/↓, or k/j) pauses the timer** — the user is
  present and reading; the countdown freezes (`⏸ Timer paused — … remaining`)
  and never auto-approves until Yes/No/Esc is chosen.
- Falls back to `ui.confirm` + `AbortSignal` when `ui.custom` is unavailable
  (timeout stays distinguishable from an explicit No).
- Non-interactive mode (print/JSON): returns `isError`, never auto-approves;
  the agent falls back to waiting for an explicit chat go-ahead.
- **Handoff safety net:** a `turn_end` hook detects the Phase 5 handoff text
  emitted without a `confirm_plan` call (agent ended the turn, `stopReason:
  stop`, no dialog) and forces one continuation instructing the call. At most
  once per run, TUI only — a model that ignores it settles instead of looping.

This is **not** `confirmation-dialog.ts` — that one gates risky `bash`
commands (git data-loss, `rm -r`) and has no timeout. This one gates plan
execution.

## Run the tests

```sh
npm test            # node --test test/  (16 tests, hermetic, fake ui.custom)
npm run loader-check  # pi-ext-loadtest: all extensions load
```

## Live test (10 seconds)

1. Temporarily set `PLAN_TIMEOUT_MS = 10_000` in `plan-confirm.ts`.
2. `/reload` in pi, then have the agent call `confirm_plan`.
3. Watch the countdown tick 0:10 → 0:00 and auto-approve; press ↑/↓ to
   verify the pause; press Enter/Esc to verify Yes/No.
4. Restore `PLAN_TIMEOUT_MS = 300_000` and `/reload` again.