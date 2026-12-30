# HANDOVER — reattach-session

## First thing to read
1. `.pi/PLAN.md` (incl. the reminder at the top)
2. `tail -n 60 .pi/LOG.md`
3. `.pi/SPEC.md`, `.pi/PROJECT_MAP.md`

## ⚠️ The reminder (user request, 2026-12-30)
**Test this tool by moving the session that created it**: session
`01a2c6aa-1e7a-77a9-be5d-769d7c4e3f5d`, cwd `~/.pi/agent`, currently in
`sessions/--home-julian-.pi-agent--/`. Target: this folder,
`~/.pi/agent/projects/reattach-session/`. It is a live session, so only
via the deferred `/reattach-exit` path once the extension exists — never
hand-move or copy it, and never move it mid-run.

## State
Prep only (2026-12-30 12:26): folder + `.pi/` docs + baseline. No code.
Implementation plan: `.pi/PLAN.md` steps 1–5 (TDD first).

## Agreed design (short)
Fuzzy skill resolves a short prompt → one session + one existing
destination → deterministic `reattach-session.mjs` (dry-run default,
verbatim backup, header-only `cwd` rewrite, verify-before-delete,
mtime preservation) → thin extension `/reattach-session` +
`/reattach-exit` (deferred to `session_shutdown`). Model: `rename-folder`.
Move, never copy (token-counter ledger scans all of `sessions/`
recursively; `/nuke` uses `getSessionFile()`).