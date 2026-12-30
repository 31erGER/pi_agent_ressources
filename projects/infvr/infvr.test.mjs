// Unit tests for the InfVR provider catalog logic (pure module, no pi imports).
// Run: node --test /home/julian/.pi/agent/projects/infvr/infvr.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_BASE_URL,
  PREFILL,
  normalizeBaseUrl,
  isProbablyNonChat,
  splitCatalog,
  toModelConfigs,
  mergeSettings,
  parseCatalog,
  resolveCapacityOverrides,
} from "./infvr-catalog.ts";

// Real ids observed live from `GET http://127.0.0.1:8788/v1/models` on 2026-12-18.
const LIVE_IDS = [
  "models",
  "myqwen3.8-27b",
  "qwen3-asr-1.7b",
  "qwen3.8-27b",
  "qwen3.8-27b-dflash2-fp8",
  "qwen3.8-27b-lang",
  "qwen3.8-27b-quark-awq-mxfp4",
  "vae",
];

// Real payload observed live from `GET http://127.0.0.1:8788/v1/models`. InfVR publishes
// the preset's context length as `max_model_len`/`context_length`/`context_window` (all three,
// same value) for presets whose context is known, and omits it entirely for non-preset names.
const LIVE_BODY = {
  object: "list",
  data: [
    { created: 0, id: "models", object: "model", owned_by: "infvr" },
    { context_length: 160000, context_window: 160000, created: 0, id: "myqwen3.8-27b", max_model_len: 160000, object: "model", owned_by: "infvr" },
    { created: 0, id: "qwen3-asr-1.7b", object: "model", owned_by: "infvr" },
    { context_length: 160000, context_window: 160000, created: 0, id: "qwen3.8-27b", max_model_len: 160000, object: "model", owned_by: "infvr" },
    { context_length: 262144, context_window: 262144, created: 0, id: "qwen3.8-27b-dflash2-fp8", max_model_len: 262144, object: "model", owned_by: "infvr" },
    { context_length: 160000, context_window: 160000, created: 0, id: "qwen3.8-27b-lang", max_model_len: 160000, object: "model", owned_by: "infvr" },
    { context_length: 262144, context_window: 262144, created: 0, id: "qwen3.8-27b-quark-awq-mxfp4", max_model_len: 262144, object: "model", owned_by: "infvr" },
    { created: 0, id: "vae", object: "model", owned_by: "infvr" },
  ],
};

test("constants", () => {
  assert.equal(PREFILL, "http://127.0.0.1:");
  assert.equal(DEFAULT_BASE_URL, "http://127.0.0.1:8788/v1");
});

test("normalizeBaseUrl: adds /v1 when the path is empty", () => {
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8788"), "http://127.0.0.1:8788/v1");
  assert.equal(normalizeBaseUrl("127.0.0.1:8788"), "http://127.0.0.1:8788/v1");
  assert.equal(normalizeBaseUrl("localhost:9931"), "http://localhost:9931/v1");
});

test("normalizeBaseUrl: is idempotent and strips trailing slashes", () => {
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8788/v1"), "http://127.0.0.1:8788/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8788/v1/"), "http://127.0.0.1:8788/v1");
  assert.equal(normalizeBaseUrl(normalizeBaseUrl("127.0.0.1:8788")), "http://127.0.0.1:8788/v1");
});

test("normalizeBaseUrl: trims surrounding whitespace", () => {
  assert.equal(normalizeBaseUrl("  http://127.0.0.1:8788/v1  "), "http://127.0.0.1:8788/v1");
});

test("normalizeBaseUrl: keeps an explicit non-/v1 path (custom proxy prefix)", () => {
  assert.equal(normalizeBaseUrl("http://proxy.internal:9931/api"), "http://proxy.internal:9931/api");
});

test("normalizeBaseUrl: REJECTS the bare prefill instead of silently using port 80", () => {
  // Node parses "http://127.0.0.1:" as "http://127.0.0.1/" (empty port -> 80).
  // If we accepted that, a user who just presses Enter would silently hit port 80.
  assert.throws(() => normalizeBaseUrl("http://127.0.0.1:"), /port/i);
  assert.throws(() => normalizeBaseUrl("http://127.0.0.1"), /port|host/i);
});

test("normalizeBaseUrl: rejects empty and nonsense input", () => {
  assert.throws(() => normalizeBaseUrl(""), /empty/i);
  assert.throws(() => normalizeBaseUrl("   "), /empty/i);
  assert.throws(() => normalizeBaseUrl("not a url at all"), /url|invalid/i);
});

