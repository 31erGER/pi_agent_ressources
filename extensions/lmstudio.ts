/**
 * LM Studio provider: discovers chat models from a running LM Studio server
 * (default http://localhost:1234) so they appear in /model without a manual
 * models.json entry.
 *
 * - Model list comes from the native GET /api/v0/models endpoint (rich
 *   metadata: loaded state, context size). Falls back to the OpenAI-compatible
 *   GET /v1/models list when the native endpoint is unavailable.
 * - Chat models only: "llm" and "vlm" entries. Embedding and image-generation
 *   models are skipped.
 * - Context window: exact `loaded_context_length` for loaded models; for
 *   not-loaded models the model's max context clamped to
 *   $LM_STUDIO_CONTEXT_WINDOW (default 125000), since LM Studio loads
 *   on-demand at the context size configured in the app.
 * - Max output tokens: $LM_STUDIO_MAX_TOKENS (default 32768), clamped below
 *   the context window to prevent compaction/summarization truncation with
 *   thinking/reasoning models.
 * - Server URL precedence: $LM_STUDIO_BASE_URL > settings.json lmstudio.baseUrl
 *   (set via /lmstudio) > default http://localhost:1234.
 * - Auth: registered as a native pi-ai provider with a custom ApiKeyAuth
 *   (projects/lmstudio/lmstudio-auth.ts). LM Studio ignores auth; /login lmstudio
 *   stores a dummy key without prompting and an empty stored key self-heals, so
 *   logging in can never make the provider's models unreachable (pi bug 2026-12-18).
 *
 * /lmstudio (re)configures the endpoint: prompts with the current URL prefilled
 * (or takes the URL as an argument), validates against the live server, persists to
 * settings.json (unless $LM_STUDIO_BASE_URL overrides), re-registers the provider
 * and refreshes the model list. Logic: projects/lmstudio/lmstudio-connect.ts.
 *
 * Effort mapping (~/.pi/agent/efforts.json, documented in ~/.pi/agent/EFFORTS.md):
 *   Per-model map of pi thinking levels (off|minimal|low|medium|high|xhigh|max) to the
 *   `reasoning_effort` value sent in the request JSON. A default entry is auto-created
 *   for every newly loaded model; user edits win, missing levels are backfilled with
 *   the defaults, stale entries are kept, null disables a level. LM Studio 0.4.28
 *   supported values: none, minimal, low, medium, high, xhigh. Only applies to models
 *   detected as reasoning (thinkingLevelMap + supportsReasoningEffort); plain models
 *   never receive the field. Override the path via $LM_STUDIO_EFFORTS_FILE.
 *   Logic: projects/lmstudio/lmstudio-efforts.ts (unit-tested).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createProvider, openAICompletionsApi } from "@earendil-works/pi-ai";
import type { Model } from "@earendil-works/pi-ai";
import { promises as fs } from "node:fs";
import path from "node:path";
import { ensureModels, entryToThinkingLevelMap, effortsFileUrl } from "../projects/lmstudio/lmstudio-efforts.ts";
import type { EffortsFile } from "../projects/lmstudio/lmstudio-efforts.ts";
import { createLmStudioApiKeyAuth } from "../projects/lmstudio/lmstudio-auth.ts";
import { mergeSettings, normalizeEndpoint, resolveBaseUrl } from "../projects/lmstudio/lmstudio-connect.ts";

/** All LM Studio chat models speak the OpenAI-compatible completions API. */
type LmApi = "openai-completions";

const PROVIDER_ID = "lmstudio";
const DEFAULT_CONTEXT_WINDOW = 125000;
const DEFAULT_MAX_TOKENS = 65536;
const STARTUP_TIMEOUT_MS = 3000;
const EFFORTS_URL = effortsFileUrl(import.meta.url); // ~/.pi/agent/efforts.json (or $LM_STUDIO_EFFORTS_FILE); see EFFORTS.md

