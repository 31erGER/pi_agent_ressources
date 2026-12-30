
### 2026-12-24 17:11 · Step 1 · attempt 1 · OK (after 2 edit rewrites)
- Did: notify-on-settle.ts — paperclipAgentName() (GET /api/agents/me, Bearer, 1.5s cap, success-only cache) + Paperclip branch (gate on PAPERCLIP_AGENT_ID only, body = name ?? "Agent <8>", company dropped) + header comment.
- Note: first two edit calls failed — my oldText guesses didn't match the current file (handler had local vars + typed pi: ExtensionAPI); re-read the file, third call applied cleanly (atomic tool: nothing applied until all edits match).
- Command: jiti import → "LOAD OK"; diff -u vs .pi/baseline/2026-12-24_1706 → only planned lines.

### 2026-12-24 17:11 · Step 2 · attempt 1 · OK
- Command: single driver, 3 modes (ok/dead/tui) with a real local http mock of GET /api/agents/me + fake notify-send/ffplay shims → exit 0
- Result: E2E-OK (aborted silent; toast "NOTIFY -a Pi Paperclip Julian's Coder"; exactly 1 API hit across 2 settles = success-cache; Authorization "Bearer test-key"; path "/api/agents/me") · E2E-DEAD (port 1 → fallback "Agent 12345678") · E2E-TUI ("Turn done" unchanged).

### 2026-12-24 17:13 · Step 3 · attempt 1 · OK
- Did: SPEC.md (7 edits: §1 intent, §2 mechanism + decision 6, §3 file map, §4 Step 6 corrected + Step 7 added, §5 pitfalls incl. corrected extension-loads-in-paperclip observation, §6 status) + PROJECT_MAP.md (toast row rewritten).
- Command: rg -n 'agents/me|agent name|human-readable name' .pi/SPEC.md .pi/PROJECT_MAP.md → exit 0, hits in both files.
- Conclusion: plan Status: completed.

### 2026-12-30 · Rename · attempt 1 · OK
- Did: project renamed `audio-notification` → `turn-notification` (notification is audio + visual toast). `mv` of the project state dir only; identity updated in `PROJECT_MAP.md` (name + path) and `SPEC.md` §1 (path + rename note). Extension `~/.pi/agent/extensions/notify-on-settle.ts` deliberately NOT renamed (imported by confirmation-dialog.ts, plan-confirm.ts, full-confirmation-mode.ts). Archives and other projects' historical mentions left untouched.
- Note: post-`mv` `bash` verification failed — the shell session's cwd was the old path, so the harness refused all bash calls; verified via absolute-path `read` instead. Next session must start in the new dir.

### 2026-12-30 · Session migration prep · attempt 1 · PARTIAL (script only, not run)
- Did: wrote `.pi/migrate-sessions.mjs` (old→new encoded `~/.pi/agent/sessions/--…--/` dir, header `cwd` rewrite only + `parentSession` prefix fix, verbatim backup, mtime preserved, source deleted only after dest header re-validated). Verified against `session-manager.js`: `sessionCwdMatches` uses the header `cwd`, so a bare file move would not make `pi --continue` find them.
- Blocked: bash still wedged in this session (its cwd IS the old dir) — cannot enumerate/run the script here, and moving this live session's own file mid-run would break it. Run from a fresh session in `turn-notification/`: `node .pi/migrate-sessions.mjs --dry-run` then without `--dry-run`.

### 2026-12-30 13:25 · Settle toast rework · attempt 1 · OK
- Did: finished user's half-done edit in `extensions/notify-on-settle.ts` — settle now `toast("Turn done", "Session: " + (pi.getSessionName() ?? "Pi"))`; `toast(title, body)` made plain (removed `TOAST_TITLE` default and the blanket `"Session: " + body` prefix, which had broken the 1-arg settle call into `Session: undefined` and prefixed every dialog body); Paperclip + dialog callers untouched. Header comment + SPEC.md/PROJECT_MAP.md updated.
- Command: shimmed jiti E2E (notify-send/ffplay PATH shims) — settle named, settle unnamed, aborted silent, Paperclip fallback, dialog toast — ALL OK; jiti LOAD OK for notify-on-settle + 3 importing extensions.