test("isProbablyNonChat: flags the real junk ids from the live gateway", () => {
  assert.equal(isProbablyNonChat("vae"), true);
  assert.equal(isProbablyNonChat("models"), true);
  assert.equal(isProbablyNonChat("qwen3-asr-1.7b"), true);
});

test("isProbablyNonChat: flags common non-chat model families", () => {
  for (const id of [
    "text-embedding-3-small",
    "bge-reranker-v2-m3",
    "whisper-large-v3",
    "xtts-v2",
    "my-ocr-model",
    "clip-vit-large",
    "vae",
  ]) {
    assert.equal(isProbablyNonChat(id), true, `${id} should be flagged`);
  }
});

test("isProbablyNonChat: does NOT flag chat models, incl. quantisation suffixes", () => {
  for (const id of [
    "qwen3.8-27b",
    "myqwen3.8-27b",
    "qwen3.8-27b-dflash2-fp8",
    "qwen3.8-27b-lang",
    "qwen3.8-27b-quark-awq-mxfp4",
    "llama-3.1-8b-instruct",
    "local-default",
    "active",
  ]) {
    assert.equal(isProbablyNonChat(id), false, `${id} should be kept`);
  }
});

test("splitCatalog: keeps chat models in order, reports hidden ones with a reason", () => {
  const { shown, hidden } = splitCatalog(LIVE_IDS);
  assert.deepEqual(shown, [
    "myqwen3.8-27b",
    "qwen3.8-27b",
    "qwen3.8-27b-dflash2-fp8",
    "qwen3.8-27b-lang",
    "qwen3.8-27b-quark-awq-mxfp4",
  ]);
  assert.deepEqual(
    hidden.map((h) => h.id),
    ["models", "qwen3-asr-1.7b", "vae"],
  );
  for (const h of hidden) {
    assert.equal(typeof h.reason, "string");
    assert.ok(h.reason.length > 0, "every hidden model needs a human-readable reason");
  }
});

test("splitCatalog: empty and all-filtered inputs stay well-formed", () => {
  assert.deepEqual(splitCatalog([]), { shown: [], hidden: [] });
  const only = splitCatalog(["vae"]);
  assert.deepEqual(only.shown, []);
  assert.equal(only.hidden.length, 1);
});

test("splitCatalog: keeps InfVR's fixed routing aliases even though they look odd", () => {
  const { shown } = splitCatalog(["local-default", "active", "vae"]);
  assert.deepEqual(shown, ["local-default", "active"]);
});

test("toModelConfigs: produces a complete pi ProviderModelConfig shape", () => {
  const [model] = toModelConfigs(["qwen3.8-27b"]);
  assert.equal(model.id, "qwen3.8-27b");
  assert.equal(model.name, "qwen3.8-27b");
  assert.deepEqual(model.input, ["text"]);
  // Changed by the reasoning-effort feature (plan 2026-12-28): every InfVR chat model is a
  // reasoning model — the gateway passes reasoning_effort through to the engine.
  assert.equal(model.reasoning, true);
  assert.deepEqual(model.compat, { supportsReasoningEffort: true });
  assert.deepEqual(model.thinkingLevelMap, {
    off: "none",
    minimal: "minimal",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "xhigh",
  });
  assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.equal(model.contextWindow, 32768);
  assert.equal(model.maxTokens, 8192);
});

test("toModelConfigs: honours context/max-token overrides", () => {
  const [model] = toModelConfigs(["qwen3.8-27b"], { contextWindow: 131072, maxTokens: 16384 });
  assert.equal(model.contextWindow, 131072);
  assert.equal(model.maxTokens, 16384);
});

// --- Reported bug: InfVR publishes a 160k context but pi showed 32768 ---------------------

test("parseCatalog: keeps the per-model context length InfVR publishes", () => {
  const parsed = parseCatalog(LIVE_BODY);
  const byId = new Map(parsed.map((entry) => [entry.id, entry]));

  assert.equal(byId.get("myqwen3.8-27b").contextWindow, 160000);
  assert.equal(byId.get("qwen3.8-27b").contextWindow, 160000);
  assert.equal(byId.get("qwen3.8-27b-dflash2-fp8").contextWindow, 262144);
  assert.equal(byId.get("qwen3.8-27b-quark-awq-mxfp4").contextWindow, 262144);
});

