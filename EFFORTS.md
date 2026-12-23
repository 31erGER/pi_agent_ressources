# efforts.json — per-model reasoning-effort mapping

**What:** maps pi's thinking levels to the `reasoning_effort` value sent to the
LM Studio (OpenAI-compatible) API, one entry per model. Read/written by
`extensions/lmstudio.ts` via the pure module `projects/lmstudio/lmstudio-efforts.ts`.

**Where:** `~/.pi/agent/efforts.json` (this folder, next to `AGENTS.md`).
Override the location with the env var `LM_STUDIO_EFFORTS_FILE` (absolute path or file:// URL).

**When it takes effect:** on pi startup and on `/lmstudio` refresh — no restart needed after edits.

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

- **Keys (outer):** LM Studio model ids, exactly as the catalog reports them
  (e.g. `qwen/qwen3.8-27b`, `qwen3.6-35b-a3b`). Unknown/stale entries are kept, never deleted.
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

- Every model loaded from LM Studio that has no entry yet gets one auto-created with the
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
- To give a model only some effort levels, set the others to `null`. Example from this file:
  `qwen4-35b-a3b` only offers off/low/high/xhigh.
- Only applies to models the extension classifies as reasoning models
  (see `REASONING_MODEL_PATTERNS` in `extensions/lmstudio.ts`).

## Tests & related files

- Unit tests: `node /home/julian/.pi/agent/projects/lmstudio/efforts.test.mjs`
- E2E (mock server + real pi): `node /home/julian/.pi/agent/projects/lmstudio/e2e.mjs`
- Logic module: `projects/lmstudio/lmstudio-efforts.ts` · wiring: `extensions/lmstudio.ts`