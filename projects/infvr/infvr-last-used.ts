// Last-used InfVR model persistence — pure module, unit-tested by
// projects/infvr/infvr-last-used.test.mjs. The pi-specific settings.json
// read/write lives in extensions/infvr.ts.
//
// Why: pi's /model selector only writes settings.json's defaultProvider /
// defaultModel when the user presses Ctrl+S ("set as default"). A plain Enter
// selection (persist: false) only appends a model_change to the session
// transcript, so a fresh `pi` restart falls back to the first available
// model and the last-used InfVR model is lost. The extension therefore
// persists the last-used InfVR model itself whenever a model_select event
// names one — matching what the user expects from "last used model".
/** Must match PROVIDER_ID in extensions/infvr.ts. */
const PROVIDER_ID = "infvr";

export interface LastUsedPatch {
  defaultProvider: string;
  defaultModel: string;
}

interface ModelLike {
  provider?: unknown;
  id?: unknown;
}

/**
 * The settings patch that makes `model` the global default, or `undefined`
 * when the selection is not a usable InfVR model. Only InfVR selections are
 * written: other providers keep their own persistence behaviour.
 */
export function lastUsedPatch(model: ModelLike | null | undefined): LastUsedPatch | undefined {
  if (!model || model.provider !== PROVIDER_ID) return undefined;
  if (typeof model.id !== "string" || model.id.trim() === "") return undefined;
  return { defaultProvider: PROVIDER_ID, defaultModel: model.id };
}

/** True when the stored settings do not already hold exactly this default. */
export function needsDefaultWrite(existing: unknown, patch: LastUsedPatch): boolean {
  if (typeof existing !== "object" || existing === null || Array.isArray(existing)) return true;
  const stored = existing as Record<string, unknown>;
  return stored.defaultProvider !== patch.defaultProvider || stored.defaultModel !== patch.defaultModel;
}