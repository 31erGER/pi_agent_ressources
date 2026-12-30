# full-confirmation-mode project

Tests + docs for the `full-confirmation-mode` pi extension.

The actual extension lives in `~/.pi/agent/extensions/full-confirmation-mode.ts`:
it gates **every** `bash` tool call behind a manual confirmation dialog when
strict mode is on — unlike `confirmation-dialog.ts`, which only asks for
risky commands (git data-loss, `rm -r`).

## Behavior

- **Loose (default):** no prompts from this extension. `confirmation-dialog.ts`
  still gates risky commands on its own.
- **Strict:** every `bash` command pops a dialog showing the full command.
  **Yes** (Enter on Yes) → the command runs. **No / Esc** → blocked, and the
  agent is told not to retry it in another form. No UI (print/JSON mode) or a
  dialog error → blocked too.
- **No timer, no auto-approval.** The dialog waits indefinitely until you
  answer (unlike `plan-confirm.ts`, which auto-approves after 5 minutes).
- Dialog is a custom `ui.custom()` component (Yes pre-selected, ↑↓/k/j
  navigate, Enter selects, Esc cancels), falling back to `ui.confirm` when
  `ui.custom` is unavailable. A bell + toast fire the moment it pops up
  (shared `chime()`/`toast()` from `notify-on-settle.ts`).
- Mode is **session-only**: every session starts in `loose`; nothing is
  persisted across restarts. `session_shutdown` clears the footer status.

## Commands

```
/confirmation-mode            toggle loose <-> strict
/confirmation-mode strict     strict (ask for every bash command)
/confirmation-mode on         same as strict
/confirmation-mode loose      loose (no prompts from this extension)
/confirmation-mode off        same as loose
```

Unknown arguments change nothing and print the usage.

## Footer

The footer line directly under the model/stats line shows `· mode: loose`
(dim) or `· mode: strict` (warning colour), via `ctx.ui.setStatus`. The
leading `·` makes it read as another segment of the token-counter line
(`… (global) · Σ↑… (paperclip) · mode: loose`), matching that extension's
own separator. Right-alignment is not possible via `setStatus`: pi's
built-in footer renders extension statuses left-aligned and collapses
padding — a right-aligned custom footer would need `setFooter`, which is
a single slot and would fight `session-name-border.ts`. Non-TUI modes are
unaffected.

## Known limitation

In strict mode, a risky command (`git reset --hard`, `rm -r`, …) prompts
**twice**: once here (every bash) and once in `confirmation-dialog.ts`
(risky only). The two extensions share no state, so they cannot deduplicate.

## Run the tests

```sh
npm test            # node --test test/ (20 tests, hermetic, fake ui.custom)
npm run loader-check  # pi-ext-loadtest: all extensions load
```

Note: `loader-check` currently reports 2 pre-existing failures in
`infvr.ts` and `lmstudio.ts` (`Cannot find module '@earendil-works/pi-ai'`);
they are unrelated to this extension, which loads OK.

## Live test

1. `/reload` in pi (or restart) — footer shows `· mode: loose`.
2. `/confirmation-mode strict` — footer flips to `· mode: strict`.
3. Ask the agent to run a harmless command (`ls`): a dialog appears with the
   full command. Enter (Yes) → it runs; Esc → blocked, agent reports the block.
4. `/confirmation-mode` (toggle) → back to `loose`; commands run without prompts.
5. `/confirmation-mode banana` → usage error, mode unchanged.
6. Start a new session → footer shows `· mode: loose` again.