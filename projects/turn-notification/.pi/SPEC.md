# SPEC.md — Active Technical Specification & State Anchor

## 1. Human Requirement (Original Intent)
> When my turn finishes and Pi is waiting for my next input, play a chime
> (`~/.pi/agent/notification/notification.wav` — user chose the existing .wav
> over converting to .mp3). It should run as a lightweight,
> fire-and-forget daemon (never block the agent), with a single global volume
> variable (0–100) at the top of the file. Project lives under
> `~/.pi/agent/projects/turn-notification/` (renamed from `audio-notification` 2026-12-30: notification is now audio + visual toast, not audio-only).
>
> **Addition (2026-12-24):** On settle, also show a **visual desktop toast**
> (freedesktop/`notify-send`) that identifies the context: plain Pi TUI →
> title "Turn done", body "Session: <session name>" if set via `/name`
> (fallback "Pi"); Paperclip-managed run → "Paperclip" + the agent's
> **human-readable name** (fetched from the Paperclip API, short ID as
> fallback; no company).
>
> **Refinement (2026-12-24):** dialog toasts keep their own title/body:
> risky-bash confirmation dialog → session-name title + "Command-Confirmation
> needed"; plan-confirmation dialog → session-name title + "Plan needs
> confirmation". Paperclip branch unaffected. (2026-12-30: the settle toast
> was reworked from title=session-name/body="Turn done" to
> title="Turn done"/body="Session: <session name>" — `toast()` is now a plain
> `toast(title, body)` with no defaults or prefixing.)

