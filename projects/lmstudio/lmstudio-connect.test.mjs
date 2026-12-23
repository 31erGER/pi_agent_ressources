/**
 * lmstudio-connect.test.mjs — unit tests for projects/lmstudio/lmstudio-connect.ts
 *
 * Run: node /home/julian/.pi/agent/projects/lmstudio/lmstudio-connect.test.mjs
 *
 * Covers the /lmstudio endpoint-setup logic:
 *  - normalizeEndpoint: strict user-input normalization (scheme added, loopback
 *    port required so "http://127.0.0.1:" can never silently mean port 80,
 *    trailing /v1 stripped because the provider appends it itself)
 *  - resolveBaseUrl: precedence env LM_STUDIO_BASE_URL > settings.json
 *    lmstudio.baseUrl > default, tolerant of junk
 *  - mergeSettings: recursive merge that never drops keys the extension
 *    does not own (settings.json also holds theme, modelThinkingLevels, ...)
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_BASE_URL,
  normalizeEndpoint,
  cleanBaseUrl,
  resolveBaseUrl,
  mergeSettings,
} from "./lmstudio-connect.ts";

test("DEFAULT_BASE_URL is the LM Studio default root (no /v1)", () => {
  assert.equal(DEFAULT_BASE_URL, "http://localhost:1234");
});

test("normalizeEndpoint: empty / blank input throws", () => {
  assert.throws(() => normalizeEndpoint(""), /empty/i);
  assert.throws(() => normalizeEndpoint("   "), /empty/i);
});

test("normalizeEndpoint: missing scheme gets http://", () => {
  assert.equal(normalizeEndpoint("localhost:1234"), "http://localhost:1234");
  assert.equal(normalizeEndpoint("192.168.1.5:1234"), "http://192.168.1.5:1234");
});

test("normalizeEndpoint: loopback without a port is REJECTED (port-80 trap)", () => {
  assert.throws(() => normalizeEndpoint("127.0.0.1:"), /port/i);
  assert.throws(() => normalizeEndpoint("http://127.0.0.1:"), /port/i);
  assert.throws(() => normalizeEndpoint("localhost:"), /port/i);
  assert.throws(() => normalizeEndpoint("[::1]:"), /port/i);
});

test("normalizeEndpoint: remote host without port is allowed (port 80 is fine there)", () => {
  assert.equal(normalizeEndpoint("http://example.com"), "http://example.com");
});

test("normalizeEndpoint: trailing /v1 is stripped (provider appends it itself)", () => {
  assert.equal(normalizeEndpoint("http://localhost:1234/v1"), "http://localhost:1234");
  assert.equal(normalizeEndpoint("http://localhost:1234/v1/"), "http://localhost:1234");
  assert.equal(normalizeEndpoint("http://localhost:1234/V1"), "http://localhost:1234");
});

test("normalizeEndpoint: proxy prefixes are kept, only a trailing /v1 is removed", () => {
  assert.equal(
    normalizeEndpoint("https://gateway.example.com/llm/v1/"),
    "https://gateway.example.com/llm",
  );
});

test("normalizeEndpoint: garbage throws", () => {
  assert.throws(() => normalizeEndpoint("not a url at all"));
  assert.throws(() => normalizeEndpoint("http://"));
});

test("normalizeEndpoint: uppercase scheme/host is lowercased by URL parsing", () => {
  assert.equal(normalizeEndpoint("HTTP://LocalHost:1234"), "http://localhost:1234");
});

test("cleanBaseUrl: trims, strips trailing slashes and trailing /v1, never throws", () => {
  assert.equal(cleanBaseUrl("  http://localhost:1234/  "), "http://localhost:1234");
  assert.equal(cleanBaseUrl("http://localhost:1234/v1"), "http://localhost:1234");
  assert.equal(cleanBaseUrl(""), "");
});

test("resolveBaseUrl: env wins over settings and default", () => {
  const settings = { lmstudio: { baseUrl: "http://from-settings:1234" } };
  assert.equal(
    resolveBaseUrl("http://from-env:1234", settings),
    "http://from-env:1234",
  );
});

test("resolveBaseUrl: settings win over default when env is unset or blank", () => {
  const settings = { lmstudio: { baseUrl: "http://from-settings:1234" } };
  assert.equal(resolveBaseUrl(undefined, settings), "http://from-settings:1234");
  assert.equal(resolveBaseUrl("   ", settings), "http://from-settings:1234");
});

test("resolveBaseUrl: default when nothing usable is set", () => {
  assert.equal(resolveBaseUrl(undefined, {}), DEFAULT_BASE_URL);
  assert.equal(resolveBaseUrl("", { lmstudio: {} }), DEFAULT_BASE_URL);
  assert.equal(resolveBaseUrl(undefined, { lmstudio: { baseUrl: 42 } }), DEFAULT_BASE_URL);
  assert.equal(resolveBaseUrl(undefined, { lmstudio: "nonsense" }), DEFAULT_BASE_URL);
  assert.equal(resolveBaseUrl(undefined, null), DEFAULT_BASE_URL);
});

test("resolveBaseUrl: env value is cleaned (trailing slash / /v1 stripped)", () => {
  assert.equal(resolveBaseUrl("http://env:1234/v1/", {}), "http://env:1234");
});

test("resolveBaseUrl: settings value is trimmed", () => {
  assert.equal(
    resolveBaseUrl(undefined, { lmstudio: { baseUrl: "  http://x:1234  " } }),
    "http://x:1234",
  );
});

test("mergeSettings: nested merge keeps foreign keys (theme, infvr, ...)", () => {
  const existing = {
    theme: "system",
    infvr: { baseUrl: "http://127.0.0.1:8788/v1", apiKey: "k" },
    lmstudio: { baseUrl: "http://old:1234", keepMe: true },
  };
  const merged = mergeSettings(existing, { lmstudio: { baseUrl: "http://new:1234" } });
  assert.equal(merged.theme, "system");
  assert.equal(merged.infvr.apiKey, "k");
  assert.equal(merged.lmstudio.baseUrl, "http://new:1234");
  assert.equal(merged.lmstudio.keepMe, true, "sibling keys inside lmstudio survive");
});

test("mergeSettings: arrays and scalars replace, input is not mutated", () => {
  const existing = { extensions: ["a"], lmstudio: { baseUrl: "old" } };
  const snapshot = JSON.stringify(existing);
  const merged = mergeSettings(existing, { extensions: ["b", "c"], lmstudio: { baseUrl: "new" } });
  assert.deepEqual(merged.extensions, ["b", "c"]);
  assert.equal(JSON.stringify(existing), snapshot, "input must not be mutated");
});

test("mergeSettings: missing/invalid existing behaves like empty object", () => {
  assert.deepEqual(mergeSettings(null, { lmstudio: { baseUrl: "x" } }), { lmstudio: { baseUrl: "x" } });
  assert.deepEqual(mergeSettings("junk", { a: 1 }), { a: 1 });
});