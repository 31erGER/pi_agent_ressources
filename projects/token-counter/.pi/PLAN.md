# PLAN.md — Active Technical Implementation Plan & State Anchor
> Created: 2026-11-24 16:49 · Baseline: `.pi/baseline/2026-11-24_1649/` · Git: none · Status: active · Last verified: 2026-11-24 17:52
> After a compaction or in a new session: read this file and `tail -n 60 .pi/LOG.md` before doing anything else.
> Supersedes: `.pi/archive/PLAN_2026-11-16_1951.md` (completed; verified progress 4/4 steps) — Delta: new feature: Paperclip (orchestrator) pi-token usage shown as a second `(paperclip)` footer segment; ledger machinery unchanged.

## 1. Human Requirement (Original Intent)
The global footer counter must also include tokens spent through pi instances spawned by
Paperclip (orchestration platform at `/home/julian/projects/internal/paperclip/`, local server
`127.0.0.1:3100`). Those instances run with `--no-extensions` and an ephemeral per-run
`PI_CODING_AGENT_DIR` (tmpdir, destroyed after the run), so they never write to
`~/.pi/agent/token-ledger.jsonl`. Capture = read Paperclip's own usage data via its HTTP API
(already verified live) and display it as a separate `(paperclip)` footer segment. Scope:
**pi adapters only**. Must stay robust when the user changes Paperclip (folder move, port
change, server stopped, auth-mode change, API-shape change): every failure mode degrades
gracefully — the `(global)` segment and pi itself must never be affected.

## 2. Technical Architecture & Data Flow
- **Core Mechanism:** display-only poller in tui mode. NO new ledger lines: Paperclip's DB is
  the source of truth; snapshot lines in the ledger would drift and double-count. The existing
  5 s ledger tick additionally runs a paperclip poll when its configured interval (default
  30 s) is due; `paperclip.json` is re-read on every poll (self-healing: moving/reconfiguring
  Paperclip needs no pi restart).
- **Data / Control Flow (paperclip poll):** `GET /api/companies` → per company:
  `GET /companies/:id/agents` (build set of non-pi `agentId`s = rows with string
  `adapterType` NOT starting with `pi`) + `GET /companies/:id/costs/by-agent?period=all`
  → sum `inputTokens`/`outputTokens` of rows whose `agentId` is **not** in the non-pi set
  (orphan rows of deleted agents MUST count — verified live: 2 of 3 rows are orphans)
  → `{ ok:true, input, output }`. Agents-endpoint failure (5xx): continue with empty
  non-pi set (count all, log). Bounds: ≤100 companies, ≤10 000 rows.
- **Semantics match (verified):** for pi, `cost_events.inputTokens` is *exclusive input*
  (cache reads excluded — comment at `server/src/services/costs.ts:20-24`), same contract as
  the ledger's `usage.input`. Do NOT add `cachedInputTokens`. Range param is `period=all`
  (all-time); the default range is current-UTC-month and silently undercounts.
- **Failure classification (footer shows dim `paperclip:<reason>`):**
  network error / abort (timeout, default 5 s via AbortController) → `offline`;
  HTTP 401/403 → `auth` (optional config `token` sends `Authorization: Bearer <token>`);
  other HTTP status → `api<status>`; non-JSON / wrong shape (e.g. by-agent not an array,
  or rows lacking both token fields) → `parse`; config file present but invalid
  (non-JSON / non-object) → `config`. Missing config file is NOT an error (defaults apply).
  Per-field validation: a bad value for one field falls back to that field's default.
- **Footer text:** `Σ↑… Σ↓… (global)` + (when paperclip enabled) ` · Σ↑… Σ↓… (paperclip)`
  on success, or ` · paperclip:<reason>` on failure; `enabled:false` (or invalid config) →
  no segment at all. One status line, existing `applyStatus`/generation machinery unchanged
  except the text. `console.error` only on reason TRANSITIONS (no per-poll spam).
- **Reuse & Conventions:** helper module in `extensions/token-counter-ledger/` (subdir
  WITHOUT `index.ts` — pi discovery skips it, proven by `ledger.ts`); reuses
  `formatTokens`, `applyStatus`, the 5 s interval and the in-flight/pending coalescing
  pattern of `scanNow`; tests follow the hermetic style of `test/token-ledger.test.ts`
  (`node:test`, mkdtemp agent dir, fake `pi` object); config path overridable via env
  `PI_TOKEN_COUNTER_PAPERCLIP_CONFIG` (test seam + user flexibility).
- **Live ground truth (2026-11-24, loopback, `local_trusted`, no auth):** 2 companies;
  paperclip pi total 3,683,617↑ / 76,271↓ (Quantinvest 3,671,619↑/75,762↓; 2nd company
  11,998↑/509↓); all 9 agents `adapterType:"pi_local"`.
