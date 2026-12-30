# HANDOVER — start here in a new session

> ⚠️ **FIRST ACTION (before anything else): ensure this project folder is
> `rename-folder`**, not `rename-project` (user request, 2026-12-30; not
> done in the old session because its bash was wedged). If the user already
> renamed it themselves, skip the `mv` and only update the docs. Otherwise
> it is a plain `mv` of a state-only folder — no code, no sessions, nothing
> running inside it. After the move, update the project-name/path mentions
> in `.pi/PROJECT_MAP.md`, `.pi/SPEC.md`, `.pi/PLAN.md`, and this file, and
> log it in `.pi/LOG.md`.

> Project: `rename-project` (→ `rename-folder`, pending) at `~/.pi/agent/projects/rename-project/`
> Status (2026-12-30): **design agreed, scaffolded, zero code written.**
> The user will say **"start"**. That means: plan the implementation first
> (plan skill), get confirmation, then build. Do NOT start coding on "start"
> alone — the plan + confirmation dialog come first.

## Read order (in this order, before doing anything)

1. This file.
2. `.pi/SPEC.md` — requirement + agreed design + pitfalls.
3. `.pi/PROJECT_MAP.md` — vocabulary → technical mapping, rules.
4. `.pi/PLAN.md` — scaffold stub only. ⚠️ It is NOT the implementation plan
   and must not be executed. The real plan replaces it.
5. `tail -n 60 .pi/LOG.md`.
6. Prior art: `~/.pi/agent/projects/turn-notification/.pi/migrate-sessions.mjs`
   (hardcoded one-off prototype, never run — generalize it, don't copy blindly)
   and the `turn-notification` project's `.pi/SPEC.md` / `PROJECT_MAP.md`.

## Environment warning

The previous session's `bash` is **wedged**: its cwd was
`~/.pi/agent/projects/audio-notification`, renamed mid-session to
`turn-notification`, and the harness refuses every bash call. A fresh
session started in `rename-project/` (or `turn-notification/`) has a working
shell. First action in the new session: verify `pwd` / `ls` works before
trusting any shell-based step.

## The problem, in one paragraph

Pi files each session under `~/.pi/agent/sessions/--<encoded-cwd>--/` and
matches `pi --continue` against the session header's (first line) `cwd`,
which Pi **never changes**. Renaming a folder therefore orphans its sessions
(they still exist, Pi just looks under the new name). A hand `mv` also risks
breaking things that depend on the folder's name or location. The tool must
rename **any folder** — top-level projects and nested folders inside
projects — safely, and the invoking session must be **outside** the source
subtree (anywhere else is fine; "exactly one folder up" is NOT a rule).
Renaming a live session's own cwd in place is impossible in Pi.

## Agreed design (do not relitigate without user approval)

Hybrid, three parts, in this order:

1. **Audit (skill, read-only first).** Find every mention of the old name;
   classify: *live path reference* (update) / *live behavior* (import, env
   var, hardcoded location, fixture → stop, refactor first) /
   *historical/external* (leave alone). Nested folders: also check relative
   imports/paths (`../legacy/…`). Scope = owning project (nearest ancestor
   with `.pi/`, or the `projects/<name>` root) + global Pi config. Check:
   destination exists? destination parent exists? cross-parent move?
   git worktree (prefer `git mv`)? running session inside the source?
   Verdicts: safe mechanically / move + update references / refactor first.
2. **Script (deterministic, the hands).** Dry-run preview is default; on
   apply: verbatim timestamped backup → move (`git mv` in a worktree, else
   `mv`) → remap sessions whose header `cwd` is exactly the source or under
   `source/` (move file to the new encoded session dir, rewrite header
   `cwd` + `parentSession` path prefix ONLY, preserve filename/ID/mtime,
   delete source only after destination header re-validates) → report.
   Ancestor folders' sessions are untouched. Stream the copy; never rewrite
   transcript bodies or system-message `cwd` (history stays truthful).
3. **Slash command (thin button).** Extension-registered `/rename-project
   <source> <destination>` (both paths, relative to cwd or absolute).
   Resolves args to absolute paths, shows audit preview, confirms, runs the
   script, reports. Contains no rename logic.

Verify afterwards: old name absent from live files, extensions load,
`pi --continue` / `/resume` in the new folder finds the sessions. On
failure: stop, restore from backup, report — never improvise.

## Negative knowledge — rejected approaches (do not resurrect)

- Hand `mv` of project folders (the original incident).
- Deterministic-only (no audit): cannot judge name-as-behavior dependencies.
- Skill-only or prompt-template slash command: both are just text sent to
  the agent; no guarantee of backup/verify. The button must execute the script.
- Pi's Continue/Fork prompts as "the solution": Continue is not persisted;
  Fork duplicates the session under a new ID. Neither reassigns.
- One global flat `sessionDir`: still header-cwd filtered for `--continue`;
  mixes all projects. Not adopted.
- Rewriting transcript bodies / system-message `cwd` during remap.
- Touching `~/.pi/agent/install/`, Pi core, or other projects' archives.
- Renaming a parent like `projects/` as a routine operation — separate,
  higher-risk operation requiring explicit user approval.

## Open decisions for the implementation plan (resolve by research, then confirm)

- Exact locations: script (`~/.pi/agent/tools/`?), skill
  (`~/.pi/agent/skills/`?), extension file name. Check existing layouts first.
- CLI flags / dry-run default; `git mv` detection; live-session detection
  limits (cannot be fully reliable — the rule + audit warning is the
  enforcement, not a detector).
- Whether to dogfood the finished tool by renaming this project folder
  `rename-project` → `rename-folder` (user decision, pending).

## Execution contract on "start"

0. **Ensure the project folder is `rename-folder`** (rename it if the user
   hasn't already; if they have, just update the docs' name/path mentions),
   as flagged at the top of this file. This is the tool's own first
   (dogfooding) rename — but it is a plain `mv`, not a tool run, since the
   tool doesn't exist yet.
1. Load the `plan` skill. Research (session-manager source, extension
   registration, skill layout, prototype script). Write the real
   implementation plan replacing `.pi/PLAN.md` (file scope, design, TDD
   checklist, risks). Call `confirm_plan` exactly once at handoff.
2. On approval: TDD — fixture `.jsonl` tests in a temp agent dir first
   (header rewrite, subdir remap, backup, verify-before-delete, dry-run,
   idempotency), then script, then skill, then slash command. Test on a
   **dummy project** end-to-end before touching real sessions.
3. Only after dummy tests pass: migrate the real `audio-notification`
   sessions (they still live in the old encoded session dir) and verify
   `pi --continue` in `turn-notification/`.
4. Update `.pi/SPEC.md`, `.pi/PROJECT_MAP.md`, `.pi/LOG.md` as work lands.
   Global rules still apply: read-only git only, no `rm -r`, no overwriting
   files outside scope, final answers start with an abstract and end with
   the issues/next-steps sections.