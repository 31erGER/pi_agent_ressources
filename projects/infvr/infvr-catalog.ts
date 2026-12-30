// InfVR catalog logic — pure module, deliberately free of any `pi` imports so it stays
// unit-testable in isolation (see ./infvr.test.mjs). The pi-specific wiring lives in
// ~/.pi/agent/extensions/infvr.ts and imports from here.
import { DEFAULT_ENTRY, entryToThinkingLevelMap } from "./infvr-efforts.ts";
import type { EffortsFile } from "./infvr-efforts.ts";

/** Prefilled into the `/infvr` editor so the user only has to complete the port. */
export const PREFILL = "http://127.0.0.1:";

/** Default InfVR model endpoint. Port 8788 is the gateway; 8787 is the control plane and has no /v1. */
export const DEFAULT_BASE_URL = "http://127.0.0.1:8788/v1";

const DEFAULT_CONTEXT_WINDOW = 32768;
const DEFAULT_MAX_TOKENS = 8192;

/**
 * Model-id patterns that are not chat models. InfVR lists every listed preset name
 * verbatim, including VAE components, ASR models and directory-name artifacts.
 * Matched against lowercased id segments so "qwen3-asr-1.7b" is caught without
 * false-positiving on chat models carrying quantisation suffixes.
 */
const NON_CHAT_SEGMENTS = new Set([
  "vae",
  "asr",
  "whisper",
  "embed",
  "embeddings",
  "embedding",
  "tts",
  "rerank",
  "reranker",
  "ocr",
  "clip",
  "sd",
  "sdxl",
]);

const EXTRA_NON_CHAT_SEGMENTS = ["xtts"];

/** Exact ids that are never chat models (they are artifacts of how InfVR lists presets). */
const NON_CHAT_EXACT = new Set(["models", "vae", "root", "default"]);

/** InfVR's own routing aliases. Never hidden, even if they look unusual. */
const ALWAYS_KEEP = new Set(["local-default", "active"]);

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

/** Hosts that are meaningless without an explicit port (an empty port would mean 80). */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);

export interface ModelConfigOverrides {
  contextWindow?: number;
  maxTokens?: number;
}

/**
 * One catalog entry as pi needs it: the model id plus the context length InfVR
 * reported for it, if any. `contextWindow` is absent (not a guess) whenever the
 * gateway published no usable value — InfVR omits every context field for names
 * that are not presets with a known length.
 */
export interface CatalogEntry {
  id: string;
  contextWindow?: number;
}

/**
 * Read the optional capacity overrides from the environment.
 *
 * InfVR publishes each preset's context length, but publishes **no** max-output figure at
 * all, so the output cap can never come from the gateway. These two vars are the only way
 * to steer it: `INFVR_MAX_TOKENS` caps completions, `INFVR_CONTEXT_WINDOW` overrides even
 * the published length (useful when the engine is started with a smaller context than the
 * preset advertises). Anything unusable is dropped so a typo cannot shrink a model silently.
 */
export function resolveCapacityOverrides(env: Record<string, string | undefined> = {}): ModelConfigOverrides {
  const overrides: ModelConfigOverrides = {};
  const contextWindow = toTokenCount(env.INFVR_CONTEXT_WINDOW === undefined ? undefined : Number(env.INFVR_CONTEXT_WINDOW.trim()));
  const maxTokens = toTokenCount(env.INFVR_MAX_TOKENS === undefined ? undefined : Number(env.INFVR_MAX_TOKENS.trim()));
  if (contextWindow !== undefined) overrides.contextWindow = contextWindow;
  if (maxTokens !== undefined) overrides.maxTokens = maxTokens;
  return overrides;
}

/** InfVR publishes the known context length under three equivalent field names. */
const CONTEXT_FIELDS = ["context_window", "context_length", "max_model_len"] as const;