- **Acceptance Criteria:**
  1. `node --test test/` green: new paperclip suites (config: default / partial override /
     invalid JSON / non-object / per-field fallback; fetch: 2-company sum, non-pi exclusion,
     orphan inclusion, agents-500→count-all, offline, auth 401, parse, api-status, timeout;
     wiring: footer contains paperclip segment from local mock server, server down →
     `paperclip:offline` with global part intact, config edit between polls self-heals,
     `session_shutdown` leaves no open handles).
  2. Existing 15 ledger tests stay green (regression).
  3. Live smoke: `fetchPaperclipTotals` from node returns `ok:true` with the
     ≥ 3,683,617↑ / 76,271↓ class of totals (grows with live runs).
  4. User E2E: restart pi → footer shows both segments; stop paperclip → segment
     `paperclip:offline`, global unchanged; start paperclip → recovers within one poll.

## 3. Surgical File Map (Strict Scope Boundary)
> Snapshot note: the modified target file lives OUTSIDE the project root; mapping:
> `token-counter.ts` (baseline) = `/home/julian/.pi/agent/extensions/token-counter.ts`.

- `test/paperclip.test.ts` (**NEW**, project root `/home/julian/.pi/agent/projects/token-counter/`):
  `node:test` + `node:assert/strict`; suites:
  - `config`: missing file → DEFAULT_CONFIG; valid partial override; invalid JSON →
    `{config:null,invalid:true}`; non-object JSON → invalid; bad `baseUrl` value → field
    default; `pollMs` clamped to [10 000, 3 600 000]; `token` null vs string.
  - `fetch` (real `node:http` mock server on 127.0.0.1:0): two companies, sum across
    companies; non-pi agent rows excluded via agents list; orphan rows (agentId absent
    from agents list) included; agents endpoint 500 → count all; connection refused →
    `offline`; 401 → `auth`; non-JSON body → `parse`; 500 → `api500`; slow server →
    `offline` (abort); row missing token fields skipped, all-rows-missing → `parse`.
  - `wiring` (fake `pi` + mock server + temp config via `PI_TOKEN_COUNTER_PAPERCLIP_CONFIG`):
    tui `session_start` → footer text contains `(paperclip)` segment with formatted numbers
    after first poll; server killed → next poll shows `paperclip:offline`, `(global)` part
    unchanged; config rewritten to good URL between polls → recovers; `session_shutdown`
    clears timer (test process can exit).
- `/home/julian/.pi/agent/extensions/token-counter-ledger/paperclip.ts` (**NEW**, ~200 lines,
  helper module, NOT an extension): types `PaperclipConfig` / `PaperclipResult`;
  `DEFAULT_CONFIG = { baseUrl:"http://127.0.0.1:3100", pollMs:30000, timeoutMs:5000,
  token:null, enabled:true }`; `configPath()` (env override); `loadPaperclipConfig():
  { config: PaperclipConfig | null; invalid: boolean }` (fresh fs read, per-field
  validation); `fetchPaperclipTotals(cfg): Promise<PaperclipResult>` (global `fetch` +
  AbortController, defensive parsing, failure classification per §2, bounded walks).
- `/home/julian/.pi/agent/extensions/token-counter-ledger/paperclip.json` (**NEW**,
  user-editable, the ONE place to change when paperclip moves):
  `{"baseUrl":"http://127.0.0.1:3100","pollMs":30000,"timeoutMs":5000,"token":null,"enabled":true}`
- `/home/julian/.pi/agent/extensions/token-counter.ts` (**MODIFY**, 184 → ~230 lines):
  - L35-36 (imports): add import of `./token-counter-ledger/paperclip.ts`.
  - L52-57 (state): add `paperclipLast: PaperclipResult | null`, `paperclipInFlight/Pending`
    (coalescing, same pattern as `scanInFlight`/`scanPending`), `paperclipDue = 0`.
  - L59-60 `statusText`: append the paperclip segment (ok → `Σ↑… Σ↓… (paperclip)`;
    failure → `paperclip:<reason>`; config disabled/invalid → nothing).
  - L79-99 (`scanNow` + interval): after the ledger rescan, `maybePollPaperclip()` —
    fresh config read; if enabled and due: coalesced fetch, `paperclipDue = now + pollMs`,
    update `paperclipLast`, `applyStatus()`. Entirely try/catch: paperclip failure must
    never break the ledger tick or throw into pi's event loop.
  - L144-160 `session_start`: `paperclipDue = 0` so the first poll runs immediately on
    tui start (shares the existing interval; no second timer).
  - L167-184 `session_shutdown`: reset paperclip state (shared interval already stops).
  - Header comment (L1-27): data sources = generation-time ledger + paperclip API
    (display-only, robustness notes).
