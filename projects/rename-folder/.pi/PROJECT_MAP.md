Project: **rename-folder** (the tool is folder-level, not project-only)
Project dir (state): `~/.pi/agent/projects/rename-folder/` (renamed from `rename-project` in Step 6, 2026-12-30)
Status: **built 2026-12-30** — script, audit skill, and extension implemented and tested; real `audio-notification` session migration is Step 7 (gated, not yet done).
Scope: **any folder** — top-level project folders under `projects/` *and* nested folders inside a project (e.g. `projects/myapp/src/legacy` → `projects/myapp/src/modern`). Nested renames are first-class.
Stack: deterministic Node script (mechanical rename + session remap) + thin Pi extension slash command (button only) + audit skill (pre-flight checklist). No build step; script run directly with `node`.

| Human term | Technical mapping |
|---|---|
| "Rename a project/folder" | `/rename-folder <source> <destination>` (slash command) or the script directly. Both args are paths, relative to cwd or absolute. Sibling rename is the common case; nested (`src/legacy` → `src/modern`) and cross-parent moves are supported, cross-parent flagged higher-risk. |
| "The script" (the hands) | `~/.pi/agent/extensions/rename-folder/rename-folder.mjs` — deterministic only: guards → dry-run preview (default) → verbatim timestamped backup → `git mv` in a worktree else `mv` → session header `cwd` rewrite → verify-before-delete. Tests: `~/.pi/agent/extensions/rename-folder/rename-folder.test.mjs` (`node:test`, temp `PI_CODING_AGENT_DIR`). Never edits code semantics. |
| "The audit" (the check) | Skill `rename-folder-audit` (`~/.pi/agent/skills/rename-folder-audit/SKILL.md`). Read-only pre-flight: finds every mention of the old name, classifies live-path / live-behavior / historical, checks live-session and risk signals. Verdicts: *safe mechanically* / *move + update references* / *refactor first (stop)*. Audit scope = the owning project (nearest ancestor with `.pi/`, or the `projects/<name>` root for a top-level rename) + global Pi config — never the whole machine. For nested folders it must also check relative imports/paths (`../legacy/…`) inside the owning project. |
| "The button" | `~/.pi/agent/extensions/rename-folder.ts` registering `/rename-folder`. Resolves args to absolute paths, refuses when this session sits inside the source, shows dry-run preview, asks confirmation, runs the script with `--apply`, reports result. Contains no rename logic. |
| "A session" | Pi session file under `~/.pi/agent/sessions/--<encoded-cwd>--/<timestamp>_<id>.jsonl`. Identity = header (first line) `cwd`, immutable in Pi. Remap = move file to the new encoded dir + rewrite header `cwd` only (plus `parentSession` prefix, via a second pass); transcript body untouched. |
| "The cwd" | The folder a session is sitting in. Renaming it is allowed only from a session/terminal **outside** the source subtree. Renaming a live session's own cwd in place is impossible in Pi (header immutable; harness caches the old path — observed 2026-12-30). |

## Rules (agreed 2026-12-30)
- No hand `mv` of project folders; renames go through audit → preview → confirm → script → verify.
- No session inside the source folder (or its subfolders) may be running during a rename.
- Dry-run preview is the default first step; apply only after explicit confirmation (`--apply`).
- Backup (verbatim, timestamped) before any move; source session files deleted only after destination header re-validates; mtimes preserved.
- Historical mentions (`.pi/archive/*`, other projects' old notes) are left untouched; only live references are updated.
- Renaming a parent (e.g. `projects/` itself) affects every child project + their sessions — audit must treat it as a separate, higher-risk operation.
- If the source is inside a git worktree, prefer `git mv` over a plain filesystem move (preserves rename detection); audit must flag this instead of silently using `mv`.

## Verification Commands
- All tests: `node --test ~/.pi/agent/extensions/rename-folder/rename-folder.test.mjs`
- Dry run: `node ~/.pi/agent/extensions/rename-folder/rename-folder.mjs <old> <new>`
- Help: `node ~/.pi/agent/extensions/rename-folder/rename-folder.mjs --help`
- Extension loads: jiti import of `~/.pi/agent/extensions/rename-folder.ts` + registerCommand stub (verified 2026-12-30)
- After a real rename: `rg -n '<old-name>'` in live files → expect 0; `pi --continue` in the new folder finds the sessions

## Out of scope / must not touch
- Pi install tree (`~/.pi/agent/install/`), Pi core behavior (header immutability is a Pi design constraint, not something to patch here).
- Session transcript bodies/system-message `cwd` — history stays truthful; only the identity header changes.
- Prototype `~/.pi/agent/projects/turn-notification/.pi/migrate-sessions.mjs` (generalized into the script; left as evidence).