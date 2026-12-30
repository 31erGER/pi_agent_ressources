/**
 * InfVR provider: discovers chat models from a running InfVR gateway
 * (default http://127.0.0.1:8788/v1) so they appear in /model without a
 * manual models.json entry.
 *
 * - Model list comes from the OpenAI-compatible GET <baseUrl>/models. InfVR reports the
 *   preset's known context length per entry (`context_window` / `context_length` /
 *   `max_model_len`), and pi uses that real number as each model's context window. Only
 *   the output cap is assumed, because InfVR publishes no max-output figure; it is clamped
 *   to the model's context window and can be overridden per model.
 * - Non-chat entries (VAE, ASR, embedding, reranker, OCR, CLIP) are filtered
 *   out. Filtering is never silent: the /infvr command reports what was hidden.
 * - Engine start/stop is InfVR's job: requesting a model id makes the gateway
 *   load the matching preset. Pi only sends the id.
 * - Reasoning effort: every chat model is registered as a reasoning model, so pi's
 *   thinking-level toggle (shift+tab) works and the selected level is sent per turn as
 *   `reasoning_effort` — the same values as for LM Studio, from the SHARED
 *   ~/.pi/agent/efforts.json (override: $INFVR_EFFORTS_FILE, then $LM_STUDIO_EFFORTS_FILE).
 *   The InfVR gateway passes the field through to the engine unchanged; radiance consumes
 *   it via its preset's `reasoning-effort` / `reasoning-effort-map` params.
 * - Last-used thinking level: every level change (shift+tab / `/thinking` / model
 *   switch) is saved as the per-model startup level in settings.json's
 *   `modelThinkingLevels`, so a fresh `pi` launch restores it instead of falling
 *   back to pi's built-in `medium` (Ctrl+S only sets the global default).
 * - Endpoint: stored in pi's own settings.json under the "infvr" key (no separate config
 *   file); overridable with $INFVR_BASE_URL. An optional access key is sent as a bearer
 *   token; the loopback gateway does not require one.
 *
 * /infvr re-points the provider at another endpoint and re-reads the model list.
 *
 * Logic: projects/infvr/infvr-catalog.ts (unit-tested).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createProvider, openAICompletionsApi } from "@earendil-works/pi-ai";
import type { Model } from "@earendil-works/pi-ai";
import { createInfvrApiKeyAuth } from "../projects/infvr/infvr-auth.ts";
import { ensureInfvrCredential } from "../projects/infvr/infvr-credential.ts";
import { lastUsedPatch, needsDefaultWrite } from "../projects/infvr/infvr-last-used.ts";
import { lastThinkingPatch, needsThinkingWrite } from "../projects/infvr/infvr-last-thinking.ts";
import { ensureModels, infvrEffortsFileUrl } from "../projects/infvr/infvr-efforts.ts";
import type { EffortsFile } from "../projects/infvr/infvr-efforts.ts";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  DEFAULT_BASE_URL,
  PREFILL,
  normalizeBaseUrl,
  parseCatalog,
  resolveCapacityOverrides,
  resolveInfvrBaseUrl,
  splitCatalog,
  toModelConfigs,
  mergeSettings,
} from "../projects/infvr/infvr-catalog.ts";
import type { CatalogEntry } from "../projects/infvr/infvr-catalog.ts";

const PROVIDER_ID = "infvr";
const PROVIDER_NAME = "InfVR";
const STARTUP_TIMEOUT_MS = 3000;
const COMMAND_TIMEOUT_MS = 10_000;
// Shared with the LM Studio provider: ~/.pi/agent/efforts.json (or $INFVR_EFFORTS_FILE /
// $LM_STUDIO_EFFORTS_FILE) — see ~/.pi/agent/EFFORTS.md.
const EFFORTS_URL = infvrEffortsFileUrl(import.meta.url);

/** All InfVR chat models speak the OpenAI-compatible completions API. */
type InfvrApi = "openai-completions";

interface InfvrSettings {
  baseUrl?: string;
  apiKey?: string;
}

function settingsFile(): string {
  return path.join(getAgentDir(), "settings.json");
}

/**
 * Read pi's settings.json straight from disk. `pi.getSettings()` cannot be used here:
 * it is an "action method" that throws "Extension runtime not initialized" while the
 * extension factory is still loading. Reading the file keeps load-time and
 * command-time access symmetric.
 */
