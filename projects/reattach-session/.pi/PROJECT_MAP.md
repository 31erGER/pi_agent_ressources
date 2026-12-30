Project: **reattach-session** (single-session counterpart to `rename-folder`)
Project dir (state): `~/.pi/agent/projects/reattach-session/`
Status: **tool complete 2026-12-30** — script + tests (14/14 pass), skill, and thin extension built; dummy end-to-end verified in a temp agent dir. Remaining: the gated live test — reattach the current session (`01a2c6aa…`) here via `/reattach-exit` with explicit go-ahead.
Scope: **one session at a time** — move a Pi session file into another folder's encoded session dir and rewrite only its header `cwd`, so `pi --resume` finds it there. No folder moves, no batch remap (that is `rename-folder`'s job).
Stack: deterministic Node script (mechanical move) + fuzzy `reattach-session` skill (agent resolves a short prompt) + thin Pi extension (`/reattach-session` for resolved args, `/reattach-exit` for the live session). No build step; script run directly with `node`. Tests: Node built-in `node:test`, no dependencies.

| Human term | Technical mapping |
|---|---|
| "Reattach a session" | `/reattach-session <id\|path> <absolute-target-dir>` or the script directly. Exactly one session file; target folder must already exist. |
| "The script" (the hands) | `~/.pi/agent/extensions/reattach-session/reattach-session.mjs` (NEW) — deterministic only: find-by-ID (header first line) → guards → dry-run preview (default) → verbatim timestamped backup → header-only rewrite, body streamed verbatim → verify destination header before deleting source → preserve mtimes. Tests: `reattach-session.test.mjs` (temp `PI_CODING_AGENT_DIR`). |
| "The skill" (the fuzzy front end) | Skill `reattach-session` (`~/.pi/agent/skills/reattach-session/SKILL.md`, NEW) — resolves a short prompt (“the adlc session to the init-project skill”) into one session candidate (name/ID substring across all `sessions/*/` headers) + one destination (roots pi looks in: `~/.pi/agent/skills/`, `~/.agents/skills/`, project `.pi/skills/` / `.agents/skills/`, then `projects/*`, then pwd subdirs). Asks on >1 candidate, never guesses. Then dry-run → confirm → `--apply`. |
| "The button" | `~/.pi/agent/extensions/reattach-session.ts` (NEW) — thin: `/reattach-session` resolves args, refuses live files, previews dry-run, confirms, runs `--apply`; `/reattach-exit <target>` defers the move to `session_shutdown` (live session cannot be moved while pi writes). No move logic. |
| "A session" | Pi session file under `~/.pi/agent/sessions/--<encoded-cwd>--/<timestamp>_<id>.jsonl`. Identity = header (first line) `cwd`. Reattach = move file to the new encoded dir + rewrite header `cwd` only (plus `parentSession` prefix if it points into the old dir); transcript body untouched. |
| "Current session" | The live session (`ctx.sessionManager.getSessionFile()` / `$PI_SESSION_FILE`). Never moved while running; only via deferred `/reattach-exit` on shutdown. |

## Rules (agreed 2026-12-30)
- One file, one place: move, never copy. Copies double-count in the token-counter ledger seed (recursive scan of all of `sessions/`) and confuse `/nuke` (`getSessionFile()`).
- Dry-run preview is the default first step; apply only after explicit confirmation (`--apply`).
- Backup (verbatim, timestamped) before any move; source deleted only after destination header re-validates; mtimes preserved.
- Guards: exactly one match by ID; destination folder exists; destination encoded dir does not already hold that filename/ID; header `cwd` != target already; file is not the live session.
- Fuzzy resolution lives only in the skill; the script accepts resolved absolute paths only.
- Out of scope: `--session-dir` / `PI_CODING_AGENT_SESSION_DIR` custom storage, batch/pattern remap, transcript-body rewrites, auto-undo (backup only).

## Verification Commands
- All tests: `node --test ~/.pi/agent/extensions/reattach-session/reattach-session.test.mjs`
- Dry run: `node ~/.pi/agent/extensions/reattach-session/reattach-session.mjs <session-id|path> <target-dir>`
- Help: `node ~/.pi/agent/extensions/reattach-session/reattach-session.mjs --help`
- Extension loads: jiti import of `~/.pi/agent/extensions/reattach-session.ts` + registerCommand stub
- After a real reattach: `SessionManager.list(<target>)` shows the session; `pi --resume` from the target folder lists it; source file gone; backup exists

## Out of scope / must not touch
- Pi install tree (`~/.pi/agent/install/`), Pi core, `rename-folder` (reuse its mechanics pattern, do not modify it).
- Session transcript bodies / system-message `cwd` — history stays truthful; only the identity header changes.