test("parseCatalog: ids without a published context length get no guess", () => {
  const parsed = parseCatalog(LIVE_BODY);
  const byId = new Map(parsed.map((entry) => [entry.id, entry]));

  // InfVR omits every context field for names that are not presets with known length.
  assert.equal(byId.get("models").contextWindow, undefined);
  assert.equal(byId.get("vae").contextWindow, undefined);
  assert.equal(byId.get("qwen3-asr-1.7b").contextWindow, undefined);
});

test("parseCatalog: accepts any of the three published field names", () => {
  // InfVR writes all three today, but the req doc only promises the value; stay tolerant.
  const body = { data: [{ id: "a", max_model_len: 32000 }, { id: "b", context_length: 64000 }, { id: "c", context_window: 128000 }] };
  const byId = new Map(parseCatalog(body).map((entry) => [entry.id, entry]));

  assert.equal(byId.get("a").contextWindow, 32000);
  assert.equal(byId.get("b").contextWindow, 64000);
  assert.equal(byId.get("c").contextWindow, 128000);
});

test("parseCatalog: ignores unusable context values instead of trusting them", () => {
  const body = {
    data: [
      { id: "zero", context_window: 0 },
      { id: "negative", context_window: -5 },
      { id: "fractional", context_window: 12.5 },
      { id: "string", context_window: "160000" },
      { id: "null", context_window: null },
      { id: "ok", context_window: 160000 },
    ],
  };
  const byId = new Map(parseCatalog(body).map((entry) => [entry.id, entry]));

  for (const id of ["zero", "negative", "fractional", "string", "null"]) {
    assert.equal(byId.get(id).contextWindow, undefined, `${id} must not become a context length`);
  }
  assert.equal(byId.get("ok").contextWindow, 160000);
});

test("parseCatalog: tolerates malformed bodies without throwing", () => {
  for (const body of [undefined, null, {}, { data: null }, { data: "nope" }, { data: [null, 1, {}] }]) {
    assert.deepEqual(parseCatalog(body), [], `should degrade to an empty list for ${JSON.stringify(body)}`);
  }
});

test("toModelConfigs: uses the per-model context window, not the 32768 default", () => {
  const parsed = parseCatalog(LIVE_BODY);
  const models = toModelConfigs(parsed.map((entry) => ({ id: entry.id, contextWindow: entry.contextWindow })));
  const byId = new Map(models.map((model) => [model.id, model]));

  assert.equal(byId.get("qwen3.8-27b").contextWindow, 160000);
  assert.equal(byId.get("qwen3.8-27b-dflash2-fp8").contextWindow, 262144);
});

test("toModelConfigs: falls back to the default only when nothing is published", () => {
  const models = toModelConfigs([{ id: "mystery" }]);
  assert.equal(models[0].contextWindow, 32768);
});

test("toModelConfigs: never lets maxTokens exceed the model's own context window", () => {
  // A 160k window with an 8192 output cap is safe; a tiny window must shrink the cap too,
  // otherwise pi would ask the engine for more output than the prompt+output budget allows.
  const small = toModelConfigs([{ id: "tiny", contextWindow: 4096 }])[0];
  assert.ok(small.maxTokens <= small.contextWindow, `maxTokens ${small.maxTokens} must fit in ${small.contextWindow}`);

  const huge = toModelConfigs([{ id: "huge", contextWindow: 262144 }])[0];
  assert.equal(huge.contextWindow, 262144);
  assert.ok(huge.maxTokens <= huge.contextWindow);
});

test("toModelConfigs: an explicit override still wins over the published value", () => {
  const [model] = toModelConfigs([{ id: "qwen3.8-27b", contextWindow: 160000 }], { contextWindow: 32768 });
  assert.equal(model.contextWindow, 32768);
});

// --- Env overrides: InfVR publishes context but no max-output figure at all ---------------

test("resolveCapacityOverrides: reads both documented env vars", () => {
  const env = { INFVR_CONTEXT_WINDOW: "131072", INFVR_MAX_TOKENS: "32768" };
  assert.deepEqual(resolveCapacityOverrides(env), { contextWindow: 131072, maxTokens: 32768 });
});

test("resolveCapacityOverrides: omits keys that are unset, blank or not a positive integer", () => {
  for (const bad of [undefined, "", "   ", "abc", "0", "-1", "12.5", "NaN", "Infinity"]) {
    const overrides = resolveCapacityOverrides({ INFVR_MAX_TOKENS: bad });
    assert.equal(overrides.maxTokens, undefined, `${JSON.stringify(bad)} must not become a max-token cap`);
    // The key must be absent, not present-and-undefined: a present key would shadow the default.
    assert.equal(Object.hasOwn(overrides, "maxTokens"), false, `${JSON.stringify(bad)} must leave the default in charge`);
  }
  // An unset var must not even create the key, so the default stays in charge.
  assert.deepEqual(resolveCapacityOverrides({}), {});
  assert.deepEqual(resolveCapacityOverrides(undefined), {});
});

