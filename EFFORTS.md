# efforts.json — per-model reasoning-effort mapping

**What:** maps pi's thinking levels to the `reasoning_effort` value sent to the
local inference APIs (OpenAI-compatible), one entry per model. Shared by the `lmstudio`
and `infvr` providers — read/written by `extensions/lmstudio.ts` (via
`projects/lmstudio/lmstudio-efforts.ts`) and `extensions/infvr.ts` (via the identical pure
module `projects/infvr/infvr-efforts.ts`).

**Where:** `~/.pi/agent/efforts.json` (this folder, next to `AGENTS.md`).
Override the location with the env var `INFVR_EFFORTS_FILE` (infvr provider) or
`LM_STUDIO_EFFORTS_FILE` (both providers; the infvr one wins when both are set)
— absolute path or file:// URL.

**When it takes effect:** on pi startup and on provider refresh (`/lmstudio`, `/model`)
— no restart needed after edits. The `infvr` extension also loads the file at startup
and on every `/model`/`/infvr` refresh.

## Format

```json
{
  "<modelId>": {
    "off":     "none",      // reasoning disabled
    "minimal": null,        // level disabled (hidden in UI, never sent)
    "low":     "low",
    "medium":  "medium",
    "high":    "high",
    "xhigh":   "xhigh",
    "max":     "xhigh"      // pi "max" -> LM Studio's top level
  }
}
```

- **Keys (outer):** provider model ids, exactly as each catalog reports them
  (LM Studio chat ids like `qwen/qwen3.8-27b`; InfVR preset names like `QwenR` from the
  live gateway `GET /v1/models`). Unknown/stale entries are kept, never deleted.
- **Keys (inner):** pi's seven thinking levels: `off | minimal | low | medium | high | xhigh | max`.
  Unknown level keys are ignored on load.
- **Values:**
  - `"none" | "minimal" | "low" | "medium" | "high" | "xhigh"` — sent verbatim as
    `reasoning_effort` in the request body when you select that level
    (LM Studio 0.4.28 supports exactly these six; there is no `off` or `max` of its own,
    hence the defaults `off -> "none"` and `max -> "xhigh"`).
  - `null` — level disabled: hidden from pi's thinking-level UI (shift+tab) and never sent.
  - missing / empty / non-string — treated as `null` on load (level disabled).

## Automatic behavior

- Every model loaded from a provider that has no entry yet gets one auto-created with the
  default entry (`off:"none"`, `minimal..high` as-is, `xhigh`/`max` -> `"xhigh"`), so the
  file grows as you load new models.
- Missing levels inside an existing entry are backfilled from the default; your values
  and explicit `null`s always win.
- The file is only rewritten (canonical 2-space format) when an entry or level is added
  or backfilled — a file you hand-edit is never reformatted if nothing changes.
- Corrupt file (invalid JSON or not an object): renamed to `efforts.json.corrupt-<timestamp>`
  and loading continues with an empty map — you lose nothing silently.

## Usage

- Switch levels at runtime: `shift+tab` or `/thinking <level>` in pi.
- Startup level (InfVR): the last-used level is remembered per InfVR model in
  `settings.json` (`modelThinkingLevels["infvr/<model>"]`) and restored on the
  next launch — no Ctrl+S needed for InfVR models (Ctrl+S only sets the global
  `defaultThinkingLevel`). LM Studio models keep the manual Ctrl+S behaviour.
- For `infvr` the selected level is sent as `reasoning_effort` in the request body; the
  InfVR gateway forwards the field unchanged to the engine (radiance consumes it via its
  preset's `reasoning-effort` parameter). For `lmstudio` it is mapped to
  `chat_template_kwargs.enable_thinking`.
- To give a model only some effort levels, set the others to `null`. Example from this file:
  `qwen4-35b-a3b` only offers off/low/high/xhigh.
- Only applies to models the extensions classify as reasoning models (the `infvr`
  extension marks every chat model as one; see `REASONING_MODEL_PATTERNS` in
  `extensions/lmstudio.ts`).

## Tests & related files

- Unit tests: `node /home/julian/.pi/agent/projects/lmstudio/efforts.test.mjs`,
  `node /home/julian/.pi/agent/projects/infvr/infvr-efforts.test.mjs`
- E2E (mock server + real pi): `node /home/julian/.pi/agent/projects/lmstudio/e2e.mjs`,
  `node /home/julian/.pi/agent/projects/infvr/e2e.mjs`
- Logic modules: `projects/lmstudio/lmstudio-efforts.ts` · `projects/infvr/infvr-efforts.ts`
  (identical implementations, one per provider — see `.pi/PROJECT_MAP.md` note)
- Wiring: `extensions/lmstudio.ts` · `extensions/infvr.ts`