# PLAN.md — Active Technical Implementation Plan & State Anchor
> Created: 2026-12-30 11:38 · Baseline: `.pi/baseline/2026-12-30_1138/` · Git: none (project dir is state-only; `~/.pi/agent` is a repo but out of scope) · Status: complete (Steps 1–7 done) · Last verified: 2026-12-30 11:57
> After a compaction or in a new session: read this file and `tail -n 60 .pi/LOG.md` before doing anything else.
> Supersedes: `.pi/archive/PLAN_2026-12-30_1130.md` (scaffold stub, superseded; 0/0 steps — it was explicitly not an implementation plan) — Delta: first real implementation plan for the agreed hybrid audit → script → verify design.

## 1. Human Requirement (Original Intent)
> Renaming any folder (top-level project or nested folder inside a project) orphans Pi sessions and can break name-dependent behavior. I want one reliable way to rename a folder without losing sessions or breaking things — from any session outside the folder being renamed — not a hand `mv`.

## 2. Technical Architecture & Data Flow
- **Core Mechanism:** An audit skill judges name-dependence (read-only); a deterministic Node script performs backup → move → header-only session remap → verify-before-delete; a thin extension slash command is the button that resolves args, confirms, and runs the script.
- **Data / Control Flow:** `/rename-folder <source> <destination>` → extension resolves to absolute paths + confirmation → `node ~/.pi/agent/tools/rename-folder.mjs <src> <dst> [--dry-run|--apply]` (dry-run is the default) → script backs up, moves (`git mv` only when source is inside a worktree and `git` is available, else `mv`), remaps sessions, reports → agent verifies (old name absent from live files, extension loads, `pi --continue` finds sessions).
- **Reuse & Conventions:** Generalize, do not copy blindly, `~/.pi/agent/projects/turn-notification/.pi/migrate-sessions.mjs` (100 lines, hardcoded, never run). Its encoding (`--<cwd with / and : → ->`), first-line-only header parse, `parentSession` prefix rewrite, verbatim backup, re-validate-before-delete, and mtime preservation were verified against Pi source `dist/core/session-manager.js:293` (`getDefaultSessionDirPath`) and `:446` (`sessionCwdMatches`). Tests use Node's built-in `node:test` — no new dependencies. Extensions are plain `.ts` auto-discovered in `~/.pi/agent/extensions/` (see `reload-resources.ts`); skills are `SKILL.md` folders in `~/.pi/agent/skills/`.
- **Acceptance Criteria:**
  1. Dry-run changes nothing on disk and previews move + affected sessions.
  2. Apply preserves session filename/ID/mtime, rewrites only header `cwd` + `parentSession` prefix, never transcript bodies; ancestor sessions untouched; source session file deleted only after destination header re-validates.
  3. Refusals: destination exists, destination parent missing, source missing, source == destination, source inside destination, destination inside source.
  4. Dummy-project end-to-end (nested rename, temp `PI_CODING_AGENT_DIR`) passes before any real session is touched.
  5. `/rename-folder` loads as an extension and executes the script; it contains no rename logic.

## 3. Surgical File Map (Strict Scope Boundary)
- `~/.pi/agent/tools/rename-folder.mjs` (NEW) — CLI + pure helpers: `encodeSessionDir`, `resolveArgs`, `guardPaths`, `findAffectedSessions`, `remapSession`, `moveFolder`, `main`. Deterministic mechanics only.
- `~/.pi/agent/tools/rename-folder.test.mjs` (NEW) — `node:test` suite against fixture `.jsonl` files in a temp agent dir (temp `PI_CODING_AGENT_DIR`).
- `~/.pi/agent/skills/rename-folder-audit/SKILL.md` (NEW) — read-only audit: mention classification (live-path / live-behavior / historical), nested relative-import checks, risk signals, verdicts.
- `~/.pi/agent/extensions/rename-folder.ts` (NEW) — thin `pi.registerCommand("rename-folder", …)` wrapper: arg resolution, dry-run preview, confirmation, `execFile` script run, report. No rename logic.
- `.pi/PROJECT_MAP.md` (edit) — rename `rename-project` → `rename-folder`, final paths/command name, verification commands.
- `.pi/SPEC.md` (edit) — status/paths updated as work lands.
- `.pi/LOG.md` (append only) — PLAN/DECISION/STEP entries.
- Do NOT modify: `~/.pi/agent/projects/turn-notification/.pi/migrate-sessions.mjs` (prototype stays as evidence), `~/.pi/agent/install/`, Pi core, any existing project except the final gated real migration (Step 7).

