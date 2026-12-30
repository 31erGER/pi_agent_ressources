# PLAN.md — Active Technical Implementation Plan & State Anchor
> Created: 2026-12-18 18:07 · Baseline: `.pi/baseline/2026-12-18_1807/` · Git: bff9d9d · Status: completed · Last verified: 2026-12-18 18:22
> After a compaction or in a new session: read this file and `tail -n 60 .pi/LOG.md` before doing anything else.

## 1. Human Requirement (Original Intent)
Pi should be able to talk to the user's own **InfVR** inference wrapper as a model provider, the same way it already talks to LM Studio. Concretely:

1. A **setup/login flow** that points pi at a specific local endpoint, with the input field **prefilled** with `http://127.0.0.1:` so the user only completes the port. It must work for the InfVR gateway and for raw engine endpoints (radiance / vllm / llama.cpp) behind it.
2. **No manual model list**: pi asks InfVR which models are reachable (`GET /v1/models`) instead of the user configuring each model by hand.
3. InfVR itself spins up the engine for the chosen model — pi only has to send the model id.
4. User decisions (2026-12-18): **(1a)** a `/infvr` command with a real prefilled editor — *not* a separate `config.json`, the endpoint is stored in pi's main config `~/.pi/agent/settings.json`; **(2)** base URL **plus an optional** access key; **(3a)** filter non-chat models out of the picker, **but with good UX and no confusion** (never silently hide something).

## 2. Technical Architecture & Data Flow
- **Core Mechanism:** A pi extension registers a legacy `ProviderConfig` under provider id `infvr` using `api: "openai-completions"`. `refreshModels()` fetches `<baseUrl>/models` from the live InfVR gateway, maps each entry to a `ProviderModelConfig`, and pi shows them in `/model`. A `/infvr` command re-points the provider at a new base URL, persists it to `settings.json`, re-registers the provider, and forces a refresh.
- **Data / Control Flow:** `pi startup` → `read settings.json → settings.infvr.baseUrl` → `registerProvider("infvr", { baseUrl, refreshModels })` → user runs `/infvr` → `ctx.ui.editor(title, "http://127.0.0.1:8788/v1")` → validate with `GET <base>/models` → persist to `settings.json` → `pi.registerProvider()` again (takes effect immediately, no `/reload`) → `ctx.modelRegistry.refresh({ providers: ["infvr"], force: true })` → `/model` picker. Chat then goes `pi → POST <baseUrl>/chat/completions → InfVR gateway :8788 → engine (radiance/vllm/llama.cpp)`.
- **Provider registration form:** `extensions/infvr.ts` uses the **legacy** `pi.registerProvider(name, config)` form. *Correction (2026-12-18):* an earlier revision of this plan claimed `@earendil-works/pi-ai` was unresolvable from `extensions/` — **that was wrong**, based on a plain `node` probe that misses pi's jiti aliases. A probe extension run through pi resolves `createProvider`/`openAICompletionsApi` fine (aliased to `dist/core/extensions/pi-ai-extension-view.js`). The native form is therefore available; legacy is a deliberate choice here because no OAuth/`/login` flow is in scope for step 1.
- **Config storage (verified):** pi's user config is `~/.pi/agent/settings.json` — there is **no** `config.json`. Its schema has `additionalProperties: true`, and `SettingsManager.persistScopedSettings()` (dist/core/settings-manager.js:462-486) spreads the **current on-disk file** and overwrites only pi's own modified fields, so a custom top-level `infvr` key **survives** pi writing its own settings. There is **no public write API** for extensions (`getSettings()` returns a read-only copy), so the extension does its own atomic read-modify-write.
- **Endpoints (verified live, InfVR pid 725550):** model endpoint `http://127.0.0.1:8788/v1` (OpenAI-compatible, **no auth on loopback** — `crates/core/src/gateway/access.rs` only enforces `INFVR_ZUGANG` for non-loopback hosts); control plane `http://127.0.0.1:8787/api/rpc` (**out of scope** here). Live `/v1/models` today returns: `models, myqwen3.8-27b, qwen3-asr-1.7b, qwen3.8-27b, qwen3.8-27b-dflash2-fp8, qwen3.8-27b-lang, qwen3.8-27b-quark-awq-mxfp4, vae`.
- **Reuse & Conventions:** mirror `extensions/lmstudio.ts` exactly — non-fatal startup pre-fetch with `AbortSignal.timeout(3000)`, `refreshModels` that returns the stale list on error rather than dropping models, and a command that calls `ctx.modelRegistry.refresh({ providers, allowNetwork: true, force: true, signal })` and reports via `ctx.ui.notify()`. Pure logic goes in a sibling module `projects/infvr/infvr-catalog.ts` tested by plain `node:test` (pattern proven by `projects/lmstudio/efforts.test.mjs`). **TDD: tests are written before the module they cover.**
- **Acceptance Criteria:**
  1. `node --test /home/julian/.pi/agent/projects/infvr/infvr.test.mjs` passes, covering: base-URL normalisation (trailing slash, missing `/v1`, bare host), non-chat filtering, and settings merge/persist that **preserves unrelated keys** (`extensions`, `theme`, `modelThinkingLevels`).
  2. After `/infvr` with `http://127.0.0.1:8788/v1`, `pi --list-models 2>&1 | rg -i infvr` lists the chat models and **not** `vae` / `qwen3-asr-1.7b`.
  3. The `/infvr` output states how many models are shown **and which were hidden and why** — no silent filtering.
  4. `settings.json` keeps every pre-existing key after the extension writes (diff against baseline shows only the added `infvr` block).
  5. With InfVR **down**, pi still starts normally and `/model` still works (no unhandled rejection, no hang).
  6. `extensions/infvr.ts` loads without error and `pi --list-models` shows no extension failure line. *(Criterion 6 originally required `lmstudio.ts` to be byte-identical to baseline — dropped: that file was modified by someone/something else during this session, see Negative Knowledge.)*