const REASONING_MODEL_PATTERNS = [
  /qwen\s*3/i,
  /qwen\s*4/i,
  /qwq/i,
  /deepseek-r1/i,
  /reasoning/i,
  /thinking/i,
];

interface LmStudioV1Model {
  key?: string;
  loaded_instances?: { id?: string }[];
  capabilities?: {
    reasoning?: {
      allowed_options?: string[];
    };
  };
}

interface LmStudioModel {
  id: string;
  type?: string; // "llm" | "vlm" | "embeddings" | ...
  publisher?: string; // "LLMs" | "Image" | "Embedding" | ...
  state?: string; // "loaded" | "not-loaded"
  max_context_length?: number;
  loaded_context_length?: number;
  capabilities?: string[];
}

function settingsFile(): string {
  return path.join(getAgentDir(), "settings.json");
}

/**
 * Read pi's settings.json straight from disk. `pi.getSettings()` cannot be used here:
 * it is an action method that throws before the extension runtime is initialized.
 * Anything unreadable or malformed degrades to {} (then the defaults apply).
 */
async function readSettingsFile(): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(settingsFile(), "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Write pi's settings.json, preserving every key the extension does not own. */
async function persistSettings(patch: Record<string, unknown>): Promise<void> {
  const file = settingsFile();
  const existing = await readSettingsFile();
  const merged = mergeSettings(existing, patch);
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  await fs.rename(tmp, file);
}

/** Chat API base for a root URL (LM Studio serves the chat API under <root>/v1). */
function chatBaseUrl(root: string): string {
  return `${root}/v1`;
}

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function isReasoningModel(entry: LmStudioModel): boolean {
  if (entry.capabilities?.includes("reasoning") || entry.capabilities?.includes("thinking")) {
    return true;
  }
  return REASONING_MODEL_PATTERNS.some((pattern) => pattern.test(entry.id));
}

async function fetchReasoningModelIds(base: string, signal: AbortSignal): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    const res = await fetch(`${base}/api/v1/models`, { signal });
    if (!res.ok) return ids;
    const payload = (await res.json()) as { models?: LmStudioV1Model[] };
    if (!Array.isArray(payload.models)) return ids;
    for (const model of payload.models) {
      if ((model.capabilities?.reasoning?.allowed_options?.length ?? 0) === 0) continue;
      if (typeof model.key === "string" && model.key.length > 0) ids.add(model.key);
      for (const inst of model.loaded_instances ?? []) {
        if (typeof inst.id === "string" && inst.id.length > 0) ids.add(inst.id);
      }
    }
  } catch {
    // Best-effort enrichment; primary catalog fetch handles abort/errors.
  }
  return ids;
}

function enrichReasoningCapabilities(
  entries: LmStudioModel[],
  reasoningIds: Set<string>,
): LmStudioModel[] {
  if (reasoningIds.size === 0) return entries;
  return entries.map((entry) => {
    if (!reasoningIds.has(entry.id) || entry.capabilities?.includes("reasoning")) return entry;
    return { ...entry, capabilities: [...(entry.capabilities ?? []), "reasoning"] };
  });
}

async function fetchCatalog(base: string, signal: AbortSignal): Promise<LmStudioModel[]> {
  const reasoningIdsPromise = fetchReasoningModelIds(base, signal);
  try {
    const res = await fetch(`${base}/api/v0/models`, { signal });
    if (res.ok) {
      const payload = (await res.json()) as { data?: LmStudioModel[] };
      if (Array.isArray(payload.data)) {
        return enrichReasoningCapabilities(payload.data, await reasoningIdsPromise);
      }
    }
    throw new Error(`HTTP ${res.status}`);
  } catch (error) {
    if (signal.aborted) throw error;
    // Fallback: OpenAI-compatible list (no metadata).
    const res = await fetch(`${base}/v1/models`, { signal });
    if (!res.ok) {
      throw new Error(
        `LM Studio at ${base} is unreachable (HTTP ${res.status}). Is the server running?`,
      );
    }
    const payload = (await res.json()) as { data?: { id: string }[] };
    if (!Array.isArray(payload.data)) {
      throw new Error(`Unexpected response from ${base}/v1/models`);
    }
    const entries = payload.data.filter((m) => typeof m.id === "string").map((m) => ({ id: m.id }));
    return enrichReasoningCapabilities(entries, await reasoningIdsPromise);
  }
}