/** Only a positive safe integer is a usable token count; everything else is ignored. */
function toTokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function isPlainObjectish(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extract `{ id, contextWindow? }` from a raw `GET /v1/models` body.
 *
 * InfVR's listing carries the preset's context length as `max_model_len`,
 * `context_length` and `context_window` (same value in all three) whenever it knows
 * it, so pi can use the real number instead of a fixed default. Malformed bodies
 * degrade to an empty list rather than throwing, so a broken gateway response can
 * never take the extension down.
 */
export function parseCatalog(body: unknown): CatalogEntry[] {
  const data = isPlainObjectish(body) ? body.data : undefined;
  if (!Array.isArray(data)) return [];

  const entries: CatalogEntry[] = [];
  for (const raw of data) {
    if (!isPlainObjectish(raw)) continue;
    const id = raw.id;
    if (typeof id !== "string" || id === "") continue;

    const contextWindow = CONTEXT_FIELDS.map((field) => toTokenCount(raw[field])).find(
      (value) => value !== undefined,
    );
    entries.push(contextWindow === undefined ? { id } : { id, contextWindow });
  }
  return entries;
}

/**
 * Normalise a user-entered endpoint into a base URL pi can append `/chat/completions` to.
 * Throws on anything unusable — importantly it REJECTS the bare `http://127.0.0.1:` prefill,
 * because Node would otherwise silently resolve the empty port to 80.
 */
export function normalizeBaseUrl(input: string): string {
  const trimmed = (input ?? "").trim();
  if (trimmed === "") throw new Error("Base URL is empty — enter something like http://127.0.0.1:8788/v1");

  const withScheme = SCHEME_RE.test(trimmed) ? trimmed : `http://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Not a valid URL: "${trimmed}" — expected http://127.0.0.1:8788/v1`);
  }

  if (!url.hostname) throw new Error(`Not a valid URL: "${trimmed}" — no host found`);

  // Node parses both "http://127.0.0.1:" and "http://127.0.0.1" to an empty port, which
  // then silently means 80. Local inference always needs an explicit port, so refuse instead.
  if (url.port === "" && LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error("Missing port — complete the URL, e.g. http://127.0.0.1:8788/v1");
  }

  const path = url.pathname.replace(/\/+$/, "");
  // Append /v1 only when nothing meaningful is there yet; keep explicit proxy prefixes.
  url.pathname = path === "" ? "/v1" : path;
  return url.toString().replace(/\/$/, "");
}

/**
 * Resolve the InfVR model endpoint:
 *   1. `$INFVR_BASE_URL` (env var — e.g. a second gateway or the e2e mock)
 *   2. `settings.json` -> `infvr.baseUrl` (persisted by `/infvr`)
 *   3. {@link DEFAULT_BASE_URL}
 * Non-empty values pass through {@link normalizeBaseUrl}; a value it rejects (bare prefill,
 * empty loopback port) falls through to the next source instead of locking pi out.
 */
export function resolveInfvrBaseUrl(
  envRaw: string | undefined,
  settings: Record<string, unknown> | null | undefined,
): string {
  const block =
    typeof settings?.infvr === "object" && settings.infvr !== null
      ? (settings.infvr as Record<string, unknown>)
      : undefined;
  const candidates: Array<string | undefined> = [envRaw, block?.baseUrl as string | undefined];
  for (const raw of candidates) {
    if (typeof raw !== "string" || raw.trim() === "") continue;
    try {
      return normalizeBaseUrl(raw);
    } catch {
      // rejected value — try the next source
    }
  }
  return DEFAULT_BASE_URL;
}

/** True when a model id looks like a non-chat model rather than an LLM. */
export function isProbablyNonChat(id: string): boolean {
  const lower = (id ?? "").toLowerCase();
  if (ALWAYS_KEEP.has(lower)) return false;
  if (NON_CHAT_EXACT.has(lower)) return true;
  // Split on separators; keep dots inside version-ish tokens ("qwen3.8-27b" -> one token).
  const segments = lower.split(/[-_/:\s]+/).filter((s) => s !== "");
  return segments.some((segment) => NON_CHAT_SEGMENTS.has(segment) || EXTRA_NON_CHAT_SEGMENTS.includes(segment));
}

/** Why an id was filtered out; `undefined` when it is kept. */
function hideReason(id: string): string | undefined {
  if (isProbablyNonChat(id)) return "not a chat model";
  return undefined;
}

export interface CatalogSplit<T> {
  /** Kept models, in gateway order, carrying through whatever the input held (id or context). */
  shown: T[];
  hidden: Array<{ id: string; reason: string }>;
}

/**
 * Split a raw catalog into what pi should offer and what was filtered, so filtering is
 * never silent: the caller reports `hidden` back to the user.
 *
 * Accepts bare ids or parsed {@link CatalogEntry} items and passes the kept items through
 * untouched, so a caller that parsed context lengths does not lose them here.
 */
