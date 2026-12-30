# PLAN: Paperclip toast shows the human-readable agent name (no company)

> Scope guard: any file NOT listed in **Checklist** is out of scope.
> · Date: 2026-12-24 17:06
> · Status: completed · Last verified: 2026-12-24 17:19
> · Baseline snapshot: `.pi/baseline/2026-12-24_1706/`

## 1. Request & Goals
**User request (2026-12-24):** "paperclip seems to work as well btw but the agent and the firm prints their ID instead of their names. i dont need the company, just the name of the agent (the human readable one)."

**Goal:** In Paperclip-managed runs the toast must show the agent's **human-readable name**; the company is dropped entirely.

Acceptance:
1. Paperclip run, API reachable → toast: title `Paperclip`, body = agent name (e.g. "Julian's Coder").
2. Paperclip run, API unreachable/missing → fallback body `Agent <8-char ID>` (current behavior), no error, no block.
3. Plain TUI toasts ("Turn done" / dialog bodies / title from session name) and aborted-silence are unchanged.

## 2. Context & Assumptions
- **Runner env** (verified in `packages/paperclip-runner/src/configured-environment.ts`): `PAPERCLIP_AGENT_ID`, `PAPERCLIP_COMPANY_ID`, `PAPERCLIP_API_URL`, `PAPERCLIP_API_KEY` are injected; **no name env exists** (no `PAPERCLIP_AGENT_NAME`).
- **API** (verified in `server/src/routes/agents.ts` + `app.ts` mount): `GET {PAPERCLIP_API_URL}/api/agents/me` with `Authorization: Bearer {PAPERCLIP_API_KEY}`. `PAPERCLIP_API_URL` is a base **without** `/api` (test fixture: `http://127.0.0.1:PORT`). The response contains `name` in **every** key-scope variant (task_bridge view, low-trust self view, full detail).
- **Why fetch instead of a runner change:** injecting `PAPERCLIP_AGENT_NAME` in the runner would be the "real" fix but touches the Paperclip repo; the extension-side fetch is self-contained and works with today's runner. (Noted as future cleanup in SPEC.)
- Extension already runs in the user's Paperclip context (user saw the ID toast fire).
- Node ≥18 global `fetch` + `AbortSignal.timeout` available.

## 3. Design
**File: `/home/julian/.pi/agent/extensions/notify-on-settle.ts`** (only file)

1. New helper `paperclipAgentName(): Promise<string | null>`:
   - module-level `let agentNameCache: string | undefined` — **successes cached only** (process lifetime); failures retry on the next settle.
   - requires `PAPERCLIP_API_URL` + `PAPERCLIP_API_KEY`, else `null`.
   - `fetch(baseUrl.replace(/\/+$/, "") + "/api/agents/me", { headers: { Authorization: \`Bearer ${key}\` }, signal: AbortSignal.timeout(1500) })`.
   - `res.ok` + non-empty trimmed string `name` → cache + return; otherwise `null`; any throw → `null`.
2. Handler Paperclip branch: gate on **`PAPERCLIP_AGENT_ID` only** (company no longer used):
   ```ts
   if (process.env.PAPERCLIP_AGENT_ID) {
     void paperclipAgentName().then((name) =>
       toast("Paperclip", name ?? `Agent ${(process.env.PAPERCLIP_AGENT_ID ?? "").slice(0, 8)}`));
     return;
   }
   ```
   Fire-and-forget: the toast still never blocks Pi; the 1500 ms timeout caps the dead-API wait.
3. Header comment updated (Paperclip line: name via `/api/agents/me`, no company).

**Do not touch:** `stats.ts`, `confirmation-dialog.ts`, `plan-confirm.ts`, `settings.json`, `notification.wav`, `~/.pi/agent/install/`, Paperclip repo.

## 4. Checklist
- [x] **Step 1:** `notify-on-settle.ts`: `paperclipAgentName()` + new Paperclip branch (+ header comment). Verified: jiti "LOAD OK"; diff vs baseline = only planned lines.
- [x] **Step 2:** E2E with local mock API: `E2E-OK OK` (aborted silent; body = "Julian's Coder"; 1 API hit for 2 settles = cached; `Authorization: Bearer test-key`; path `/api/agents/me`), `E2E-DEAD OK` (fallback `Agent 12345678`), `E2E-TUI OK` ("Turn done" unchanged).
- [x] **Step 3:** Update `.pi/SPEC.md` + `.pi/PROJECT_MAP.md` (Paperclip body = agent name; company dropped; fetch design + runner-env future-cleanup note). Verified: `rg -n 'agents/me|agent name|human-readable name'` hits in both files (exit 0).

## 5. Risks / Open Questions
- **API key scope:** if a future key scope 403s `/agents/me`, the fallback (short ID) applies silently — acceptable for a toast.
- **Latency:** first Paperclip settle waits ≤1500 ms for the toast (not for Pi) when the API is slow; cached thereafter.
- **Name changes mid-run:** cached once per process — fine (a run outlives a rename practically never).
- **Open:** none — endpoint, auth, and response shape verified against server source.

## 6. Next Immediate Action
- **Status:** COMPLETED — all 3 steps verified (2026-12-24 17:19).
- **Follow-up (user):** `/reload` or restart Pi (both plain and Paperclip contexts) to pick up the new module; next Paperclip settle should toast the agent's name.
