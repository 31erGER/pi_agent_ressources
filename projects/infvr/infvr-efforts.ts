/**
 * infvr-efforts.ts — reasoning-effort adapter for the InfVR provider.
 *
 * Pure module (no pi imports). Unit-tested by ./infvr-efforts.test.mjs:
 *   node --test /home/julian/.pi/agent/projects/infvr/infvr-efforts.test.mjs
 *
 * The per-model level->value mapping logic lives in projects/lmstudio/lmstudio-efforts.ts,
 * which the LM Studio provider also uses — that module is the SINGLE SOURCE OF TRUTH and is
 * re-exported here, never copied. This file only adds the InfVR-specific override chain for
 * the efforts file location:
 *
 *   $INFVR_EFFORTS_FILE  ->  $LM_STUDIO_EFFORTS_FILE  ->  ~/.pi/agent/efforts.json
 *
 * The default is the very same file the LM Studio provider reads and writes, so per-model
 * curation in ~/.pi/agent/efforts.json (null = level disabled/hidden) applies to models
 * from both providers. See ~/.pi/agent/EFFORTS.md.
 */
import {
  PI_LEVELS,
  DEFAULT_ENTRY,
  loadEfforts,
  ensureModels,
  entryToThinkingLevelMap,
  effortsFileUrl,
} from "../lmstudio/lmstudio-efforts.ts";

// Shared logic and types — identical references, so the two providers can never drift.
export { PI_LEVELS, DEFAULT_ENTRY, loadEfforts, ensureModels, entryToThinkingLevelMap };
export type { PiLevel, LevelValue, ModelEntry, EffortsFile } from "../lmstudio/lmstudio-efforts.ts";

/** Accept an absolute path or a file:// URL (mirrors the shared module's helper). */
function toFileUrl(candidate: string): URL {
  if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) return new URL(candidate); // already has a scheme
  return new URL(`file://${candidate}`); // plain absolute path
}

/**
 * Resolve the efforts.json location for the InfVR provider.
 *
 * Precedence:
 *   1. $INFVR_EFFORTS_FILE (absolute path or file:// URL) — infvr-only override
 *   2. everything the shared module resolves: $LM_STUDIO_EFFORTS_FILE, then
 *      `../efforts.json` relative to the extension (agent root, next to AGENTS.md), or
 *      `../../efforts.json` relative to this module when no extension URL is given
 *      (tests/tools) — both point at the SAME ~/.pi/agent/efforts.json.
 */
export function infvrEffortsFileUrl(extensionUrl?: string): URL {
  const override = process.env.INFVR_EFFORTS_FILE;
  if (typeof override === "string" && override.trim() !== "") return toFileUrl(override);
  return effortsFileUrl(extensionUrl);
}
