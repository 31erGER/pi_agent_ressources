# PROJECT_MAP.md — InfVR provider extension
> Feature project (plan home, pure logic, tests, config): `/home/julian/.pi/agent/projects/infvr`
> Host repo: `/home/julian/.pi/agent` — the wiring file `extensions/infvr.ts` lives there for pi auto-discovery.
> Target service (read-only reference): `/home/julian/projects/internal/InfVR` (Rust, under active development);
> deployed binary + state: `/home/julian/apps/infvr-server` (`infvr-server`, running on 127.0.0.1:8787/8788).

## Tech Stack
- TypeScript (ESM), type-stripped at runtime by pi's loader — no build step, no root package.json
- pi 1.9.0 `@earendil-works/pi-coding-agent` (symlink in `~/.pi/agent/node_modules`). **`@earendil-works/pi-ai` is NOT resolvable from `extensions/`** → only the legacy `ProviderConfig` form of `pi.registerProvider()` is usable (no `createProvider`/`openAICompletionsApi`)
- Tests: built-in `node:test` on node v26, no framework
- InfVR: Rust; web-first server mode; model endpoint is OpenAI-compatible (`/v1/models`, `/v1/chat/completions`)

## Core Directories
- `~/.pi/agent/extensions/` — auto-discovered pi extensions (`*.ts`); reference implementation: `lmstudio.ts`
- `~/.pi/agent/projects/infvr/` — this feature project (pure logic, tests, runtime config, `.pi/`)
- `~/projects/internal/InfVR/crates/{daemon,core,dev-server}/src` — InfVR source, reference only (never edit)
- `~/apps/infvr-server/{infvr-server,konfiguration,daten}` — deployed server, settings, presets

## Domain-to-Path Mapping
- "provider extension / wiring" → `~/.pi/agent/extensions/infvr.ts`
- "catalog mapping + filtering (pure, no pi imports)" → `projects/infvr/infvr-catalog.ts`
- "unit tests" → `projects/infvr/infvr.test.mjs` + `projects/infvr/infvr-efforts.test.mjs`
- "reference provider (model discovery + refresh command)" → `~/.pi/agent/extensions/lmstudio.ts`
- "reasoning effort (per-model level→value map)" → `~/.pi/agent/efforts.json` (shared file, user-edited) · shared pure logic `~/.pi/agent/projects/lmstudio/lmstudio-efforts.ts` (read-only) · infvr adapter `projects/infvr/infvr-efforts.ts` (env chain `INFVR_EFFORTS_FILE` → `LM_STUDIO_EFFORTS_FILE` → default)
- "reasoning-effort user docs" → `~/.pi/agent/EFFORTS.md` (covers both providers)
- "last-used thinking level (per-model startup default)" → `projects/infvr/infvr-last-thinking.ts` (pure) · `extensions/infvr.ts` (`thinking_level_select` / `model_select` handlers → `settings.json` `modelThinkingLevels`)
- "e2e (mock InfVR gateway + real pi)" → `projects/infvr/e2e.mjs` (pattern: `~/.pi/agent/projects/lmstudio/e2e.mjs`)
- "model-endpoint access rules (Host/Origin/key)" → `InfVR/crates/core/src/gateway/access.rs`
- "`GET /v1/models` handler" → `InfVR/crates/daemon/src/app/gateway.rs` (~line 1499)
- "control RPC dispatch (`status`, `gateway.status`, `presets.list`, `catalog.list`)" → `InfVR/crates/daemon/src/app.rs:2477`
- "ports + fixed model names" → `~/apps/infvr-server/konfiguration/settings.toml` (`gateway_port=8788`, `gateway_fixed_name=local-default`, `gateway_active_name=active`)

## Verification Commands
- Unit tests: `node --test /home/julian/.pi/agent/projects/infvr/infvr.test.mjs`
- Live model list: `curl -s http://127.0.0.1:8788/v1/models | jq '.data | length'`
- Gateway status (richer than /v1/models): `curl -s -X POST http://127.0.0.1:8787/api/rpc -H 'Content-Type: application/json' -d '{"method":"gateway.status","params":{}}'`
- Extension discovered + models listed: `pi --list-models 2>&1 | rg -i infvr` (or `/reload` inside a session)
- E2E (mock gateway + real pi, asserts `reasoning_effort` per thinking level): `node /home/julian/.pi/agent/projects/infvr/e2e.mjs`
- No lint, no build step (runtime type-stripping)
