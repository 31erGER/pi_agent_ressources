# LOG — token-counter project

### 2026-11-24 16:54 · PLAN
- Created .pi/PLAN.md (paperclip capture, option A: HTTP API poller, display-only, pi-only scope, 4 steps TDD). Previous plan archived as .pi/archive/PLAN_2026-11-16_1951.md (status: completed, 4/4 steps — step 4 user E2E confirmed 2026-11-24); old log archived as .pi/archive/LOG_2026-11-16_1951.md.
- Snapshot: .pi/baseline/2026-11-24_1649/ (token-counter.ts only — the sole file being modified).
- Live recon: API unauthenticated from loopback (local_trusted); by-agent?period=all → 3,683,617↑/76,271↓ across 2 companies; 2 of 3 rows orphan (deleted agents) → conservative pi-filter decided.

### 2026-11-24 17:10 · STEP 1 — test/paperclip.test.ts (TDD RED) — DONE
- New file test/paperclip.test.ts: 8 config tests, 11 fetch tests (node:http mock on 127.0.0.1:0, fault injection: 401/500/non-JSON/1.5s delay/dead port), 6 wiring tests (fake pi + status-capturing ctx + temp config via PI_TOKEN_COUNTER_PAPERCLIP_CONFIG).
- RED verified: single failure = ERR_MODULE_NOT_FOUND for extensions/token-counter-ledger/paperclip.ts (wiring red subsumed by missing import — expected TDD red).
- Post-red fix: all 6 wiring tests now call makeAgentDir() (fresh PI_CODING_AGENT_DIR) — without it the global-part assertion would depend on the real ledger totals.

### 2026-11-24 17:32 · STEP 2 — extensions/token-counter-ledger/paperclip.ts (TDD GREEN) — DONE
- Implemented per red-test contract: DEFAULT_CONFIG, configPath() (env PI_TOKEN_COUNTER_PAPERCLIP_CONFIG override), loadPaperclipConfig() (fresh read, per-field validation, clamp ranges), fetchPaperclipTotals() (per-request AbortController timeout, classification offline/auth/api/parse, conservative pi filter, orphan counting, agents-500 fail-open, bounded walks). ~230 lines.
- VERIFIED: config 8/8 + fetch 11/11 green; 5 wiring red (footer segment missing — expected); "enabled:false" wiring trivially green in red phase.
- DEBUG (user-reported command abort): my verify command ran the suite twice; underlying hang = failing wiring test skipped session_shutdown → extension's 5 s setInterval kept event loop alive → node --test hung. Fixed in tests: try/finally shutdown in all 6 wiring tests, idempotent mock close(); verified single test file now exits cleanly in ~21 s.
- TDD finding: my own tests contradicted (timeoutMs -5: "default" vs "clamp"). Contract settled: finite out-of-range → clamp; wrong type → default. Fixed fallback test (uses null).

### 2026-11-24 17:52 · STEP 3 — token-counter.ts wiring + paperclip.json — DONE
- token-counter.ts: header doc (second data source + robustness contract), paperclip import, 7 closure state vars, statusText paperclip segment (disabled→none, invalid→`paperclip:config`, !last→none, ok→`· Σ↑… Σ↓… (paperclip)`, fail→`· paperclip:<reason|api<status>>`), maybePollPaperclip() (fresh config read each call, due-gating, in-flight/pending coalescing, gen-staleness guard, transition-only console.error, all in try/catch), scanNow hook at top, session_start resets paperclipLast/paperclipDue, session_shutdown resets all 7 vars.
- Discovered: live file structure differs from pre-compaction summary (all state in factory closure, applyStatus via activeCtx, shutdown clears status explicitly) — re-read the file before editing and rewrote the edit set accordingly.
- New extensions/token-counter-ledger/paperclip.json with live defaults (baseUrl http://127.0.0.1:3100, pollMs 30000, timeoutMs 5000, token null, enabled true).
- VERIFIED: node --test test/ → 41/41 green (26 paperclip + 15 ledger regression) in ~2 s, clean exit; live smoke → {ok:true, input:7195450, output:238757, companies:2} — grew since 16:49 recon (3,683,617↑/76,271↓) because the instance runs live.
- Test hardening: makeAgentDir now creates sessions/ + discarded-sessions/ (matches ledger test file, exercises the real seed path).