async function readSettingsFile(): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(await fs.readFile(settingsFile(), "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The optional access key (settings.json -> infvr.apiKey); blank when unset. */
function readInfvrApiKey(settings: Record<string, unknown>): string {
  const raw = settings.infvr as InfvrSettings | undefined;
  return typeof raw?.apiKey === "string" ? raw.apiKey.trim() : "";
}

/** Fetch the gateway catalog, keeping the per-model context length InfVR publishes. */
async function fetchCatalog(baseUrl: string, apiKey: string, signal: AbortSignal): Promise<CatalogEntry[]> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (apiKey !== "") headers.authorization = `Bearer ${apiKey}`;
  const response = await fetch(`${baseUrl}/models`, { signal, headers });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${baseUrl}/models`);
  const entries = parseCatalog(await response.json());
  if (entries.length === 0) throw new Error("no models reported");
  return entries;
}

function authFile(): string {
  return path.join(getAgentDir(), "auth.json");
}

async function readAuthFile(): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(authFile(), "utf8"));
  } catch {
    return {};
  }
}

/** Write auth.json atomically, preserving every provider entry; mode 0600 like pi's own. */
async function persistAuthFile(auth: Record<string, unknown>): Promise<void> {
  const file = authFile();
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(auth, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await fs.rename(tmp, file);
}

/**
 * Store a dummy InfVR credential in auth.json when none is usable. pi only
 * marks a provider "configured" synchronously at registration when a stored
 * credential already exists — LM Studio has one from /login, InfVR did not,
 * so hasConfiguredAuth("infvr") lagged an async refresh and pi rejected the
 * saved/session model on restart, falling back to the first available model.
 * Non-fatal: the provider still works without it (just with the race).
 */
async function ensureStoredCredential(apiKey: string): Promise<void> {
  try {
    const { auth, changed } = ensureInfvrCredential(await readAuthFile(), { configuredKey: apiKey });
    if (changed) await persistAuthFile(auth);
  } catch {
    // leave auth.json untouched; resolve() still falls back to the dummy
  }
}

/**
 * Save the last-used InfVR model as the global default. pi's /model selector
 * only writes defaultProvider/defaultModel on Ctrl+S; a plain Enter selection
 * is session-only, so without this a fresh restart falls back to the first
 * available model. Skips the write when the default already matches.
 * Non-fatal: a failed save must never break the model switch itself.
 */
async function persistLastUsedModel(model: { provider?: unknown; id?: unknown }): Promise<void> {
  try {
    const patch = lastUsedPatch(model);
    if (!patch) return;
    const existing = await readSettingsFile();
    if (!needsDefaultWrite(existing, patch)) return;
    await persistInfvrSettings(patch);
  } catch {
    // keep the switch; the next selection retries the save
  }
}

/**
 * Save the last-used thinking level for an InfVR model as its startup level
 * (settings.json -> modelThinkingLevels["infvr/<id>"]). pi reads this key
 * before the global defaultThinkingLevel and the built-in "medium" fallback
 * on launch and on model switches, so the next session restores the level
 * the user last used for that model. Skips the write when the stored value
 * already matches. Non-fatal: a failed save must never break the switch.
 */
async function persistLastUsedThinking(
  model: { provider?: unknown; id?: unknown },
  level: unknown,
): Promise<void> {
  try {
    const patch = lastThinkingPatch(model, level);
    if (!patch) return;
    const existing = await readSettingsFile();
    if (!needsThinkingWrite(existing, patch)) return;
    await persistInfvrSettings(patch);
  } catch {
    // keep the switch; the next level change retries the save
  }
}

/** Write pi's settings.json, preserving every key the extension does not own. */
async function persistInfvrSettings(patch: Record<string, unknown>): Promise<void> {
  const file = settingsFile();
  // Missing or unreadable file: start from empty rather than clobbering anything.
  const existing = await readSettingsFile();
  const merged = mergeSettings(existing, patch);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  await fs.rename(tmp, file);
}

export default async (pi: ExtensionAPI) => {
  const settings = await readSettingsFile();
  // $INFVR_BASE_URL > settings.json (infvr.baseUrl) > DEFAULT_BASE_URL.
  const current = { baseUrl: resolveInfvrBaseUrl(process.env.INFVR_BASE_URL, settings), apiKey: readInfvrApiKey(settings) };
  await ensureStoredCredential(current.apiKey);

  // Pre-fetch at startup so models are already listed when /model opens.
  // Non-fatal: if the gateway is down, the refresh retries when /model opens.
  let initial: Model<InfvrApi>[] = [];
  const stamp = (entries: CatalogEntry[], baseUrl: string, efforts?: EffortsFile): Model<InfvrApi>[] =>
    toModelConfigs(entries, resolveCapacityOverrides(process.env), efforts).map((model) => ({
      ...model,
      // Native pi-ai Model requires api/provider/baseUrl stamped per model.
      api: "openai-completions" as const,
      provider: PROVIDER_ID,
      baseUrl,
    }));

  try {
    const entries = await fetchCatalog(current.baseUrl, current.apiKey, AbortSignal.timeout(STARTUP_TIMEOUT_MS));
    const shown = splitCatalog(entries).shown;
    // Auto-create/backfill efforts entries for the live ids (shared file with LM Studio);
    // never throws — a failed load just means the default entry is used in memory.
    const efforts = await ensureModels(EFFORTS_URL, shown.map((entry) => entry.id));
    initial = stamp(shown, current.baseUrl, efforts);
  } catch {
    // leave empty; the picker refresh will retry
  }

  const register = (baseUrl: string, apiKey: string) => {
    // Native registration (not the legacy form): the custom ApiKeyAuth in
    // projects/infvr/infvr-auth.ts owns login/check/resolve. The loopback gateway ignores
    // auth, so login stores a dummy key without prompting and resolve falls back to it
    // whenever the stored key is empty — an empty stored key can never make the provider
    // "unconfigured" again (pi's default /login stores whatever is typed, including "").
    pi.registerProvider(
      createProvider<InfvrApi>({
        id: PROVIDER_ID,
        name: PROVIDER_NAME,
        baseUrl,
        auth: { apiKey: createInfvrApiKeyAuth({ apiKey }) },
        models: initial, // startup baseline; refreshes replace entries by model id
        api: openAICompletionsApi(),
        // Fetch errors propagate to modelRegistry.refresh (reported by /infvr); nothing is
        // published on failure, so the previous list is kept instead of being dropped.
        fetchModels: async (context) => {
          const entries = await fetchCatalog(baseUrl, apiKey, context.signal);
          const shown = splitCatalog(entries).shown;
          const efforts = await ensureModels(EFFORTS_URL, shown.map((entry) => entry.id));
          return stamp(shown, baseUrl, efforts);
        },
      }),
    );
  };

  register(current.baseUrl, current.apiKey);

  // Persist the last-used InfVR model on every switch (Enter or cycle), so a
  // fresh restart restores it instead of falling back to the first model.
  // Fires only when the model actually changes; initial startup selection
  // does not emit model_select, so no spurious write happens at load.
  pi.on("model_select", async (event, ctx) => {
    await persistLastUsedModel(event.model);
    // Also record the effective level for the new model: a switch that keeps
    // the same level emits no thinking_level_select, and the carried-over
    // level would otherwise be lost on the next launch.
    await persistLastUsedThinking(event.model, ctx.thinkingLevel);
  });

  // Persist the last-used thinking level per InfVR model on every change
  // (shift+tab, /thinking, or a switch that clamps/restores the level), so a
  // fresh restart restores it instead of falling back to "medium". Fires only
  // when the effective level actually changes; during a model switch the
  // agent state already points at the new model, so ctx.model is correct.
  pi.on("thinking_level_select", async (event, ctx) => {
    await persistLastUsedThinking(ctx.model, event.level);
  });

  pi.registerCommand("infvr", {
    description: "Point pi at an InfVR endpoint and re-read its model list",
    handler: async (_args, ctx) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), COMMAND_TIMEOUT_MS);
      try {
        const entered = await ctx.ui.editor("InfVR base URL", current.baseUrl === DEFAULT_BASE_URL ? PREFILL + "8788/v1" : current.baseUrl);
        if (entered === undefined) return; // cancelled

        let baseUrl: string;
        try {
          baseUrl = normalizeBaseUrl(entered);
        } catch (error) {
          ctx.ui.notify(`InfVR: ${error instanceof Error ? error.message : String(error)}`, "error");
          return;
        }

        // Validate before persisting, so a typo cannot lock pi out of its own config.
        let entries: CatalogEntry[];
        try {
          entries = await fetchCatalog(baseUrl, current.apiKey, controller.signal);
        } catch (error) {
          ctx.ui.notify(
            `InfVR: cannot reach ${baseUrl} (${error instanceof Error ? error.message : String(error)}). Config unchanged.`,
            "error",
          );
          return;
        }

        const { shown, hidden } = splitCatalog(entries);
        const efforts = await ensureModels(EFFORTS_URL, shown.map((entry) => entry.id));
        await persistInfvrSettings({ infvr: { baseUrl, apiKey: current.apiKey } });
        current = { baseUrl, apiKey: current.apiKey };
        initial = stamp(shown, baseUrl, efforts);
        register(baseUrl, current.apiKey);

        await ctx.modelRegistry.refresh({
          providers: [PROVIDER_ID],
          allowNetwork: true,
          force: true,
          signal: controller.signal,
        });

        const summary =
          shown.length > 0
            ? `InfVR: ${shown.length} model(s) available — open /model to pick one`
            : "InfVR: no chat models found at this endpoint";
        ctx.ui.notify(`${summary}\nSaved to settings.json: ${baseUrl}`, "info");
        if (hidden.length > 0) {
          ctx.ui.notify(
            `InfVR: hid ${hidden.length} non-chat model(s): ${hidden.map((h) => h.id).join(", ")}`,
            "info",
          );
        }
      } catch (error) {
        ctx.ui.notify(`InfVR setup failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      } finally {
        clearTimeout(timer);
      }
    },
  });
};
