// Regression tests for projects/infvr/infvr-credential.ts
// Run: node --test /home/julian/.pi/agent/projects/infvr/infvr-credential.test.mjs
//
// The bug: pi only marks a provider "configured" synchronously at registration
// when it already has a stored credential (auth.json) — that is how LM Studio
// restores reliably (it has one from /login). InfVR never had one, so
// hasConfiguredAuth("infvr") stayed false until an async availability refresh
// landed, and findInitialModel rejected the saved/session model, falling back
// to the first available model (lmstudio). Verified empirically: resuming a
// session whose last model_change was infvr fell back with "Could not restore"
// 1/3 runs; adding {"infvr":{"type":"api_key","key":"infvr"}} to auth.json made
// it 5/5. The extension therefore self-heals a stored dummy credential at
// startup (the same value /login infvr would store), so every later startup
// marks infvr configured synchronously, like LM Studio.
import { test } from "node:test";
import assert from "node:assert/strict";

import { ensureInfvrCredential } from "./infvr-credential.ts";
import { INFVR_API_KEY } from "./infvr-auth.ts";

const LMSTUDIO = { type: "api_key", key: "asdf" };

test("absent infvr entry: adds the dummy, keeps other providers, reports changed", () => {
  const input = { lmstudio: LMSTUDIO };
  const { auth, changed } = ensureInfvrCredential(input, {});
  assert.equal(changed, true);
  assert.deepEqual(auth.infvr, { type: "api_key", key: INFVR_API_KEY });
  assert.deepEqual(auth.lmstudio, LMSTUDIO);
});

test("non-blank stored key: untouched, no change", () => {
  const input = { infvr: { type: "api_key", key: "my-gateway-key" }, lmstudio: LMSTUDIO };
  const { auth, changed } = ensureInfvrCredential(input, {});
  assert.equal(changed, false);
  assert.deepEqual(auth, input);
});

test("empty stored key: replaced with the dummy (self-heal, like auth resolve)", () => {
  const { auth, changed } = ensureInfvrCredential({ infvr: { type: "api_key", key: "" } }, {});
  assert.equal(changed, true);
  assert.deepEqual(auth.infvr, { type: "api_key", key: INFVR_API_KEY });
});

test("whitespace-only stored key: replaced with the dummy", () => {
  const { auth, changed } = ensureInfvrCredential({ infvr: { type: "api_key", key: "   " } }, {});
  assert.equal(changed, true);
  assert.equal(auth.infvr.key, INFVR_API_KEY);
});

test("api_key entry without a key: replaced with the dummy", () => {
  const { auth, changed } = ensureInfvrCredential({ infvr: { type: "api_key" } }, {});
  assert.equal(changed, true);
  assert.equal(auth.infvr.key, INFVR_API_KEY);
});

test("settings.json access key wins over the dummy when nothing is stored", () => {
  const { auth, changed } = ensureInfvrCredential({}, { configuredKey: "from-settings" });
  assert.equal(changed, true);
  assert.deepEqual(auth.infvr, { type: "api_key", key: "from-settings" });
});

test("stored non-blank key beats the settings.json key (explicit login wins)", () => {
  const { auth, changed } = ensureInfvrCredential(
    { infvr: { type: "api_key", key: "stored" } },
    { configuredKey: "from-settings" },
  );
  assert.equal(changed, false);
  assert.equal(auth.infvr.key, "stored");
});

test("blank settings key falls back to the dummy", () => {
  const { auth } = ensureInfvrCredential({}, { configuredKey: "  " });
  assert.equal(auth.infvr.key, INFVR_API_KEY);
});

test("non-api_key credential (e.g. oauth) is never clobbered", () => {
  const input = { infvr: { type: "oauth", access: "token" } };
  const { auth, changed } = ensureInfvrCredential(input, {});
  assert.equal(changed, false);
  assert.deepEqual(auth, input);
});

test("malformed top level (null / array / string) degrades to a fresh file", () => {
  for (const bad of [null, undefined, [], "nope", 42]) {
    const { auth, changed } = ensureInfvrCredential(bad, {});
    assert.equal(changed, true);
    assert.deepEqual(auth.infvr, { type: "api_key", key: INFVR_API_KEY });
  }
});

test("does not mutate the input", () => {
  const input = { lmstudio: LMSTUDIO };
  const snapshot = JSON.parse(JSON.stringify(input));
  ensureInfvrCredential(input, {});
  assert.deepEqual(input, snapshot);
});