// OpenAI-compatible chat compat; reasoning models additionally get
// `reasoning_effort` support (values come from the efforts.json mapping).
const PLAIN_COMPAT = {
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: false,
  supportsUsageInStreaming: true,
  supportsStrictMode: false,
  maxTokensField: "max_tokens",
};
const REASONING_EFFORT_COMPAT = { ...PLAIN_COMPAT, supportsReasoningEffort: true };

function isChatModelEntry(entry: LmStudioModel): boolean {
  if (typeof entry.id !== "string" || entry.id.length === 0) return false;
  const type = entry.type ?? "llm";
  if (type !== "llm" && type !== "vlm") return false; // skip embeddings & co.
  return entry.publisher !== "Image"; // skip image-generation models
}

function chatModelIds(catalog: LmStudioModel[]): string[] {
  return catalog.filter(isChatModelEntry).map((entry) => entry.id);
}

function toModelConfig(entry: LmStudioModel, efforts: EffortsFile | undefined, chatBase: string): Model<LmApi> | null {
  if (!isChatModelEntry(entry)) return null;
  const type = entry.type ?? "llm";

  const loaded = entry.state === "loaded";
  let contextWindow: number;
  if (loaded && entry.loaded_context_length && entry.loaded_context_length > 0) {
    contextWindow = entry.loaded_context_length; // exact, measured
  } else {
    const cap = envInt("LM_STUDIO_CONTEXT_WINDOW", DEFAULT_CONTEXT_WINDOW);
    contextWindow = Math.min(entry.max_context_length ?? cap, cap);
  }
  const maxTokens = Math.min(envInt("LM_STUDIO_MAX_TOKENS", DEFAULT_MAX_TOKENS), contextWindow - 1);
  const reasoning = isReasoningModel(entry);

  return {
    id: entry.id,
    name: entry.id,
    // Native pi-ai Model requires api/provider/baseUrl stamped per model.
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl: chatBase,
    reasoning,
    input: type === "vlm" ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens,
    compat: reasoning ? REASONING_EFFORT_COMPAT : PLAIN_COMPAT,
    // Reasoning models only: per-level `reasoning_effort` values from efforts.json
    // (missing/null level -> null -> level hidden from the UI, never sent).
    ...(reasoning ? { thinkingLevelMap: entryToThinkingLevelMap(efforts?.[entry.id]) } : {}),
  };
}

function toConfigs(catalog: LmStudioModel[], efforts: EffortsFile, chatBase: string): Model<LmApi>[] {
  return catalog
    .map((entry) => toModelConfig(entry, efforts, chatBase))
    .filter((m): m is Model<LmApi> => m !== null);
}