export function splitCatalog<T extends string | CatalogEntry>(items: T[]): CatalogSplit<T> {
  const shown: T[] = [];
  const hidden: Array<{ id: string; reason: string }> = [];
  for (const item of items ?? []) {
    const id = typeof item === "string" ? item : item.id;
    const reason = hideReason(id);
    if (reason === undefined) shown.push(item);
    else hidden.push({ id, reason });
  }
  return { shown, hidden };
}

/**
 * OpenAI-compatible chat compat for InfVR models. `supportsReasoningEffort` is what makes
 * pi-ai's openai-completions builder send `reasoning_effort` in the request body (it requires
 * BOTH `model.reasoning` and this flag); the values come from the shared efforts.json.
 * The InfVR gateway passes the field through to the engine unchanged (radiance consumes it
 * via its preset's `reasoning-effort` / `reasoning-effort-map` params).
 */
export const REASONING_EFFORT_COMPAT = { supportsReasoningEffort: true } as const;

export interface ModelConfig {
  id: string;
  name: string;
  input: Array<"text" | "image">;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  reasoning: boolean;
  compat: typeof REASONING_EFFORT_COMPAT;
  /** pi thinking level -> value sent as `reasoning_effort` (null = level disabled/hidden). */
  thinkingLevelMap: Record<string, string | null>;
  contextWindow: number;
  maxTokens: number;
}

/** Accept either a bare id or a parsed catalog entry, so callers stay simple. */
function asEntry(entry: string | CatalogEntry): CatalogEntry {
  return typeof entry === "string" ? { id: entry } : entry;
}

/**
 * Map catalog entries to pi `Model` configs.
 *
 * Context length precedence: explicit override > the value InfVR published for that
 * specific model > `DEFAULT_CONTEXT_WINDOW`. InfVR reports max output tokens nowhere,
 * so the output cap is the only genuinely assumed number; it is clamped to the
 * context window so pi can never ask the engine for more output than the model holds.
 *
 * Reasoning effort: every InfVR chat model is a reasoning model — the gateway forwards
 * a top-level `reasoning_effort` to whichever engine serves the preset (OpenAI-, vLLM-,
 * llama.cpp- and Radiance-flavoured requests all carry it; radiance remaps values via its
 * preset's `reasoning-effort-map`). `efforts` (the shared ~/.pi/agent/efforts.json map)
 * supplies the per-level values; ids missing from it get `DEFAULT_ENTRY`, and a `null`
 * level hides that level from pi's thinking-level UI and is never sent.
 */
export function toModelConfigs(
  entries: Array<string | CatalogEntry>,
  overrides: ModelConfigOverrides = {},
  efforts?: EffortsFile,
): ModelConfig[] {
  return (entries ?? []).map((item) => {
    const entry = asEntry(item);
    const contextWindow = overrides.contextWindow ?? entry.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
    const requestedMaxTokens = overrides.maxTokens ?? DEFAULT_MAX_TOKENS;
    return {
      id: entry.id,
      name: entry.id,
      input: ["text"] as Array<"text" | "image">,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: true,
      compat: REASONING_EFFORT_COMPAT,
      thinkingLevelMap: entryToThinkingLevelMap(efforts?.[entry.id] ?? DEFAULT_ENTRY),
      contextWindow,
      // Leave at least one token of room for the prompt inside the window.
      maxTokens: Math.min(requestedMaxTokens, contextWindow - 1),
    };
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Merge a patch into pi's settings without ever dropping keys the extension does not own.
 * Plain objects merge recursively; arrays and scalars replace. The input is not mutated.
 */
export function mergeSettings<T extends Record<string, unknown>>(
  existing: T | null | undefined,
  patch: Record<string, unknown>,
): T & Record<string, unknown> {
  const base: Record<string, unknown> = isPlainObject(existing) ? { ...existing } : {};

  const mergeInto = (target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...target };
    for (const [key, value] of Object.entries(source)) {
      out[key] = isPlainObject(value) && isPlainObject(out[key])
        ? mergeInto(out[key] as Record<string, unknown>, value)
        : value;
    }
    return out;
  };

  return mergeInto(base, patch) as T & Record<string, unknown>;
}
