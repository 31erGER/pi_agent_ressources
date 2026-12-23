/**
 * lmstudio-auth.test.mjs — unit tests for projects/lmstudio/lmstudio-auth.ts
 *
 * Run: node /home/julian/.pi/agent/projects/lmstudio/lmstudio-auth.test.mjs
 *
 * Regression suite for the "/login lmstudio with an empty API key breaks the
 * provider" bug (2026-12-18):
 *  - pi's synthesized default API-key login stores whatever the user types,
 *    including an empty string, without validation;
 *  - a stored credential owns the provider and shadows the extension's dummy
 *    literal key -> empty stored key made check/resolve return undefined ->
 *    provider unconfigured -> models vanished from /model and /login showed
 *    the red "stored key did not resolve" marker.
 * The custom ApiKeyAuth below must make every state resolvable:
 *  - no stored credential          -> dummy key "lm-studio"
 *  - stored non-empty key          -> the stored key (verbatim)
 *  - stored empty/whitespace key   -> dummy key (self-heal, never "unresolved")
 *  - login never prompts and stores the dummy key (empty input cannot break it)
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  LM_STUDIO_API_KEY,
  createLmStudioApiKeyAuth,
} from "./lmstudio-auth.ts";

const ctx = { env: async () => undefined };
const signal = new AbortController().signal;
const call = (fn, credential) => fn({ ctx, credential, signal });

test("LM_STUDIO_API_KEY is the non-empty dummy pi sends to LM Studio", () => {
  assert.equal(typeof LM_STUDIO_API_KEY, "string");
  assert.ok(LM_STUDIO_API_KEY.trim().length > 0);
});

test("auth shape: name is a non-empty string, login/check/resolve are functions", () => {
  const auth = createLmStudioApiKeyAuth();
  assert.equal(typeof auth.name, "string");
  assert.ok(auth.name.trim().length > 0);
  assert.equal(typeof auth.login, "function");
  assert.equal(typeof auth.check, "function");
  assert.equal(typeof auth.resolve, "function");
});

test("resolve: no stored credential -> dummy key, source 'configured API key'", async () => {
  const auth = createLmStudioApiKeyAuth();
  const result = await call(auth.resolve, undefined);
  assert.deepEqual(result, {
    auth: { apiKey: LM_STUDIO_API_KEY },
    source: "configured API key",
  });
});

test("resolve: stored non-empty key wins verbatim (user key preserved)", async () => {
  const auth = createLmStudioApiKeyAuth();
  const result = await call(auth.resolve, { type: "api_key", key: "my-own-key" });
  assert.equal(result.auth.apiKey, "my-own-key");
  assert.equal(result.source, "stored credential");
});

test("resolve: stored EMPTY key self-heals to the dummy key (the reported bug)", async () => {
  const auth = createLmStudioApiKeyAuth();
  const result = await call(auth.resolve, { type: "api_key", key: "" });
  assert.equal(result.auth.apiKey, LM_STUDIO_API_KEY);
  assert.equal(result.source, "configured API key");
});

test("resolve: stored whitespace-only key self-heals to the dummy key", async () => {
  const auth = createLmStudioApiKeyAuth();
  const result = await call(auth.resolve, { type: "api_key", key: "   " });
  assert.equal(result.auth.apiKey, LM_STUDIO_API_KEY);
});

test("resolve: credential without a key at all self-heals to the dummy key", async () => {
  const auth = createLmStudioApiKeyAuth();
  const result = await call(auth.resolve, { type: "api_key" });
  assert.equal(result.auth.apiKey, LM_STUDIO_API_KEY);
});

test("login: never prompts (interaction.prompt must not be called), stores the dummy key", async () => {
  const auth = createLmStudioApiKeyAuth();
  const interaction = {
    prompt: () => {
      throw new Error("login must not prompt for an API key");
    },
    signal,
  };
  const credential = await auth.login(interaction);
  assert.deepEqual(credential, { type: "api_key", key: LM_STUDIO_API_KEY });
});

test("check: configured for every state — no credential, empty key, stored key", async () => {
  const auth = createLmStudioApiKeyAuth();
  const none = await call(auth.check, undefined);
  assert.ok(none, "no credential must be configured (dummy key)");
  assert.equal(none.type, "api_key");
  assert.equal(none.source, "configured API key");

  const empty = await call(auth.check, { type: "api_key", key: "" });
  assert.ok(empty, "empty stored key must stay configured (no red 'did not resolve')");
  assert.equal(empty.source, "configured API key");

  const stored = await call(auth.check, { type: "api_key", key: "asdf" });
  assert.ok(stored, "stored key must be configured");
  assert.equal(stored.source, "stored credential");
});