## 2. Technical Architecture & Data Flow
- **Core Mechanism:** A single-file Pi extension registers one notification-only
  handler on `agent_settled` — the event Pi fires only after a run has fully
  settled with no automatic retry/compaction/queued continuation remaining, i.e.
  exactly "waiting for user input again". The handler spawns `ffplay` as a
  detached, unref'd process (`stdio: "ignore"`) that plays the WAV at `-volume
  VOLUME` (ffplay's native 0–100 range). The handler returns immediately; the
  OS owns the player ("daemon" semantics: new process group, no handles held,
  survives Pi exit, no event-loop or TUI interference). The same handler then
  calls `toast(title, body)`: a second fire-and-forget `notify-send` spawn
  (same detached/unref pattern) → session D-Bus → Plasma toast. Settle:
  title = "Turn done", body = `Session: ${pi.getSessionName() ?? "Pi"}`;
  when `PAPERCLIP_AGENT_ID` is set, title =
  "Paperclip" and body = the agent's human-readable name, resolved by
  `paperclipAgentName()` via `GET {PAPERCLIP_API_URL}/api/agents/me` with
  `Authorization: Bearer {PAPERCLIP_API_KEY}` (1.5 s `AbortSignal` cap,
  successes cached for the process lifetime, failures retry next settle);
  fallback body = `Agent <8-char ID>`. Company is intentionally dropped.
  Toast is independent of `VOLUME` (own `TOAST` toggle). Bodies per
  scenario (2026-12-24, settle reworked 2026-12-30): settle → title "Turn done", body "Session: <session name>";
  risky-bash dialog → "Command-Confirmation needed" (call at the existing
  `ringBell()` spot in confirmation-dialog.ts); plan dialog → "Plan needs
  confirmation" (call in plan-confirm.ts `runPlanConfirmation`, after the TUI
  guard; title via new `setSessionTitle()` seam since a tool's ctx has no
  session name).
- **Data / Control Flow:**
  `Pi core (run settles) -> agent_settled event -> extension handler (guard: aborted?) -> spawn ffplay detached+unref -> daemon plays WAV -> exit; -> toast("Turn done", "Session: <session name>" | Paperclip branch) -> spawn notify-send detached+unref -> Plasma toast`
- **Decisions (final, approved by user):**
  1. Play the existing `notification.wav` directly — no mp3 conversion (user
     veto of the conversion default: "allright use the .wav").
  2. Skip playback when `aborted: true` (Escape) — no chime for own interruption.
  3. Kill a still-playing previous chime before spawning a new one (no overlap).
  4. `VOLUME` default: `100`.
  5. Toast on every non-aborted settle; title = session name (`/name`) with
     fallback "Pi"; fixed body line; `TOAST = true` toggle default on (2026-12-24).
  6. Paperclip agent **name** is resolved inside the extension from the
     Paperclip API (`GET /api/agents/me` — `name` is present in every
     key-scope response variant; `PAPERCLIP_API_URL` is a base **without**
     `/api`) because the runner env has no name variable (verified in
     `packages/paperclip-runner/src/configured-environment.ts`: only
     `PAPERCLIP_AGENT_ID`/`PAPERCLIP_COMPANY_ID`). Future cleanup option
     (Paperclip repo): inject `PAPERCLIP_AGENT_NAME` in the runner instead
     (2026-12-24, user approved the API-fetch approach for now).
- **Acceptance Criteria:**
  1. After any completed agent run (no pending continuation), the MP3 starts
     playing within ~100 ms of the settle; nothing in the TUI output is polluted
     by player logs.
  2. `VOLUME = 0` (or missing file / missing ffplay) → silent no-op, no error.
  3. Escaped/aborted runs produce no sound.
  4. Two rapid successive turns → second chime starts when the first is still
     playing, without overlap and without blocking Pi (input accepted instantly).
  5. Pi process exit leaves the chime running to completion (daemon behavior),
     and no zombie/leaked handle: `unref()` + `stdio: "ignore"`.
  6. Module loads cleanly via Pi's jiti runtime (no syntax/import errors) in a
     fresh Pi session.

## 3. Surgical File Map (Strict Scope Boundary)
- `~/.pi/agent/extensions/notify-on-settle.ts` (done, ~120 lines: `VOLUME`/`TOAST` globals, `WAV_PATH`, daemon `chime()` + `toast()` spawners, exported `paperclipAgentName()` (API name resolution + success-only cache), `agent_settled` handler in default-export factory. **Note:** the old `~/.pi/projects/audio-notification/` path no longer exists; the file lives only in the global auto-discovery dir `~/.pi/agent/extensions/`)- `~/.pi/agent/settings.json` (CLEANED 2026-12-24: stale `extensions` entry — dead `/home/julian/.pi/projects/audio-notification/notify-on-settle.ts` path — removed; key deleted, default `[]` restored; all other keys verified byte-identical; loading always relied on `~/.pi/agent/extensions/` auto-discovery)
- `~/.pi/agent/notification/notification.wav` (pre-existing 562 KB asset; referenced by absolute path, unmodified)

## 4. Atomic Execution Checklist
- [x] **Step 0 (done):** Recon + scaffold: `.pi/PROJECT_MAP.md` created; event contract verified in `dist/core/extensions/types.d.ts` (`AgentSettledEvent { aborted }`, `pi.on("agent_settled", handler)` notification-only); player verified (`ffplay` present, PulseAudio active).
- [x] **Step 1 (done):** Write `notify-on-settle.ts` per §2 (guards: `aborted`, `VOLUME <= 0`, `existsSync`, spawn `{ detached: true, stdio: "ignore" }`, `unref()`, kill-previous) — verified: loaded via Pi's own jiti 2.7.0, `typeof m.default === "function"`, zero stderr.
- [x] **Step 2 (done):** Register in `~/.pi/agent/settings.json` — verified: JSON parses, `extensions` array correct, pre-existing keys intact.
- [x] **Step 3 (done):** Daemon proof: fired real `agent_settled` handler via mock `ExtensionAPI` → `ps` shows ffplay in its own process group (PGID = PID, detached), args `-nodisp -autoexit -hide_banner -loglevel quiet -volume 100 -i .../notification.wav`; `aborted: true` case confirmed silent.
- [x] **Step 4 (done, manual):** E2E — chime audible on the two test firings (heard by user's setup); will ring again at the end of this turn in the live session. Optional regression: set `VOLUME = 0` + restart Pi → silence.
- [x] **Step 5 (done, 2026-12-24):** Toast: `notify-send` test toast verified on Plasma 6.6.7 (exit 0, user confirmed look); `toast(title, body?)` + session-name/Paperclip wiring added per plan `.pi/PLAN.md` — verified: jiti load check OK + shimmed E2E (session-name title, aborted silent, Paperclip branch, chime args intact).
- [x] **Step 6 (done, 2026-12-24):** Per-scenario toast bodies — "Turn done" / "Command-Confirmation needed" (confirmation-dialog bell spot) / "Plan needs confirmation" (plan-confirm `runPlanConfirmation` + `setSessionTitle` seam). Verified: jiti loads OK for all 3 files; per-scenario shimmed E2Es green; full regression re-run green after user approval (`REGRESSION OK: 1 Turn done · 2 aborted silent · 3 paperclip unchanged · 4 Command-Confirmation needed · 5 Plan needs confirmation · 6 chime x3`); diffs vs baseline contain only the planned lines.
- [x] **Step 7 (done, 2026-12-24):** Paperclip toast shows the agent's human-readable name, company dropped — `paperclipAgentName()` fetches `GET {PAPERCLIP_API_URL}/api/agents/me` (Bearer `PAPERCLIP_API_KEY`, 1.5 s cap, success-only cache); branch gates on `PAPERCLIP_AGENT_ID` only; fallback `Agent <8>`. Verified: jiti LOAD OK; diff = planned lines only; E2E vs local mock API — name toast `"NOTIFY -a Pi Paperclip Julian's Coder"`, exactly 1 API hit across 2 settles (cache), `Authorization: Bearer test-key`, path `/api/agents/me`; dead URL → fallback `Agent 12345678`; TUI `"Turn done"` + aborted-silence unchanged.
- [x] **Step 8 (done, 2026-12-30):** Settle toast reworked — title "Turn done", body "Session: <session name>" (fallback "Pi"). `toast(title, body)` is plain (no default/prefixing, so dialog toasts keep their own bodies); Paperclip branch untouched. Verified: shimmed E2E (named/unnamed/aborted/Paperclip fallback/dialog toast) all green; jiti LOAD OK for all 4 importing extensions. User's intermediate edit had left the settle call passing only the session name (`Session: undefined`) and prefixed every dialog body — fixed by making the settle call explicit.

## 5. Negative Knowledge (Guardrails & Taboos)
- **Do NOT touch:** `~/.pi/agent/extensions/lmstudio.ts`, `~/.pi/agent/extensions/token-counter.ts`, `stats.ts`, `notification.wav`, anything under `~/.pi/agent/install/`, other keys in `settings.json`. `confirmation-dialog.ts` / `plan-confirm.ts`: toast call(s) are in scope (user-requested 2026-12-24); everything else in those files (risk rules, dialog logic, timeouts) stays untouched.
- **Known Pitfalls / Failed Approaches:**
  - Do NOT use `turn_end` or `agent_end`: docs state `agent_end` is *not* a final-idle signal (retry/recovery/compaction/queued work start new runs) → double/triple chimes. `agent_settled` is the documented "notification work" event.
  - Do NOT `await` the child or pipe its stdout/stderr (blocks the handler, leaks ffplay logs into the TUI).
  - Do NOT start the player in the extension factory (docs: factory must not spawn processes; also some invocations load extensions without a session).
  - ffplay `-volume` is 0–100 (matches `VOLUME` exactly) — do not mix in amap/`-af volume=` scaling.
  - `detached: true` on POSIX = new process group (setsid); this is intentional (daemon), `child.kill()` still works on it.
  - Do NOT convert/create `notification.mp3` — user explicitly chose the `.wav` ("allright use the .wav").
  - Paperclip env has the agent's **IDs but no name** (no `PAPERCLIP_AGENT_NAME` in the runner manifest) — resolve the name via `/api/agents/me` (done in `paperclipAgentName()`), don't re-derive it from IDs.
  - Empirically, this extension **does load** in the user's Paperclip-managed runs (the ID toast fired there, 2026-12-24) — earlier recon found `--no-extensions` + per-agent `PI_CODING_AGENT_DIR` in `pi-acp-runtime.ts`, which evidently does not apply to the user's setup; treat the user's observed behavior as ground truth.
  - The `settings.json` `extensions` entry was stale (old `~/.pi/projects/...` path); it was removed 2026-12-24 (user-approved cleanup); loading relies on `~/.pi/agent/extensions/` auto-discovery.
  - Test drivers that embed risky-command literals (e.g. `rm -rf …` as mock data) trip the LIVE confirmation gate of this session — keep such literals out of bash commands (drive via files/mock data instead) or expect a block.

## 6. Next Immediate Action
- **Status:** IMPLEMENTED & VERIFIED (chime + toast: 3-scenario TUI bodies, Paperclip agent-name body with API fallback). No open items.
- **Future cleanup (optional, Paperclip repo):** runner injects `PAPERCLIP_AGENT_NAME` → extension could drop the API fetch.
- **To tweak:** `VOLUME` / `TOAST` at the top of `notify-on-settle.ts`, then `/reload` or restart Pi. Settle toast text is in the `agent_settled` handler (`toast("Turn done", ...)`).