## 3. Surgical File Map (Strict Scope Boundary)
- `~/.pi/agent/projects/infvr/infvr-catalog.ts` (**new**, ~120 lines): pure, dependency-free module. Exports `DEFAULT_BASE_URL = "http://127.0.0.1:8788/v1"`, `PREFILL = "http://127.0.0.1:"`, `normalizeBaseUrl(input)` (trim → ensure scheme → strip trailing `/` → append `/v1` when the path is empty or `/`), `isProbablyNonChat(id)` (denylist: `vae`, `asr`, `whisper`, `embed`, `tts`, `rerank`, `ocr`, plus exact `models`), `splitCatalog(ids)` → `{ shown, hidden: [{ id, reason }] }`, `toModelConfigs(ids, opts)` (fills `contextWindow`/`maxTokens` from options, default 32768/8192, `reasoning: false`, `input: ["text"]`, zero cost), and `mergeSettings(existing, patch)` (deep-ish merge that never drops unknown keys). No `pi` imports → unit-testable in isolation.
- `~/.pi/agent/projects/infvr/infvr.test.mjs` (**new**, written **first**): `node:test` + `node:assert/strict`. Cases: normalisation table (incl. `http://127.0.0.1:8788`, `…/v1/`, `localhost:9931`), filtering of the real live id list above, `splitCatalog` hidden-reason reporting, `toModelConfigs` shape, and `mergeSettings` round-trip on a temp copy of the real `settings.json` proving `extensions`/`theme`/`modelThinkingLevels` survive. Verify: `node --test /home/julian/.pi/agent/projects/infvr/infvr.test.mjs`.
- `~/.pi/agent/extensions/infvr.ts` (**new**, ~150 lines, wiring only): imports the catalog module by relative path; `PROVIDER_ID = "infvr"`; startup pre-fetch (3 s timeout, non-fatal); `pi.registerProvider("infvr", { name: "InfVR", baseUrl, apiKey, api: "openai-completions", models, refreshModels })`; `apiKey` = stored key if set else the literal `"infvr"` placeholder (pi needs resolvable auth, gateway ignores it on loopback); `/infvr` command → `ctx.ui.editor("InfVR base URL", currentOrPrefill)` → optional secret prompt for the access key → validate → `mergeSettings` + atomic write of `~/.pi/agent/settings.json` (temp file + rename) → re-register provider → force refresh → `ctx.ui.notify()` with shown/hidden counts.
- `~/.pi/agent/settings.json` (**existing**, top level, Lines 1-21): gains one new top-level key `"infvr": { "baseUrl": "http://127.0.0.1:8788/v1", "apiKey": "" }` written by the extension at runtime. **Snapshotted**; every other key must stay byte-identical.
- **Read-only reference, never edited:** `~/.pi/agent/extensions/lmstudio.ts`, `~/projects/internal/InfVR/**`, `~/apps/infvr-server/**`.