## 4. Atomic Execution Checklist
> Bookkeeping: baseline snapshot is the single source of truth; boxes mirror it. Tick only when the change is on disk AND its verification passed. New files are verified with `ls` + their test/load command.
- [x] **Step 1:** Write `rename-folder.test.mjs` first (TDD, red): fixture `.jsonl` tests for encode, header rewrite (exact + subdir `source/`), ancestor untouched, backup-before-delete, verify-before-delete (corrupt destination keeps source), dry-run no-op, idempotency, path guards. Verification: `node --test ~/.pi/agent/tools/rename-folder.test.mjs` → fails (script missing) as expected.
- [x] **Step 2:** Implement `rename-folder.mjs` until Step 1 passes: arg resolution (relative to cwd or absolute, `path.resolve`), guards, dry-run default (apply requires explicit `--apply`), timestamped verbatim backup under the agent dir, `mv` (or `git mv` inside a worktree — detection only, read-only `git rev-parse` check; never `git` writes except the single `git mv`), streaming first-line read, header rewrite, re-validate, mtime preservation. Verification: `node --test ~/.pi/agent/tools/rename-folder.test.mjs` → all pass; `node ~/.pi/agent/tools/rename-folder.mjs --help` exits 0.
- [x] **Step 3:** Write the `rename-folder-audit` skill (read-only checklist + verdicts per §2). Verification: `ls ~/.pi/agent/skills/rename-folder-audit/SKILL.md` and frontmatter name/description parse (grep).
- [x] **Step 4:** Write thin extension `rename-folder.ts` (`/rename-folder <source> <destination>`). Verification: extension loads via jiti/loader check used by other extensions (no syntax/type errors); script path constant points at Step 2 file.
- [x] **Step 5:** Dummy-project end-to-end in a temp agent dir: nested rename `dummy/src/legacy` → `dummy/src/modern` with fixture sessions for the subfolder and its parent; assert parent session untouched, subfolder header remapped, backup exists, dry-run first. Verification: test run + manual fixture inspection script output.
- [x] **Step 6:** Update `.pi/PROJECT_MAP.md` + `.pi/SPEC.md` (paths, command, status), then — as the **very last action of this session** — plain `mv` this project folder `rename-project` → `rename-folder` (state-only; bash will wedge after this, so log first, then move, then verify with `read` only). A fresh session in `rename-folder/` continues from Step 7.
- [x] **Step 7:** Migrate the real `audio-notification` sessions to `turn-notification` from a session outside `turn-notification/`. Folder was already hand-moved, so added `--sessions-only` to `rename-folder.mjs` (TDD, 12 tests) and ran dry-run → `--apply`: 3 migrated, 0 skipped, backup `.rename-folder-2026-12-30T10-56-32-402Z`. Verified `pi --continue` in `turn-notification/` resumed the most recent migrated session. Extension untouched.

## 5. Negative Knowledge (Guardrails & Taboos)
- **Do NOT touch:** Pi install tree, session transcript bodies/system-message `cwd`, prototype `migrate-sessions.mjs`, other projects' archives, `projects/` itself.
- **Known Pitfalls / Failed Approaches:** Renaming a live session's own cwd wedges its shell (observed 2026-12-30) — hence Step 6 is last and Step 7 needs a fresh outside session. Hand `mv` orphans sessions (header `cwd` is immutable in Pi). Prompt-template slash commands are just text — only an extension can execute the script. Live-session detection cannot be made reliable; the outside-the-source rule + audit warning is the enforcement. A bare file move does not reattach sessions.
- **Deviations from handover defaults (decided by research, confirmable in dialog):** command/script/skill named `rename-folder` (not `rename-project`) to match the folder-level scope; script lives in `~/.pi/agent/tools/` (new dir); apply requires explicit `--apply` instead of relying on "dry-run is default" alone.

## 6. Next Immediate Action
- Plan complete. No further action. Future renames: `/rename-folder <source> <destination>` from outside the source; already-moved folders: `node ~/.pi/agent/extensions/rename-folder/rename-folder.mjs <old> <new> --sessions-only [--apply]`.
- Post-plan (2026-12-30): engine moved from `~/.pi/agent/tools/` to `~/.pi/agent/extensions/rename-folder/` (Pi warns on any non-fd/rg file in `tools/` at startup; extensions auto-load only `.ts`/`.js`, so `.mjs` there is inert). Extension SCRIPT path updated; 12/12 tests still pass.