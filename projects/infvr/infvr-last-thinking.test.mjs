// Regression tests for projects/infvr/infvr-last-thinking.ts
// Run: node --test /home/julian/.pi/agent/projects/infvr/infvr-last-thinking.test.mjs
//
// The bug: pi falls back to the built-in "medium" thinking level on every fresh
// launch for InfVR models, because settings.json has no per-model startup level
// for them (only Ctrl+S in /thinking writes a default, and it writes the global
// defaultThinkingLevel, not the per-model entry). The extension now persists
// the last-used level per InfVR model into settings.json's modelThinkingLevels
// on every thinking_level_select / model_select event, so pi's own startup
// resolution (per-model > global > "medium") restores it.
import { test } from "node:test";
import assert from "node:assert/strict";

import { lastThinkingPatch, needsThinkingWrite } from "./infvr-last-thinking.ts";

test("lastThinkingPatch: an infvr model + valid level becomes a per-model startup level", () => {
  assert.deepEqual(lastThinkingPatch({ provider: "infvr", id: "GlimmerR" }, "xhigh"), {
    modelThinkingLevels: { "infvr/GlimmerR": "xhigh" },
  });
  assert.deepEqual(lastThinkingPatch({ provider: "infvr", id: "QwenR" }, "off"), {
    modelThinkingLevels: { "infvr/QwenR": "off" },
  });
});

test("lastThinkingPatch: every PI_LEVEL is accepted", () => {
  for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    assert.deepEqual(lastThinkingPatch({ provider: "infvr", id: "GlimmerR" }, level), {
      modelThinkingLevels: { "infvr/GlimmerR": level },
    });
  }
});

test("lastThinkingPatch: other providers are never written by the infvr extension", () => {
  assert.equal(lastThinkingPatch({ provider: "lmstudio", id: "qwen/qwen3.8-27b" }, "xhigh"), undefined);
  assert.equal(lastThinkingPatch({ provider: "anthropic", id: "claude-opus" }, "high"), undefined);
});

test("lastThinkingPatch: malformed models and levels yield no patch", () => {
  assert.equal(lastThinkingPatch(undefined, "high"), undefined);
  assert.equal(lastThinkingPatch(null, "high"), undefined);
  assert.equal(lastThinkingPatch({}, "high"), undefined);
  assert.equal(lastThinkingPatch({ provider: "infvr" }, "high"), undefined);
  assert.equal(lastThinkingPatch({ provider: "infvr", id: "" }, "high"), undefined);
  assert.equal(lastThinkingPatch({ provider: "infvr", id: "   " }, "high"), undefined);
  assert.equal(lastThinkingPatch({ provider: "INFVR", id: "GlimmerR" }, "high"), undefined);
  assert.equal(lastThinkingPatch({ provider: "infvr", id: "GlimmerR" }, "ultra"), undefined);
  assert.equal(lastThinkingPatch({ provider: "infvr", id: "GlimmerR" }, "Xhigh"), undefined);
  assert.equal(lastThinkingPatch({ provider: "infvr", id: "GlimmerR" }, ""), undefined);
  assert.equal(lastThinkingPatch({ provider: "infvr", id: "GlimmerR" }, undefined), undefined);
  assert.equal(lastThinkingPatch({ provider: "infvr", id: "GlimmerR" }, 42), undefined);
});

test("needsThinkingWrite: true when the stored per-model level differs or is absent", () => {
  const patch = { modelThinkingLevels: { "infvr/GlimmerR": "xhigh" } };
  assert.equal(needsThinkingWrite({}, patch), true);
  assert.equal(needsThinkingWrite({ modelThinkingLevels: {} }, patch), true);
  assert.equal(needsThinkingWrite({ modelThinkingLevels: { "infvr/GlimmerR": "medium" } }, patch), true);
  assert.equal(
    needsThinkingWrite({ modelThinkingLevels: { "infvr/Other": "xhigh" } }, patch),
    true,
  );
  // A stored level for a different model must not count as "already written".
  assert.equal(
    needsThinkingWrite(
      { modelThinkingLevels: { "lmstudio/qwen/qwen3.8-27b": "xhigh" } },
      patch,
    ),
    true,
  );
});

test("needsThinkingWrite: false when the stored per-model level already matches (no rewrite)", () => {
  const patch = { modelThinkingLevels: { "infvr/GlimmerR": "xhigh" } };
  assert.equal(
    needsThinkingWrite(
      { modelThinkingLevels: { "infvr/GlimmerR": "xhigh", "lmstudio/qwen/qwen3.8-27b": "xhigh" }, theme: "system" },
      patch,
    ),
    false,
  );
});

test("needsThinkingWrite: malformed stored values count as different", () => {
  const patch = { modelThinkingLevels: { "infvr/GlimmerR": "xhigh" } };
  assert.equal(needsThinkingWrite({ modelThinkingLevels: "xhigh" }, patch), true);
  assert.equal(needsThinkingWrite({ modelThinkingLevels: { "infvr/GlimmerR": 42 } }, patch), true);
  assert.equal(needsThinkingWrite({ modelThinkingLevels: { "infvr/GlimmerR": null } }, patch), true);
  assert.equal(needsThinkingWrite(null, patch), true);
  assert.equal(needsThinkingWrite(undefined, patch), true);
  assert.equal(needsThinkingWrite([], patch), true);
});