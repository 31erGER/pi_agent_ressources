// Last-used InfVR thinking-level persistence — pure module, unit-tested by
// projects/infvr/infvr-last-thinking.test.mjs. The pi-specific settings.json
// read/write lives in extensions/infvr.ts.
//
// Why: pi's startup thinking level resolves per-model
// (settings.json -> modelThinkingLevels["<provider>/<modelId>"]) before the
// global defaultThinkingLevel and the built-in "medium" fallback. Nothing
// writes the per-model entry for InfVR models: Ctrl+S in /thinking only sets
// the global default. So every fresh launch fell back to "medium" for
// InfVR models. The extension therefore persists the last-used level itself
// on every thinking_level_select / model_select event — matching what the
// user expects from "last used level", exactly like infvr-last-used.ts does
// for the model itself.
/** Must match PROVIDER_ID in extensions/infvr.ts. */
const PROVIDER_ID = "infvr";

/** Valid pi thinking levels — same list as PI_LEVELS in the shared efforts module. */
const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type PiLevel = (typeof PI_LEVELS)[number];

export interface LastThinkingPatch {
  modelThinkingLevels: Record<string, PiLevel>;
}

interface ModelLike {
  provider?: unknown;
  id?: unknown;
}

/**
 * The settings patch that makes `level` the startup level for `model`, or
 * `undefined` when the selection is not a usable InfVR model/level. Only
 * InfVR selections are written: other providers keep their own persistence
 * behaviour.
 */
export function lastThinkingPatch(model: ModelLike | null | undefined, level: unknown): LastThinkingPatch | undefined {
  if (!model || model.provider !== PROVIDER_ID) return undefined;
  if (typeof model.id !== "string" || model.id.trim() === "") return undefined;
  if (typeof level !== "string" || !(PI_LEVELS as readonly string[]).includes(level)) return undefined;
  return { modelThinkingLevels: { [`${PROVIDER_ID}/${model.id}`]: level as PiLevel } };
}

/** True when the stored per-model level does not already hold exactly this value. */
export function needsThinkingWrite(existing: unknown, patch: LastThinkingPatch): boolean {
  if (typeof existing !== "object" || existing === null || Array.isArray(existing)) return true;
  const stored = (existing as Record<string, unknown>).modelThinkingLevels;
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return true;
  const [key, level] = Object.entries(patch.modelThinkingLevels)[0] ?? [];
  return (stored as Record<string, unknown>)[key] !== level;
}