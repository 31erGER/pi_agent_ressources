// Regression tests for projects/infvr/infvr-last-used.ts
// Run: node --test /home/julian/.pi/agent/projects/infvr/infvr-last-used.test.mjs
//
// The bug: pi's /model selector writes settings.json's defaultProvider /
// defaultModel only on Ctrl+S ("set as default"); a plain Enter selection
// (persist: false) only appends a model_change to the session transcript.
// Restarting pi in a fresh session therefore falls back to the first
// available model, so the last-used InfVR model was lost. The extension now
// persists the last-used InfVR model itself on every model_select event.
import { test } from "node:test";
import assert from "node:assert/strict";

import { lastUsedPatch, needsDefaultWrite } from "./infvr-last-used.ts";

test("lastUsedPatch: an infvr model becomes the global default", () => {
  assert.deepEqual(lastUsedPatch({ provider: "infvr", id: "GlimmerR" }), {
    defaultProvider: "infvr",
    defaultModel: "GlimmerR",
  });
});

test("lastUsedPatch: other providers are never written by the infvr extension", () => {
  assert.equal(lastUsedPatch({ provider: "lmstudio", id: "qwen/qwen3.8-27b" }), undefined);
  assert.equal(lastUsedPatch({ provider: "anthropic", id: "claude-opus" }), undefined);
});

test("lastUsedPatch: malformed models yield no patch", () => {
  assert.equal(lastUsedPatch(undefined), undefined);
  assert.equal(lastUsedPatch(null), undefined);
  assert.equal(lastUsedPatch({}), undefined);
  assert.equal(lastUsedPatch({ provider: "infvr" }), undefined);
  assert.equal(lastUsedPatch({ provider: "infvr", id: "" }), undefined);
  assert.equal(lastUsedPatch({ provider: "infvr", id: "   " }), undefined);
  assert.equal(lastUsedPatch({ provider: "INFVR", id: "GlimmerR" }), undefined);
});

test("needsDefaultWrite: true when the stored default differs", () => {
  const patch = { defaultProvider: "infvr", defaultModel: "GlimmerR" };
  assert.equal(needsDefaultWrite({}, patch), true);
  assert.equal(needsDefaultWrite({ defaultProvider: "lmstudio", defaultModel: "x" }, patch), true);
  assert.equal(needsDefaultWrite({ defaultProvider: "infvr", defaultModel: "Other" }, patch), true);
  assert.equal(needsDefaultWrite({ defaultProvider: "infvr" }, patch), true);
});

test("needsDefaultWrite: false when already the stored default (no rewrite)", () => {
  const patch = { defaultProvider: "infvr", defaultModel: "GlimmerR" };
  assert.equal(
    needsDefaultWrite({ defaultProvider: "infvr", defaultModel: "GlimmerR", theme: "system" }, patch),
    false,
  );
});

test("needsDefaultWrite: malformed stored values count as different", () => {
  const patch = { defaultProvider: "infvr", defaultModel: "GlimmerR" };
  assert.equal(needsDefaultWrite({ defaultProvider: 42, defaultModel: null }, patch), true);
  assert.equal(needsDefaultWrite(null, patch), true);
  assert.equal(needsDefaultWrite(undefined, patch), true);
});