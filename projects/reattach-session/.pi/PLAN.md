# PLAN.md — Active Technical Implementation Plan & State Anchor
> Created: 2026-12-30 12:26 · Baseline: `.pi/baseline/2026-12-30_1226/` · Git: `~/.pi/agent` is a repo, project dir is state-only · Status: active (5/6 steps; prompt-arg commands done, live-session move gated) · Last verified: 2026-12-30 12:40
> After a compaction or in a new session: read this file and `tail -n 60 .pi/LOG.md` before doing anything else.

## ⚠️ REMINDER FOR THE NEW SESSION (user request, 2026-12-30)
> **The user wants to test `reattach-session` by moving THIS current session** — session `01a2c6aa-1e7a-77a9-be5d-769d7c4e3f5d` (“attach the adlc session to the according skill folder” + follow-ups), currently living in `sessions/--home-julian-.pi-agent--/`, cwd `~/.pi/agent` — **to this project folder** `~/.pi/agent/projects/reattach-session/`, so it can be resumed from here.
> Do NOT forget this when the tool is built: the first real test is reattaching this very session to `projects/reattach-session/`. It is a LIVE session, so it must only move via the deferred `/reattach-exit` path (move on `session_shutdown`), never mid-run. Until the tool exists, do not hand-move or copy it.

## 1. Human Requirement (Original Intent)
> Reattach Pi sessions to a different folder without copying or tinkering: resumable from the skill/project folder they belong to, for the current session, sessions not in the pwd, and sessions in the pwd. Flexible short prompt in, deterministic move out — modeled on `rename-folder`.

## 2. Technical Architecture & Data Flow
- **Core Mechanism:** Fuzzy skill resolves a short prompt → exactly one session + one existing destination folder → deterministic Node script dry-runs, then on `--apply` backs up verbatim, moves the single file into the target's encoded session dir with a header-only `cwd` rewrite (body streamed verbatim), re-validates before deleting the source, preserves mtimes → thin extension buttons for the resolved case (`/reattach-session`) and the live case (`/reattach-exit`, deferred to `session_shutdown`).
- **Data / Control Flow:** short prompt → skill (header scan of all `sessions/*/`; destination search in pi's skill roots, then `projects/*`, then pwd subdirs; ask on >1 candidate) → `node ~/.pi/agent/extensions/reattach-session/reattach-session.mjs <id|path> <abs-target> [--apply]` (dry-run default) → agent verifies (`SessionManager.list(target)`, source gone, backup exists).
- **Reuse & Conventions:** Mirror `rename-folder` (script + thin extension + skill, `node:test`, temp `PI_CODING_AGENT_DIR`). Pi encoding/header rules verified in `dist/core/session-manager.js` (`getDefaultSessionDirPath`). Nuke/token-counter safety: single file under `sessions/` (token ledger scans recursively; nuke uses `getSessionFile()`).
- **Acceptance Criteria:**
  1. Dry-run changes nothing on disk and previews source, destination, header diff.
  2. Apply preserves filename/ID/mtime, rewrites only header `cwd` (+ `parentSession` prefix into old dir), never transcript bodies; exactly one file exists afterwards.
  3. Guards: zero/multiple ID matches, destination missing, destination collision, already attached, live session file.
  4. Dummy end-to-end in a temp `PI_CODING_AGENT_DIR` passes before any real session is touched.
  5. `/reattach-session` loads as an extension and executes the script; it contains no move logic. `/reattach-exit` defers to shutdown.

## 3. Surgical File Map (Strict Scope Boundary)
- `~/.pi/agent/extensions/reattach-session/reattach-session.mjs` (NEW) — CLI + helpers: `encodeSessionDir`, `findById`, `guardTarget`, `remapSession`, `main`. Deterministic mechanics only.
- `~/.pi/agent/extensions/reattach-session/reattach-session.test.mjs` (NEW) — `node:test` suite, fixture `.jsonl` files in a temp agent dir.
- `~/.pi/agent/skills/reattach-session/SKILL.md` (NEW) — fuzzy resolution: session search by name/ID, destination search in pi's roots, disambiguation, dry-run → confirm → `--apply`.
- `~/.pi/agent/extensions/reattach-session.ts` (NEW) — thin `/reattach-session` + `/reattach-exit` (shutdown-deferred move). No move logic.
- `.pi/PROJECT_MAP.md`, `.pi/SPEC.md` (edit as work lands), `.pi/LOG.md` (append only).
- Do NOT modify: `rename-folder`, Pi install tree, any real session file before Step 5's gated test.

## 4. Atomic Execution Checklist
> Bookkeeping: baseline snapshot is the single source of truth; boxes mirror it. Tick only when the change is on disk AND its verification passed.
- [x] **Step 1 (TDD, red):** Write `reattach-session.test.mjs` first: find-by-ID (unique/zero/duplicate), header-only remap + `parentSession`, body verbatim, backup-before-delete, verify-before-delete, dry-run no-op, guards (missing dest, collision, already attached, live file), mtime preservation. Verification: `node --test …/reattach-session.test.mjs` → fails (script missing), as expected.
- [ ] **Step 2 (CURRENT):** Implement `reattach-session.mjs` until Step 1 passes: dry-run default, `--apply`, first-line header scan, streaming header-only rewrite, backup, verify-before-delete, mtimes. Verification: `node --test …` all pass; `--help` exits 0.
- [x] **Step 3:** Write the `reattach-session` skill (resolution order, roots, disambiguation, confirm gate). Verification: `ls` + frontmatter parses.
- [x] **Step 4:** Write thin extension `reattach-session.ts` (`/reattach-session`, `/reattach-exit` via `session_shutdown`). Verification: jiti import + registerCommand stub.
- [ ] **Step 5:** Dummy end-to-end in a temp `PI_CODING_AGENT_DIR` (session in `agent/` → `projects/dummy/`), dry-run then `--apply`, verify listing. **Dummy part DONE + verified 2026-12-30** (header cwd rewritten, body verbatim, source gone, backup present, 14/14 tests pass). Remaining, gated, explicit go-ahead — **reattach the current session `01a2c6aa…` to `projects/reattach-session/` via `/reattach-exit`** (see Reminder above).
- [x] **Step 6:** Prompt-as-argument slash commands (user request 2026-12-30): `/reattach-session <prompt>` and `/reattach-exit <prompt>` resolve fuzzy text in the extension — `parsePrompt` (live marker, path-like destination, session keywords), `findSessionCandidates` (header scan, ranked), `findDestinationCandidates` (roots in skill order) — `ctx.ui.select` on >1 candidate, then the existing dry-run → confirm → `--apply` flow; legacy `<id|path> <abs-target>` form keeps working. TDD: new `reattach-session-prompt.test.mjs` (jiti import, temp dirs) red first, then implement; update skill to point chat prompts at the same resolution. Verification: `node --test …/reattach-session-prompt.test.mjs` + existing 14 script tests + jiti load check.

## 5. Negative Knowledge (Guardrails & Taboos)
- Never copy a session file (token-counter double-count; nuke confusion). Move only.
- Never move the live session mid-run; deferred shutdown move only.
- Never let fuzzy text reach the script — resolved absolute paths only, dry-run + confirm first.
- Never rewrite transcript bodies; header only.
- No `--session-dir` / custom storage support in v1; destination must already exist.