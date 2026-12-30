# SPEC.md — Active Technical Specification & State Anchor

## 1. Human Requirement (Original Intent)
> I want to reattach Pi sessions to a different folder without copying files or tinkering: e.g. the session that built a skill should be resumable from that skill's folder, and a session created in `~/.pi/agent` should be resumable from a project folder. It should work for the current session, for sessions not in the pwd, and for sessions in the pwd. I want to be flexible — a short prompt as an argument, not an absolute deterministic destination — but the actual move must be deterministic and safe, like `rename-folder` does it.

## 2. Design (agreed 2026-12-30, not yet implemented)
Hybrid: **agent resolves fuzzy intent (skill) → deterministic script executes (mechanics) → agent verifies.** Mirrors `rename-folder-audit` → `rename-folder.mjs` → thin extension.

- **Skill (fuzzy front end, first):** parse a short prompt; find session candidates by name/ID substring across all `sessions/*/` headers (the picker only shows the current dir); find destination candidates in the roots pi looks in (`~/.pi/agent/skills/`, `~/.agents/skills/`, project `.pi/skills/` / `.agents/skills/`, then `projects/*`, then pwd subdirs). >1 candidate on either side → ask, never guess. “This/current session” → live file, deferred handling only.
- **Script (deterministic):** `reattach-session.mjs <session-id|path> <absolute-target-dir> [--apply]` — dry-run default; find exactly one match by ID (first-line header read only); guards (destination exists, no destination collision, not already attached, not live); verbatim timestamped backup under `sessions/.reattach-session-<stamp>/`; stream-copy with header-only rewrite (`cwd` + `parentSession` prefix into the old dir); re-validate destination header before deleting source; preserve mtimes. Body never rewritten.
- **Extension (thin buttons):** `/reattach-session <id|path> <abs-target>` — resolve, refuse live, dry-run preview, confirm, `--apply`, report. `/reattach-exit <target>` — registers a pending move and quits; `session_shutdown` performs the move after pi stops writing (same pattern as `/nuke-exit` in `nuke-session.ts`). No move logic in the extension.
- **Verify (agent):** `SessionManager.list(target)` shows the session; `pi --resume` from the target folder lists it; source file gone; backup exists; token-counter unaffected (single file, still under `sessions/`).

## 3. Origin / Prior Art
- Motivating incidents 2026-12-30: the “new-adlc-project skill” session (`01a2c62c…`) created `init-project`, but `pi --resume` from `skills/init-project/` could not find it — pi scans only `sessions/--<encoded-cwd>--/`. A copy into the skill folder and a copy into the encoded dir were tried and rejected: copies double-count in the token-counter ledger seed (recursive scan of all `sessions/`) and confuse `/nuke` (`getSessionFile()`).
- Pi behavior verified from source: `getDefaultSessionDirPath` encodes cwd (`--<path>--`); default-dir listing does not filter by header `cwd`; `--session <path>` opens by path regardless of cwd.
- `rename-folder` (`extensions/rename-folder/rename-folder.mjs` + thin extension + audit skill) is the mechanical template: dry-run default, backup, header-only remap, verify-before-delete, mtime preservation. This project generalizes only the single-session case; `rename-folder` itself stays untouched.

## 4. Status & Next Steps
- [x] Project folder + `.pi/` prep (2026-12-30 12:26): PROJECT_MAP, SPEC, PLAN, baseline. No code.
- [ ] User reattaches the current session (`01a2c6aa…`, cwd `~/.pi/agent`) to this folder as the first real test — deferred live move only, once `/reattach-exit` exists, or manually by hand if testing the concept first.
- [ ] Implementation (PLAN.md steps 1–5, TDD): tests → script → skill → extension → dummy end-to-end in a temp `PI_CODING_AGENT_DIR`.
- [ ] Real reattach of this session from a session outside `projects/reattach-session/` (gated, explicit go-ahead).

## 5. Pitfalls (learned 2026-12-30)
- **A bare file move / copy does not reattach sessions** — pi discovers sessions only in the encoded dir for the cwd, and listing does not read the skill folder.
- **Copying breaks the token counter** — its ledger seeds by recursively summing all files under `sessions/` + `discarded-sessions/`; two copies = double-counted usage. Move, never copy.
- **Moving the live session mid-run wedges it** — pi appends to the file. Current sessions: deferred move on `session_shutdown` only.
- **Fuzzy destination resolution must not reach the script** — the agent resolves, the script receives absolute paths only, and the dry-run/confirm gate is the safety net.