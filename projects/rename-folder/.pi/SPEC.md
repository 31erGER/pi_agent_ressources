# SPEC.md — Active Technical Specification & State Anchor

## 1. Human Requirement (Original Intent)
> Folder renames (e.g. `audio-notification` → `turn-notification`, 2026-12-30) orphan Pi sessions: Pi files sessions by the folder's exact absolute path and never changes a session's recorded `cwd`, so after a rename `--continue` can't find them. Hand `mv` also risks breaking dependencies that depend on the folder name/location. I want one reliable, robust, performant, sleek way to rename **any folder** — top-level project folders *and* nested folders inside projects (e.g. `src/legacy` → `src/modern`) — without losing sessions or breaking things, and without being forced to sit exactly one folder up. This is a folder tool, not a project-only tool.

## 2. Design (agreed 2026-12-30, not yet implemented)
Hybrid: **agent audits (judgment) → deterministic script executes (mechanics) → agent verifies.** Neither half alone is sufficient: a script can't judge whether a name is part of behavior; an agent improvising the move is not safe or repeatable.

- **Audit (skill, read-only, first):** find every mention of the old name; classify each as *live path reference* (update), *live behavior* (import, env var, hardcoded location, fixture — stop, refactor first), or *historical/external* (leave alone). For nested folders, also check relative imports/paths (`../legacy/…`) inside the owning project. Scope = owning project (nearest ancestor with `.pi/`, or the `projects/<name>` root) + global Pi config. Check: destination exists? parent of destination exists? cross-parent move? inside a git worktree (prefer `git mv`)? any running session inside the source subtree? Verdicts: safe mechanically / move + update references / refactor first.
- **Command:** `/rename-folder <source> <destination>` — both paths, relative to cwd or absolute. Sibling, nested, and cross-parent forms all supported. The only location rule: the invoking session must be *outside* the source subtree (anywhere else is fine). Renaming a live session's own cwd in place is impossible in Pi — header `cwd` is immutable.
- **Script (deterministic):** dry-run preview first; on apply — verbatim timestamped backup → move (prefer `git mv` inside a worktree, else `mv`) → remap sessions whose header `cwd` is exactly the source or under `source/` (move file to new encoded session dir, rewrite header `cwd` + `parentSession` prefix only, preserve filename/ID/mtime, delete source only after destination header re-validates) → report. Sessions for ancestor folders are untouched. Reads only the first line to classify sessions (streaming copy; no full-file rewrite of transcripts).
- **Slash command (thin wrapper):** extension-registered (not a prompt template); resolves args to absolute paths, shows audit preview, confirms, runs the script, reports. No rename logic inside.
- **Verify (agent):** old name absent from live files; extensions load; `pi --continue` / `/resume` in the new folder finds the sessions. On failure: stop, restore from backup, report.

## 3. Origin / Prior Art
- The motivating incident: `audio-notification` → `turn-notification` (2026-12-30) via hand `mv`; bash wedged for the rest of the session; sessions orphaned.
- A one-off prototype `.pi/migrate-sessions.mjs` exists in the `turn-notification` project (header-rewrite logic, backup, mtime preservation). It is a starting point for the general script, **not** the finished tool — it is hardcoded to that one rename, has not been run, and must be generalized (args, subdirs, all session dirs, dry-run default).
- Pi behavior verified from source: `getDefaultSessionDirPath` encodes cwd (`--<path>--`); `sessionCwdMatches` matches `--continue` against header `cwd`; session docs state the recorded cwd never changes and missing-cwd opens offer Continue (not persisted) / Fork / Cancel.

## 4. Status & Next Steps
- [x] Scaffold project folder + docs (2026-12-30).
- [x] Handover pack prepared (`.pi/HANDOVER.md`) so a fresh session can start cold on the word "start".
- [x] Implementation plan (`.pi/PLAN.md`, 2026-12-30) — approved via confirmation dialog.
- [x] Built + tested 2026-12-30: script `~/.pi/agent/extensions/rename-folder/rename-folder.mjs` (8/8 `node:test` tests pass), audit skill `rename-folder-audit`, extension `/rename-folder` (jiti-verified), dummy-project nested end-to-end passed.
- [ ] Step 7 (gated, needs fresh explicit go-ahead): migrate the real `audio-notification` sessions to `turn-notification` from a session outside `turn-notification/`; verify `pi --continue`.
- [ ] (Optional, later) upstream Pi feature request: `pi sessions remap` / persisted Continue choice.

## 5. Pitfalls (learned 2026-12-30)
- **Renaming a live session's cwd wedges its shell.** The harness caches the old cwd string; after the `audio-notification` → `turn-notification` `mv`, every `bash` call was refused for the rest of the session. All future work must start in a fresh session in a valid directory, and renames must never target a folder containing a running session.
- **`.pi/PLAN.md` is a scaffold stub, not an implementation plan** (labeled as such in the file). Do not execute it; the real plan replaces it via the `plan` skill.
- **A bare file move does not reattach sessions** — `--continue` matches the header `cwd`, so the header rewrite is mandatory, not cosmetic.
- **Prompt-template slash commands are just text** sent to the agent; only an extension-registered command can execute the script deterministically.
- **The motivating incident was the easy case** (auto-discovered extension, no live path references). Do not generalize from it: the audit exists precisely because other folders will have live-behavior dependencies.

## 6. Handover
- Entry point for a new session: **`.pi/HANDOVER.md`** — read order, agreed design, negative knowledge, open decisions, and the execution contract for the word "start".