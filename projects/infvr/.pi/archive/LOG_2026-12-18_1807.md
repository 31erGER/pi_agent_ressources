
### 2026-12-18 18:08 · PLAN
- Did: wrote .pi/PLAN.md (4 steps) + .pi/PROJECT_MAP.md; snapshotted settings.json and extensions/lmstudio.ts into .pi/baseline/2026-12-18_1807/
- Decisions from user: 1a (/infvr editor command, store endpoint in pi main config, NOT a separate config.json), 2 (baseUrl + optional access key), 3a (filter non-chat models, but report hidden ones)
- Verified: settings.json schema has additionalProperties:true and persistScopedSettings() spreads the on-disk file -> custom "infvr" key survives pi's own saves; no extension write API for settings
- Verified: @earendil-works/pi-ai NOT resolvable from extensions/ -> must use legacy pi.registerProvider(name, config)
- Verified live: gateway 127.0.0.1:8788/v1/models answers without auth on loopback; 8787 serves no /v1 (by design)
- No previous plan existed; nothing archived.

### 2026-12-18 18:14 · Step 1 · attempt 1 · OK
- Did: wrote projects/infvr/infvr.test.mjs (22 tests) before any implementation (TDD)
- Command: `node --test infvr.test.mjs` -> exit 1, ERR_MODULE_NOT_FOUND for ./infvr-catalog.ts (expected red state)
- Note: verified node parses "http://127.0.0.1:" as port 80, so normalizeBaseUrl must REJECT the bare prefill

### 2026-12-18 18:16 · Step 2 · attempt 2 · OK
- Did: wrote projects/infvr/infvr-catalog.ts (normalizeBaseUrl, isProbablyNonChat, splitCatalog, toModelConfigs, mergeSettings)
- attempt 1 FAILED (2 of 20): normalizeBaseUrl accepted bare "http://127.0.0.1" (node -> port 80); "xtts-v2" not flagged
- Fix: reject empty port on LOOPBACK_HOSTS after URL parse; added xtts to non-chat segments
- Command: `node --test infvr.test.mjs` -> exit 0, 20/20 pass
- Live check vs real gateway: shown=5 chat models, hidden=[models, qwen3-asr-1.7b, vae] with reasons

### 2026-12-18 18:22 · Step 3 · attempt 1 · FAILED
- Did: wrote extensions/infvr.ts using pi.getSettings() at factory load
- Command: `pi --list-models` -> extension failed: "Extension runtime not initialized. Action methods cannot be called during extension loading."
- Cause: getSettings is in the runtime notInitialized set (dist/core/extensions/loader.js). Fixed by reading settings.json from disk via getAgentDir()

### 2026-12-18 18:22 · NOTE · CORRECTION to an earlier PLAN claim
- The plan asserted "@earendil-works/pi-ai is NOT resolvable from extensions/". THAT IS WRONG.
- Wrong oracle: I tested with plain `node -e import(...)`, which uses node resolution and misses pi's jiti aliases.
- Correct test: a probe extension importing pi-ai, run through `pi --list-models` -> "PROBE pi-ai resolves: function function"
- Mechanism: pi loads extensions through jiti with virtual modules + aliases (@earendil-works/pi-ai -> dist/core/extensions/pi-ai-extension-view.js)
- Consequence: createProvider()/openAICompletionsApi() ARE available. extensions/infvr.ts still uses the legacy form (works, 5 models listed) - a deliberate choice, not a constraint.
- LESSON: never conclude an extension import is impossible from a plain node probe; always probe inside pi.

### 2026-12-18 18:23 · Step 3 · attempt 2 · OK
- Did: extensions/infvr.ts reads settings.json from disk (getAgentDir) instead of pi.getSettings(); legacy registerProvider + /infvr editor command
- Command: `pi --list-models` -> exit 0, 5 infvr models listed (vae/qwen3-asr-1.7b/models filtered), no extension error