test("resolveCapacityOverrides: accepts only the two vars it documents", () => {
  const overrides = resolveCapacityOverrides({ INFVR_MAX_TOKENS: "4096", SOME_OTHER: "999999" });
  assert.deepEqual(overrides, { maxTokens: 4096 });
});

test("toModelConfigs: env-derived max-token cap is applied over the published context", () => {
  const { contextWindow, maxTokens } = resolveCapacityOverrides({ INFVR_MAX_TOKENS: "16384" });
  const models = toModelConfigs(
    parseCatalog(LIVE_BODY)
      .filter((entry) => entry.id === "qwen3.8-27b")
      .map((entry) => ({ id: entry.id, contextWindow: entry.contextWindow })),
    { contextWindow, maxTokens },
  );

  assert.equal(models.length, 1);
  assert.equal(models[0].contextWindow, 160000); // still from InfVR
  assert.equal(models[0].maxTokens, 16384); // from the env override
});

test("toModelConfigs: an oversized env cap is clamped to the context window", () => {
  const { maxTokens } = resolveCapacityOverrides({ INFVR_MAX_TOKENS: "999999999" });
  const [model] = toModelConfigs([{ id: "qwen3.8-27b", contextWindow: 160000 }], { maxTokens });
  assert.ok(model.maxTokens < model.contextWindow, "output cap must leave room for the prompt");
});

test("toModelConfigs: empty input yields an empty list", () => {
  assert.deepEqual(toModelConfigs([]), []);
});

test("mergeSettings: adds the infvr block without dropping any existing key", () => {
  const existing = {
    lastChangelogVersion: "1.9.0",
    theme: "system",
    extensions: ["/home/julian/.pi/projects/audio-notification/notify-on-settle.ts"],
    modelThinkingLevels: { "lmstudio/qwen/qwen3.8-27b": "xhigh" },
  };
  const merged = mergeSettings(existing, { infvr: { baseUrl: "http://127.0.0.1:8788/v1", apiKey: "" } });

  assert.equal(merged.infvr.baseUrl, "http://127.0.0.1:8788/v1");
  assert.equal(merged.theme, "system");
  assert.equal(merged.lastChangelogVersion, "1.9.0");
  assert.deepEqual(merged.extensions, existing.extensions);
  assert.deepEqual(merged.modelThinkingLevels, existing.modelThinkingLevels);
});

test("mergeSettings: does not mutate its input", () => {
  const existing = { theme: "system" };
  mergeSettings(existing, { infvr: { baseUrl: DEFAULT_BASE_URL } });
  assert.deepEqual(existing, { theme: "system" });
});

test("mergeSettings: deep-merges the infvr block, keeping sibling keys inside it", () => {
  const existing = { infvr: { baseUrl: "http://127.0.0.1:1/v1", contextWindow: 4096 } };
  const merged = mergeSettings(existing, { infvr: { baseUrl: "http://127.0.0.1:2/v1" } });
  assert.equal(merged.infvr.baseUrl, "http://127.0.0.1:2/v1");
  assert.equal(merged.infvr.contextWindow, 4096);
});

test("mergeSettings: tolerates missing and nullish existing settings", () => {
  assert.deepEqual(mergeSettings(undefined, { infvr: { baseUrl: DEFAULT_BASE_URL } }), {
    infvr: { baseUrl: DEFAULT_BASE_URL },
  });
  assert.deepEqual(mergeSettings(null, { a: 1 }), { a: 1 });
});

// --- Reasoning effort: shared ~/.pi/agent/efforts.json -> thinkingLevelMap (plan 2026-12-28) ---
// Mirrors the LM Studio extension: every infvr chat model is a reasoning model; the per-level
// values come from the shared efforts.json entry (auto-created with DEFAULT_ENTRY upstream by
// ensureModels), null levels are hidden from pi's thinking-level UI and never sent.

const FULL_DEFAULT_MAP = {
  off: "none",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "xhigh",
};

