/**
 * keep-awake.test.ts — integration tests for ~/.pi/agent/extensions/keep-awake.ts
 * (design v2). These tests exercise the REAL helper process against the REAL
 * system (logind + powerdevil) — every code path is self-releasing, and the
 * after() hook guarantees no lock/process leaks into other runs.
 *
 * Acceptance criteria covered here:
 *  1. agent_start spawns exactly one helper
 *  4. double agent_start stays at exactly one helper
 *  3. agent_settled (clean AND aborted) releases
 *  5. session_shutdown mid-run releases
 * (Criterion 2 — powerdevil cookie visible — is covered by helper.test.sh,
 *  criterion 8 — real-world long-turn behavior — by the user.)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import type {
  AgentSettledEvent,
  AgentStartEvent,
  ExtensionAPI,
  ExtensionContext,
  SessionShutdownEvent,
} from "@earendil-works/pi-coding-agent";
import keepAwake from "../../../extensions/keep-awake.ts";

const HELPER_PATTERN = "pi-awake-inhibit";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

const handlers = new Map<string, Handler>();
const notifications: string[] = [];

const ctxMock = {
  ui: {
    notify: (message: string, type?: "info" | "warning" | "error") => {
      notifications.push(`${type ?? "info"}: ${message}`);
    },
  },
  mode: "tui",
  hasUI: true,
  cwd: process.cwd(),
} as unknown as ExtensionContext;

const piMock = {
  on: (name: string, handler: Handler): (() => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
} as unknown as ExtensionAPI;

function killAll(): void {
  // pkill exits 1 when nothing matches — spawnSync does not throw for that
  spawnSync("pkill", ["-f", HELPER_PATTERN], { stdio: "ignore" });
}

function helperPids(): number[] {
  try {
    const out = execFileSync("pgrep", ["-f", HELPER_PATTERN], { encoding: "utf8" });
    return out
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    return []; // pgrep exits 1 when nothing matches
  }
}

async function waitUntil(fn: () => boolean, timeoutMs = 20000, stepMs = 250): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (fn()) return true;
    if (Date.now() - start >= timeoutMs) return false;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

function fire(name: string, event: unknown): void {
  const handler = handlers.get(name);
  assert.ok(handler, `extension did not register a handler for ${name}`);
  handler(event, ctxMock);
}

before(async () => {
  // fresh state: never leak a live holder into the suite
  killAll();
  await waitUntil(() => helperPids().length === 0, 5000); // let a dying helper finish
  keepAwake(piMock);
  assert.ok(handlers.has("agent_start"), "agent_start registered");
  assert.ok(handlers.has("agent_settled"), "agent_settled registered");
  assert.ok(handlers.has("session_shutdown"), "session_shutdown registered");
});

after(async () => {
  // hard guarantee: no helper (and thus no lock) survives the suite
  killAll();
  await waitUntil(() => helperPids().length === 0, 5000);
});

test("acquires exactly one helper on agent_start", { timeout: 30000 }, async () => {
  assert.equal(helperPids().length, 0, "precondition: no helper running");
  fire("agent_start", { type: "agent_start" } satisfies AgentStartEvent);
  const ok = await waitUntil(() => helperPids().length === 1);
  assert.ok(ok, `expected exactly 1 helper, got ${helperPids().length}`);
});

test("double agent_start does not create a second helper", { timeout: 30000 }, async () => {
  fire("agent_start", { type: "agent_start" } satisfies AgentStartEvent);
  await new Promise((r) => setTimeout(r, 2000));
  assert.deepEqual(helperPids().length, 1, "still exactly one helper");
});

test("agent_settled (clean) releases the helper", { timeout: 30000 }, async () => {
  fire("agent_settled", { type: "agent_settled", aborted: false } satisfies AgentSettledEvent);
  const ok = await waitUntil(() => helperPids().length === 0, 10000);
  assert.ok(ok, `expected helper to exit, pids=${helperPids()}`);
});

test("agent_settled (aborted) also releases the helper", { timeout: 30000 }, async () => {
  fire("agent_start", { type: "agent_start" } satisfies AgentStartEvent);
  await waitUntil(() => helperPids().length === 1);
  fire("agent_settled", { type: "agent_settled", aborted: true } satisfies AgentSettledEvent);
  const ok = await waitUntil(() => helperPids().length === 0, 10000);
  assert.ok(ok, `expected helper to exit after aborted settle, pids=${helperPids()}`);
});

test("session_shutdown mid-run releases the helper", { timeout: 30000 }, async () => {
  fire("agent_start", { type: "agent_start" } satisfies AgentStartEvent);
  await waitUntil(() => helperPids().length === 1);
  fire("session_shutdown", { type: "session_shutdown", reason: "quit" } satisfies SessionShutdownEvent);
  const ok = await waitUntil(() => helperPids().length === 0, 10000);
  assert.ok(ok, `expected helper to exit after session_shutdown, pids=${helperPids()}`);
});

test("no spurious notifications in the happy path", () => {
  const warnings = notifications.filter((n) => n.startsWith("warning:"));
  assert.deepEqual(warnings, [], `unexpected warnings: ${warnings}`);
});