export default async (pi: ExtensionAPI) => {
  // Resolve the endpoint once at load: $LM_STUDIO_BASE_URL > settings.json
  // lmstudio.baseUrl (set via /lmstudio) > default http://localhost:1234.
  let currentRoot = resolveBaseUrl(process.env.LM_STUDIO_BASE_URL, await readSettingsFile());

  // Pre-fetch at startup so models are already listed when /model opens.
  // Non-fatal: if the server is down, the refresh retries when /model opens.
  let initial: Model<LmApi>[] = [];
  try {
    const signal = AbortSignal.timeout(STARTUP_TIMEOUT_MS);
    const catalog = await fetchCatalog(currentRoot, signal);
    initial = toConfigs(catalog, await ensureModels(EFFORTS_URL, chatModelIds(catalog)), chatBaseUrl(currentRoot));
  } catch {
    // leave empty; the picker refresh will retry
  }

  // Native provider registration (not the legacy form): the custom ApiKeyAuth in
  // projects/lmstudio/lmstudio-auth.ts owns login/check/resolve. LM Studio is a local
  // server that ignores auth, so login stores a dummy key without prompting and resolve
  // falls back to it whenever the stored key is empty — a stored empty key can never
  // unconfigure the provider again (pi's default /login stores whatever is typed).
  // register() is called again after load when /lmstudio switches the endpoint:
  // pi applies post-load registrations immediately, replacing provider + models.
  const register = (root: string, models: Model<LmApi>[]) => {
    pi.registerProvider(
      createProvider<LmApi>({
        id: PROVIDER_ID,
        name: "LM Studio",
        baseUrl: chatBaseUrl(root),
        auth: { apiKey: createLmStudioApiKeyAuth() },
        models, // startup baseline; refreshes replace entries by model id
        api: openAICompletionsApi(),
        // Dynamic catalog: createProvider restores the persisted list before the network
        // phase and skips this hook when !allowNetwork. Fetch errors propagate to
        // modelRegistry.refresh (reported by /lmstudio); nothing is published on failure,
        // so the previous list is kept instead of being dropped.
        fetchModels: async (context) => {
          const catalog = await fetchCatalog(root, context.signal);
          return toConfigs(catalog, await ensureModels(EFFORTS_URL, chatModelIds(catalog)), chatBaseUrl(root));
        },
      }),
    );
  };
  register(currentRoot, initial);

  pi.registerCommand("lmstudio", {
    description: "Set the LM Studio endpoint (prefilled) and re-read the model list",
    handler: async (args, ctx) => {
      // v1.6: /lmstudio is counted by the global command tracker in stats.ts
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        // 1. Target URL: command argument, else an interactive prompt prefilled
        //    with the current endpoint (Enter on the prefill = re-check as-is).
        const typed = (args ?? "").trim();
        const entered = typed !== "" ? typed : await ctx.ui.editor("LM Studio base URL", currentRoot);
        if (entered === undefined) return; // cancelled — leave config untouched
        let root: string;
        try {
          root = normalizeEndpoint(entered);
        } catch (error) {
          ctx.ui.notify(`LM Studio: ${error instanceof Error ? error.message : String(error)}`, "error");
          return;
        }

        // 2. Validate against the live server before persisting anything.
        let catalog: LmStudioModel[];
        try {
          catalog = await fetchCatalog(root, controller.signal);
        } catch (error) {
          ctx.ui.notify(
            `LM Studio: ${error instanceof Error ? error.message : String(error)} — endpoint not saved`,
            "error",
          );
          return;
        }

        // 3. Persist to settings.json — but $LM_STUDIO_BASE_URL always wins at
        //    startup, so warn instead of writing a value that would never apply.
        const envOverride = (process.env.LM_STUDIO_BASE_URL ?? "").trim();
        if (envOverride === "") {
          await persistSettings({ lmstudio: { baseUrl: root } });
        }
        currentRoot = root;

        // 4. Re-register with the validated catalog, then refresh the registry
        //    snapshot so /model shows the new endpoint's models immediately.
        register(
          root,
          toConfigs(catalog, await ensureModels(EFFORTS_URL, chatModelIds(catalog)), chatBaseUrl(root)),
        );
        await ctx.modelRegistry.refresh({
          providers: [PROVIDER_ID],
          allowNetwork: true,
          force: true,
          signal: controller.signal,
        });
        const models = ctx.modelRegistry
          .getAvailable()
          .filter((m) => m.provider === PROVIDER_ID);
        const note = envOverride !== "" ? " (note: $LM_STUDIO_BASE_URL overrides this at startup)" : "";
        ctx.ui.notify(
          models.length > 0
            ? `LM Studio: ${models.length} model(s) at ${root} — open /model to pick one${note}`
            : `LM Studio: no chat models found at ${root}${note}`,
          "info",
        );
      } catch (error) {
        ctx.ui.notify(
          `LM Studio command failed: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      } finally {
        clearTimeout(timer);
      }
    },
  });
};