test("toModelConfigs: reasoning models expose the shared efforts mapping as thinkingLevelMap", () => {
  const efforts = { m1: { off: "none", minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh", max: null } };
  const [m] = toModelConfigs([{ id: "m1", contextWindow: 1000 }], {}, efforts);
  assert.equal(m.reasoning, true, "infvr chat models must be flagged as reasoning models");
  assert.deepEqual(m.compat, { supportsReasoningEffort: true }, "compat must enable reasoning_effort");
  assert.deepEqual(m.thinkingLevelMap, { off: "none", minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh", max: null });
});

test("toModelConfigs: model ids missing from the efforts file get the full default map", () => {
  const [m] = toModelConfigs([{ id: "brand-new-model" }], {}, {});
  assert.deepEqual(m.thinkingLevelMap, FULL_DEFAULT_MAP);
});

test("toModelConfigs: no efforts argument at all still yields the default map (defensive)", () => {
  const [m] = toModelConfigs([{ id: "brand-new-model" }], {});
  assert.deepEqual(m.thinkingLevelMap, FULL_DEFAULT_MAP);
});

test("toModelConfigs: per-level null stays null (level hidden from the pi UI, never sent)", () => {
  const efforts = { m1: { ...FULL_DEFAULT_MAP, high: null, max: null } };
  const [m] = toModelConfigs([{ id: "m1" }], {}, efforts);
  assert.equal(m.thinkingLevelMap.high, null);
  assert.equal(m.thinkingLevelMap.max, null);
  assert.equal(m.thinkingLevelMap.off, "none");
});

test("toModelConfigs: the efforts arg does not disturb context window handling", () => {
  const [m] = toModelConfigs([{ id: "m1", contextWindow: 40000 }], {}, { m1: FULL_DEFAULT_MAP });
  assert.equal(m.contextWindow, 40000);
  assert.ok(m.maxTokens < 40000);
});

// resolveInfvrBaseUrl does not exist yet (TDD red): import it dynamically so the rest of the
// suite still runs and each test fails with an explicit "not exported" message.
async function loadResolveInfvrBaseUrl() {
  const mod = await import("./infvr-catalog.ts");
  assert.equal(
    typeof mod.resolveInfvrBaseUrl,
    "function",
    "resolveInfvrBaseUrl is not exported by infvr-catalog.ts yet",
  );
  return mod.resolveInfvrBaseUrl;
}

test("resolveInfvrBaseUrl: INFVR_BASE_URL wins and is normalised to /v1", async () => {
  const resolveInfvrBaseUrl = await loadResolveInfvrBaseUrl();
  assert.equal(
    resolveInfvrBaseUrl("http://127.0.0.1:9931", { infvr: { baseUrl: "http://127.0.0.1:8788/v1" } }),
    "http://127.0.0.1:9931/v1",
  );
  assert.equal(
    resolveInfvrBaseUrl(" http://127.0.0.1:9931/v1/ ", { infvr: {} }),
    "http://127.0.0.1:9931/v1",
  );
});

test("resolveInfvrBaseUrl: settings.json value used when the env var is unset or blank", async () => {
  const resolveInfvrBaseUrl = await loadResolveInfvrBaseUrl();
  assert.equal(
    resolveInfvrBaseUrl(undefined, { infvr: { baseUrl: "http://host.example:1234/v1/" } }),
    "http://host.example:1234/v1",
  );
  assert.equal(
    resolveInfvrBaseUrl("   ", { infvr: { baseUrl: "http://host.example:1234" } }),
    "http://host.example:1234/v1",
  );
});

test("resolveInfvrBaseUrl: a rejected env value falls through to settings", async () => {
  const resolveInfvrBaseUrl = await loadResolveInfvrBaseUrl();
  // The bare prefill "http://127.0.0.1:" is rejected by normalizeBaseUrl (empty port -> 80).
  assert.equal(
    resolveInfvrBaseUrl("http://127.0.0.1:", { infvr: { baseUrl: "http://127.0.0.1:8787/v1" } }),
    "http://127.0.0.1:8787/v1",
  );
});

test("resolveInfvrBaseUrl: default when every source is empty or unusable", async () => {
  const resolveInfvrBaseUrl = await loadResolveInfvrBaseUrl();
  assert.equal(resolveInfvrBaseUrl(undefined, undefined), DEFAULT_BASE_URL);
  assert.equal(resolveInfvrBaseUrl("http://127.0.0.1:", { infvr: { baseUrl: "   " } }), DEFAULT_BASE_URL);
  assert.equal(resolveInfvrBaseUrl(undefined, null), DEFAULT_BASE_URL);
  assert.equal(resolveInfvrBaseUrl(undefined, { infvr: 42 }), DEFAULT_BASE_URL);
});