- **NOT touched:** `ledger.ts`, `nuke-session.ts`, `stats.ts`, other extensions, pi dist,
  the Paperclip repo (zero changes on that side), `token-ledger.jsonl` contents.

## 4. Atomic Execution Checklist
> Bookkeeping: the baseline snapshot is the single source of truth; these boxes mirror it for humans. Tick a box only when `diff -u` against the snapshot shows the step's change (or the planned new file exists) AND its verification command passed. Then move `(CURRENT)` to the next open step, update section 6 and `Last verified:`, and append a log entry. Every failed attempt goes into `.pi/LOG.md`; lessons for the future also go into section 5.
- [x] **Step 1:** Write failing tests `test/paperclip.test.ts` (TDD red: config + fetch + wiring). Verified 2026-11-24 17:10: `node --test test/paperclip.test.ts` → exactly one failure, `ERR_MODULE_NOT_FOUND` for `paperclip.ts` (wiring red subsumed by the missing import). Post-red fix: wiring tests now use `makeAgentDir()` (hermetic `PI_CODING_AGENT_DIR`) so the global-part assertion is env-independent.
- [x] **Step 2:** Implement `extensions/token-counter-ledger/paperclip.ts` (TDD green for config+fetch). Verified 2026-11-24 17:32: config 8/8 + fetch 11/11 green, 5 wiring still red (missing footer segment — expected), process exits cleanly. Findings: (a) a failing wiring test left the extension's 5 s `setInterval` alive → `node --test` hung ("event loop already resolved") → all wiring tests now use try/finally shutdown + idempotent mock close; (b) test self-contradiction: `timeoutMs:-5` cannot be both "defaulted" (fallback test) and "clamped" (clamp test) → contract settled on clamp-for-finite-numbers, fallback test now uses `null`.
- [x] **Step 3:** Wire `extensions/token-counter.ts` (imports, state, `statusText` segment, tick hook, shutdown, header) + create `extensions/token-counter-ledger/paperclip.json`. Verified 2026-11-24 17:52: `node --test test/` → **41/41 green** in ~2 s (26 paperclip + 15 ledger regression); live smoke → `{ok:true, input:7195450, output:238757, companies:2}` (totals grew since the 16:49 recon baseline 3,683,617↑/76,271↓ — instance runs live, expected). Implementation note: live file had all state inside the factory closure (not module-level) — paperclip state lives in the closure too (fresh per extension() call, which also keeps the wiring tests isolated).
- [ ] **Step 4 (CURRENT):** Manual E2E (user): restart pi → footer shows both segments; `./paperclip-local.sh stop` → `paperclip:offline`, global unchanged; `./paperclip-local.sh start` → recovers within ~30 s. Verify: user confirms.

## 5. Negative Knowledge (Guardrails & Taboos)
- **Do NOT touch:** `ledger.ts`, Paperclip repo, other extensions, pi dist, `token-ledger.jsonl`.
- **Do NOT write paperclip totals into the ledger file** — paperclip's DB is the source of truth; snapshot lines would double-count on rescan and drift.
- **Range param is `period=all`** (`server/src/routes/costs.ts:43-48`): `allTime=true` is silently ignored → current-UTC-month default → undercount.
- **Orphan by-agent rows MUST count:** cost events of deleted agents carry `agentId` but `agentName:null`; exclude ONLY rows whose `agentId` is positively listed by `/agents` AND whose `adapterType` does not start with `pi`.
- **Do NOT add `cachedInputTokens`** — the ledger counts exclusive input (`usage.input`); pi receipts keep cache reads separate (`costs.ts:20-24`).
- **Paperclip path must never throw into pi's event handlers:** every call try/catch; a failure only changes the dim footer segment; log only on reason transitions.
- **No `index.ts` may appear in `token-counter-ledger/`** (pi would load it as an extension).
- **A failing wiring test MUST not skip `session_shutdown`** (try/finally): the extension's 5 s interval otherwise keeps the event loop alive and `node --test` hangs with "Promise resolution is still pending but the event loop has already resolved".
- **Numeric config fields: finite out-of-range → clamp; wrong type → per-field default.** Don't write tests that expect both for the same value.
- **Run the test file at most once per command** (it takes ~21 s while wiring is red: 5 × 4 s waitFor timeouts) — never chain two runs in one pipeline.
- Carried over: no `tsc` in the tree (rely on `node --test` + explicit code); helper dir stays a non-extension subdir; ledger lines < 4096 B.

## 6. Next Immediate Action
- **Target File & Symbol:** none — code complete. Step 4 is user E2E.
- **Next Command (user):** restart pi → check footer shows `Σ↑… Σ↓… (global) · Σ↑… Σ↓… (paperclip)`; then `cd /home/julian/projects/internal/paperclip && ./paperclip-local.sh stop` → footer `paperclip:offline`, global part unchanged; `./paperclip-local.sh start` → segment recovers within ~30 s.