## 4. Atomic Execution Checklist
> Bookkeeping: the baseline snapshot is the single source of truth; these boxes mirror it for humans. Tick a box only when `diff -u` against the snapshot shows the step's change (or the planned new file exists) AND its verification command passed.
- [x] **Step 1:** Write the failing test suite `projects/infvr/infvr.test.mjs` covering normalisation, filtering, `splitCatalog` reasons, `toModelConfigs` shape and `mergeSettings` key-preservation. Must fail for the right reason (missing module). Verify: `node --test /home/julian/.pi/agent/projects/infvr/infvr.test.mjs` → non-zero exit, error mentions `infvr-catalog`.
- [x] **Step 2:** Implement `projects/infvr/infvr-catalog.ts` until the suite goes green (no `pi` imports inside). Verify: `node --test /home/julian/.pi/agent/projects/infvr/infvr.test.mjs` → all pass, exit 0 (20/20, attempt 2).
- [x] **Step 3:** Write `extensions/infvr.ts` (provider registration, `/infvr` editor flow with `http://127.0.0.1:` prefill, atomic `settings.json` write, refresh + notify). Verified: `pi --list-models` lists the 5 chat models, excludes `vae`/`qwen3-asr-1.7b`/`models`, no extension error; `settings.json` still byte-identical to baseline (the `infvr` key is only written when `/infvr` runs).
- [x] **Step 4:** Regression + negative-path check: re-run the unit suite, confirm `settings.json` is still untouched, and confirm pi starts cleanly with the InfVR gateway **stopped** (no hang, no unhandled rejection, other providers still listed). Verify: unit suite exit 0 + `pi --list-models` completes with no extension error.

## 5. Negative Knowledge (Guardrails & Taboos)
- **`extensions/lmstudio.ts` was modified by someone else mid-session** (18:17, migrating it to `createProvider` + a new `projects/lmstudio/lmstudio-auth.ts`). Not my change; leave it alone and never restore it from my baseline snapshot.
- **Do NOT touch:** `extensions/lmstudio.ts` (reference only), anything under `~/projects/internal/InfVR/` (active development, read-only reference), anything under `~/apps/infvr-server/` (deployed state), and no other `settings.json` key. Do not create `~/.pi/agent/projects/infvr/config.json` — the user explicitly rejected a separate config file.
- **Known Pitfalls / Failed Approaches:**
  - **Do not probe extension imports with plain `node -e import(...)`.** It uses node resolution and misses pi's jiti aliases, so `@earendil-works/pi-ai` looks missing when it is not. Probe with a throwaway extension under `pi --list-models` instead. (This produced a false "hard constraint" in an earlier plan revision.)
  - `pi.getSettings()` **throws during extension factory load** (`Extension runtime not initialized. Action methods cannot be called during extension loading.`) — it is in the runtime's `notInitialized` set. Read `settings.json` from disk via `getAgentDir()` instead.
  - `ctx.ui.input(title, placeholder)` and pi's `/login` prompt support only a **placeholder**, not a prefill. A genuinely prefilled field requires `ctx.ui.editor(title, prefill)` (types.d.ts:165), i.e. a custom command, not the `/login` menu.
  - There is no extension API to write settings; a direct write must be read-modify-write + atomic, or it can clobber pi's own concurrent save.
  - `settings.json` is mode `664` (group-readable) while `auth.json` is `600`. Storing the access key there is a real, if small, exposure — see risks.
  - ~~InfVR's `/v1/models` carries **no** context-length metadata~~ **CORRECTION (2026-12-19):** it **does** publish the context length per entry as `max_model_len` / `context_length` / `context_window` (same value, omitted only for names that are not presets with a known length — see `crates/daemon/src/app/gateway.rs:1539`). The old claim was simply wrong and caused the 32768 bug. It is still true that InfVR publishes **no** max-output figure anywhere (`crates/core/src/settings.rs` has no max-token setting), so only `maxTokens` remains an assumption.
  - The inference API is deliberately **404 on port 8787** (dev-server); only **8788** serves `/v1`. Do not "fix" this by probing 8787.

