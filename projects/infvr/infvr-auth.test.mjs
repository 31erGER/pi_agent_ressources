// Regression tests for projects/infvr/infvr-auth.ts
// Run: node --test /home/julian/.pi/agent/projects/infvr/infvr-auth.test.mjs
//
// The bug (same one fixed for LM Studio on 2026-12-18): pi's default API-key login
// stores whatever the user types — including an empty string — into auth.json, and a
// stored credential OWNS the provider and shadows the extension's dummy literal key.
// An empty stored key made auth resolution fail, so all InfVR models vanished from
// /model. Verified empirically: injecting {"infvr":{"type":"api_key","key":""}}
// dropped `pi --list-models` from 5 infvr rows to 0.
//
// InfVR has one extra wrinkle versus LM Studio: the user's optional access key lives
// in settings.json (`infvr.apiKey`), not only auth.json. Precedence therefore is:
//   stored auth.json key (non-blank)  -> wins, user explicitly logged in
//   settings.json infvr.apiKey        -> wins over the dummy
//   anything blank / absent           -> INFVR_API_KEY dummy (self-heal)
import { test } from "node:test";
import assert from "node:assert/strict";

import { INFVR_API_KEY, createInfvrApiKeyAuth } from "./infvr-auth.ts";

const ctx = { env: async () => undefined };
const signal = new AbortController().signal;

// pi's real resolve/check context carries only { ctx, credential, signal }; the
// settings.json access key reaches the auth through the factory config closure.
const call = (fn, credential, auth) => fn({ ctx, credential, signal });
const resolveWith = (configuredKey, credential) =>
  call(createInfvrApiKeyAuth({ apiKey: configuredKey }).resolve, credential);
const checkWith = (configuredKey, credential) =>
  call(createInfvrApiKeyAuth({ apiKey: configuredKey }).check, credential);

test("INFVR_API_KEY is a non-empty dummy pi sends to the gateway", () => {
  assert.equal(typeof INFVR_API_KEY, "string");
  assert.ok(INFVR_API_KEY.trim().length > 0);
});

test("auth shape: name is non-empty, login/check/resolve are functions", () => {
  const auth = createInfvrApiKeyAuth();
  assert.equal(typeof auth.name, "string");
  assert.ok(auth.name.trim().length > 0);
  assert.equal(typeof auth.login, "function");
  assert.equal(typeof auth.check, "function");
  assert.equal(typeof auth.resolve, "function");
});

test("resolve: no credential and no settings key -> dummy key", async () => {
  const result = await resolveWith("", undefined);
  assert.deepEqual(result, { auth: { apiKey: INFVR_API_KEY }, source: "configured API key" });
});

test("resolve: stored non-empty key wins verbatim", async () => {
  const result = await resolveWith("", { type: "api_key", key: "my-gateway-key" });
  assert.equal(result.auth.apiKey, "my-gateway-key");
  assert.equal(result.source, "stored credential");
});

test("resolve: stored EMPTY key falls back instead of breaking the provider", async () => {
  const result = await resolveWith("", { type: "api_key", key: "" });
  assert.equal(result.auth.apiKey, INFVR_API_KEY);
  assert.equal(result.source, "configured API key");
});

test("resolve: stored whitespace-only key falls back to the dummy", async () => {
  const result = await resolveWith("", { type: "api_key", key: "   " });
  assert.equal(result.auth.apiKey, INFVR_API_KEY);
});

test("resolve: credential without a key falls back to the dummy", async () => {
  const result = await resolveWith("", { type: "api_key" });
  assert.equal(result.auth.apiKey, INFVR_API_KEY);
});

test("resolve: blank stored key still falls back to a configured settings.json key", async () => {
  const result = await resolveWith("from-settings", { type: "api_key", key: "" });
  assert.equal(result.auth.apiKey, "from-settings");
  assert.equal(result.source, "configured API key");
});

test("resolve: settings.json key is used when nothing is stored", async () => {
  const result = await resolveWith("from-settings", undefined);
  assert.equal(result.auth.apiKey, "from-settings");
  assert.equal(result.source, "configured API key");
});

test("resolve: a stored key beats the settings.json key (explicit login wins)", async () => {
  const result = await resolveWith("settings", { type: "api_key", key: "stored" });
  assert.equal(result.auth.apiKey, "stored");
  assert.equal(result.source, "stored credential");
});

test("resolve: never returns an empty apiKey in any combination", async () => {
  for (const credential of [undefined, { type: "api_key" }, { type: "api_key", key: "" }, { type: "api_key", key: "  " }]) {
    for (const configuredKey of [undefined, "", "   ", "real"]) {
      const result = await resolveWith(configuredKey, credential);
      assert.ok(typeof result.auth.apiKey === "string" && result.auth.apiKey.trim() !== "",
        `empty apiKey for credential=${JSON.stringify(credential)} configured=${JSON.stringify(configuredKey)}`);
    }
  }
});

test("login: never prompts and never stores an empty key", async () => {
  const auth = createInfvrApiKeyAuth();
  const interaction = {
    prompt: () => {
      throw new Error("login must not prompt for an API key");
    },
    signal,
  };
  const credential = await auth.login(interaction);
  assert.deepEqual(credential, { type: "api_key", key: INFVR_API_KEY });
});

test("login: honours a configured settings.json key instead of the dummy", async () => {
  const auth = createInfvrApiKeyAuth({ apiKey: "from-settings" });
  const interaction = { prompt: () => { throw new Error("must not prompt"); }, signal };
  const credential = await auth.login(interaction);
  assert.equal(credential.key, "from-settings");
});

test("check: configured in every state (no red 'did not resolve' marker)", async () => {
  for (const credential of [undefined, { type: "api_key", key: "" }, { type: "api_key", key: "x" }]) {
    for (const configuredKey of [undefined, "", "real"]) {
      const result = await checkWith(configuredKey, credential);
      assert.ok(result, `check must be configured for ${JSON.stringify(credential)}/${JSON.stringify(configuredKey)}`);
      assert.equal(result.type, "api_key");
    }
  }
});