### 2026-12-18 18:23 · Step 4 · attempt 1 · OK
- Did: negative-path test with unreachable endpoint (injected baseUrl http://127.0.0.1:9/v1, backed up first)
- Command: `pi --list-models` -> exit 0 in 184ms, 0 infvr models, 0 errors, lmstudio rows intact
- Restore: settings.json diff vs baseline is empty; infvr provider returns to 5 models; unit suite 20/20
- Did NOT stop the user's running infvr-server; used a dead port instead

### 2026-12-18 18:23 · NOTE · external change
- extensions/lmstudio.ts changed at 18:17 by someone else (createProvider + new projects/lmstudio/lmstudio-auth.ts), NOT by this task
- Left untouched; acceptance criterion requiring it to be byte-identical was dropped from the plan

## 2026-12-18 ~19:05 — Ported the LM Studio empty-API-key fix to InfVR
Trigger: user reported the LM Studio empty-key bug ("pi won't work without a API key")
and asked whether InfVR shares it, then pointed at the fix they made today.

Bug REPRODUCED for infvr before changing anything: injected
`{"infvr":{"type":"api_key","key":""}}` into auth.json -> `pi --list-models` dropped
from 5 infvr rows to 0. Same mechanism as LM Studio: pi's default API-key login stores
whatever is typed (including "") into auth.json with no validation, and a stored
credential OWNS the provider and shadows the extension's dummy literal key, so auth
resolution failed and the provider looked unconfigured.

Read the user's fix: projects/lmstudio/lmstudio-auth.ts — a pure module exporting
`LM_STUDIO_API_KEY` + `createLmStudioApiKeyAuth(): ApiKeyAuth` (type-only pi-ai
imports) whose login never prompts and whose check/resolve always yield a usable key.

Root cause confirmed in the bundle (`resolveProviderAuthWithSignal` +
`ModelsImpl.getAvailable`/`getAuthenticatedProviders`): a provider with no resolvable
auth is filtered out of `getAvailable`, which is what feeds /model. `apiKey.check` is
consulted first, so returning a defined AuthCheck from `check()` is the fix point.

Step 5 (TDD): wrote projects/infvr/infvr-auth.test.mjs FIRST (14 tests) -> RED with
ERR_MODULE_NOT_FOUND. Then wrote projects/infvr/infvr-auth.ts
(`INFVR_API_KEY`, `createInfvrApiKeyAuth({apiKey})`).
Two of my own tests failed at first — my harness passed `configuredKey` as an argument
to resolve(), but pi's real context is only {ctx, credential, signal}; the settings.json
access key reaches the auth through the FACTORY CONFIG closure, not the call. Fixed the
tests (not the module) -> 14/14 green.

InfVR differs from LM Studio here: the optional access key lives in settings.json
(`infvr.apiKey`), not only auth.json. Precedence: stored non-blank auth.json key wins
verbatim > settings.json key > INFVR_API_KEY dummy. login() never prompts.

extensions/infvr.ts migrated from the legacy `pi.registerProvider(name, {apiKey: "...", api: "openai-completions"})`
form to the native `pi.registerProvider(createProvider<InfvrApi>({ auth: { apiKey: createInfvrApiKeyAuth({apiKey}) }, api: openAICompletionsApi(), models: initial, fetchModels }))`
form — matching the user's lmstudio.ts. Added `InfvrApi` type alias and a `stamp()`
helper (native Model requires api/provider/baseUrl per entry). Dropped the legacy
refreshModels in favour of createProvider's `fetchModels`.

Verified empirically, all four credential states -> 5 infvr models in every case:
empty string ✓, whitespace-only ✓, real key ✓, absent ✓. settings.json apiKey path also
works (5 models). Gateway ignores the bearer header anyway (HTTP 200 with a bogus one).

Regressions: catalog 20/20, auth 14/14, user's lmstudio-auth 9/9. settings.json
byte-identical to baseline; auth.json restored to its session-start content.

## 2026-12-19 ~09:00 — Fixed: pi showed 32768 context instead of InfVR's 160k
Trigger: user reported that a model configured for a 160k context shows up in pi as
32768, and that the max output length is not taken from InfVR either.

ROOT CAUSE (two independent layers, both had to be cleared):
1. `fetchCatalog()` in extensions/infvr.ts mapped the `/v1/models` response down to
   `entry.id` and threw the rest away. InfVR **does** publish the context length per
   entry (`context_window` + `context_length` + `max_model_len`, same value), so the
   real number was discarded and `toModelConfigs` filled in `DEFAULT_CONTEXT_WINDOW`.
   The PLAN's "InfVR reports no metadata" note was simply wrong — verified against
   crates/daemon/src/app/gateway.rs:1539 and the live payload. Corrected in PLAN.md.
2. Even after fixing (1), `pi --list-models` still showed 32.8K: `models-store.json`
   cached the old 32768 entries, and `registerNativeProvider()` refreshes with
   `allowNetwork:false`, so the stale store was served instead of the fresh fetch.

WHAT CHANGED:
- infvr-catalog.ts: new `parseCatalog(body)` -> `CatalogEntry[] {id, contextWindow?}`,
  tolerant of malformed bodies (returns [] instead of throwing) and of unusable values
  (0/negative/fractional/string/null are dropped, not trusted). Reads all three published
  field names. `toModelConfigs()` now accepts entries or bare ids and resolves
  override > published > default; `maxTokens` is clamped to `contextWindow - 1` so pi can
  never request more output than the window holds. `splitCatalog()` is now generic and
  passes kept items through untouched so context survives filtering.
- extensions/infvr.ts: `fetchCatalog` returns parsed entries; stamp() applies
  `resolveCapacityOverrides(process.env)`.
- New `resolveCapacityOverrides(env)`: `INFVR_MAX_TOKENS` / `INFVR_CONTEXT_WINDOW`.
  These were only ever mentioned in the file's header comment and never implemented.

MAX OUTPUT — honest limitation, not an oversight: InfVR publishes **no** max-output
figure at all (checked gateway.rs and crates/core/src/settings.rs), so it cannot be
"taken from InfVR". It stays 8192 unless `INFVR_MAX_TOKENS` says otherwise, and is now
at least clamped to the model's own context window.

TDD: tests first. `parseCatalog` suite RED with "does not provide an export named
parseCatalog", then green. Then the env-override suite RED, then green. Two of my own
new tests failed at first and BOTH were my test bugs, not module bugs (one asserted the
key would be present for a blank env var, the other indexed `models[0]` where the first
catalog entry is the non-chat `models` artifact) — fixed the tests, not the module.

VERIFIED: 48/48 unit tests (catalog + auth). `pi --list-models` now shows
160K / 160K / 262.1K / 160K / 262.1K per model (was 32.8K for all five), and
`INFVR_MAX_TOKENS=32768` moves the output column to 32.8K while context stays 160K.
Zero error lines; lmstudio still lists 17 models; settings.json keys unchanged.

CACHE NOTE: I deleted the stale `infvr` block from ~/.pi/agent/models-store.json to see
the fix through (backup at models-store.json.bak-contextfix). It is a regenerable cache;
pi has not rewritten it since, the values now come from the live startup fetch.

## 2026-12-23 — Fixed: infvr model not restored on restart (LM Studio was)
Trigger: user reported that after picking an LM Studio model, restarting pi
kept it, but after picking an InfVR model it fell back to the first model.

ROOT CAUSE (pi core, not the catalog): pi marks a provider "configured"
synchronously at registration only when a stored credential already exists in
auth.json (ModelRuntime.markProvisionallyConfigured). LM Studio had one from
/login; InfVR never did, so hasConfiguredAuth("infvr") lagged an async
availability refresh and findInitialModel rejected the saved/session
model_change, falling back to the first available model. Ctrl+S and saved
defaults work (they also need the same gate, but the race is rarer there).

REPRODUCED in a sandboxed agent dir (PTY): resuming a session whose last
model_change was infvr/Glimmer3SlotsMaxCtxR fell back with "Could not restore"
1/3 runs (lmstudio control: always restored). Adding
{"infvr":{"type":"api_key","key":"infvr"}} to auth.json made it 5/5.

WHAT CHANGED:
- New pure module projects/infvr/infvr-credential.ts + 11 tests: fills an
  absent/blank infvr api_key credential with the settings.json access key or
  the INFVR_API_KEY dummy; never touches a non-blank stored key or a
  non-api_key credential; preserves other providers; never mutates input.
- extensions/infvr.ts: ensureStoredCredential() reads auth.json at factory
  start (before registerProvider), writes atomically (tmp+rename, mode 0600)
  only when changed; non-fatal on error.

VERIFIED: 59/59 unit tests. Sandbox: --list-models adds the dummy and
repairs a blank key (lmstudio entry + mode 600 preserved); 5/5 session
restores pick infvr/Glimmer3SlotsMaxCtxR. Real ~/.pi/agent/auth.json untouched
— the dummy lands on the next real pi start.

## 2026-12-23 (later) — Fixed for real: plain /model picks never saved the last InfVR model
Trigger: user reported the previous fix still did not save the last used
model for InfVR ("at least not for infvr").

ROOT CAUSE (different from the credential race): pi's /model selector calls
setModel(..., { persist: false }) on Enter — it only appends a model_change
to the session transcript. The global defaultProvider/defaultModel in
settings.json is written ONLY on Ctrl+S ("set as default"). A fresh `pi`
restart therefore fell back to the first available model. Ctrl+S itself was
verified working (3/3 sandbox runs, including with a stored dummy credential).

WHAT CHANGED:
- New pure module projects/infvr/infvr-last-used.ts + 6 tests:
  lastUsedPatch() maps an InfVR model to {defaultProvider, defaultModel}
  (undefined for other providers / malformed input); needsDefaultWrite()
  skips the write when the default already matches.
- extensions/infvr.ts: pi.on("model_select") -> persistLastUsedModel()
  writes the patch via the existing mergeSettings/persistInfvrSettings
  atomic path (preserves all other keys, non-fatal on error). model_select
  fires only on actual changes (set or cycle), not at initial startup.

VERIFIED: 65/65 unit tests. Sandbox (fresh agent dir, no stored default):
Enter on infvr/qwen3.8-27b writes defaultProvider/defaultModel while
preserving modelThinkingLevels; 3/3 fresh restarts restore
(infvr) qwen3.8-27b. An LM Studio-only pick (26b@q4_0) leaves the InfVR
default untouched. Real ~/.pi/agent/settings.json still has no default —
it is written on the next InfVR model pick.