## 5b. Step 5 — Port the LM Studio empty-API-key fix (reported by the user)
Reproduce first, then fix, mirroring `projects/lmstudio/lmstudio-auth.ts`.
- [x] **Bug reproduced for `infvr`**: injecting `{"infvr":{"type":"api_key","key":""}}`
      into auth.json took `pi --list-models` from **5 infvr rows to 0**.
- [x] **Step 5.1 (TDD, red)** — `projects/infvr/infvr-auth.test.mjs`, 14 tests, failed
      with `ERR_MODULE_NOT_FOUND` for `./infvr-auth.ts`.
- [x] **Step 5.2 (green)** — `projects/infvr/infvr-auth.ts`: `INFVR_API_KEY` +
      `createInfvrApiKeyAuth({ apiKey })`. Precedence: stored non-blank auth.json key wins
      verbatim → settings.json `infvr.apiKey` → dummy. `login()` never prompts.
      14/14 pass (2 initial failures were my harness passing `configuredKey` into the
      resolve() context; pi's real context is `{ctx, credential, signal}` — the settings
      key comes from the factory closure. Fixed the tests, not the module.)
- [x] **Step 5.3** — `extensions/infvr.ts` migrated to the native form the user uses in
      `lmstudio.ts`: `createProvider<InfvrApi>({ auth: { apiKey: createInfvrApiKeyAuth(...) },
      api: openAICompletionsApi(), models, fetchModels })`. Added an `InfvrApi` alias and a
      `stamp()` helper for the per-model `api`/`provider`/`baseUrl` fields.
- [x] **Step 5.4 (verified)** — all four auth.json states yield **5 infvr models**:
      empty ✓, whitespace-only ✓, real key ✓, absent ✓. settings.json `apiKey` path ✓.
      Suites: catalog 20/20, auth 14/14, user's lmstudio-auth 9/9. settings.json
      byte-identical to baseline; auth.json restored.

## 6. Next Immediate Action
- **Status:** all steps done and verified. The provider is live: `pi --list-models` shows 5 `infvr` models, and an empty stored API key can no longer hide them.
- **Not built yet (deferred by design):**
  - The optional **access key** is stored and sent as `Bearer`, but there is **no UI to set it** — `/infvr` only edits the base URL. To use a keyed/non-loopback endpoint, hand-edit `"infvr": {"apiKey": "…"}` in `settings.json`.
  - ~~No per-model context window: everything gets 32768/8192.~~ **FIXED (2026-12-19):** the context window now comes from InfVR per model; only the output cap is assumed (`INFVR_MAX_TOKENS` overrides it).
  - No `local-default`/`active` **fixed-target** handling beyond keeping the ids visible.
- **Next Command (if continuing):** run `/infvr` interactively to confirm the prefilled editor and the hidden-model notice, since neither is reachable headlessly.
