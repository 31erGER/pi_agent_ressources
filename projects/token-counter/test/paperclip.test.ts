/**
 * paperclip.test.ts — unit + wiring tests for the Paperclip usage segment.
 *
 * Run:
 *   cd /home/julian/.pi/agent/projects/token-counter && node --test test/
 *
 * Hermetic: the config path is redirected with PI_TOKEN_COUNTER_PAPERCLIP_CONFIG
 * (module contract) and all HTTP traffic goes to a local node:http mock on
 * 127.0.0.1 (random port). The real Paperclip server and the real agent dir
 * are never touched.
 *
 * Contract under test (see .pi/PLAN.md §2/§3):
 *   - loadPaperclipConfig(): fresh read, per-field validation, invalid file →
 *     { config: null, invalid: true }, missing file → DEFAULT_CONFIG.
 *   - fetchPaperclipTotals(cfg): companies → per company agents (pi filter) +
 *     costs/by-agent?period=all → sum of inputTokens/outputTokens over rows
 *     whose agentId is NOT positively a non-pi agent (orphans count).
 *   - Failure classification: offline (network/timeout), auth (401/403),
 *     api<status> (other HTTP), parse (non-JSON / wrong shape).
 *   - Wiring: footer `Σ↑… Σ↓… (global) · Σ↑… Σ↓… (paperclip)` or
 *     `Σ↑… Σ↓… (global) · paperclip:<reason>`; paperclip failures never
 *     affect the global part or throw into pi.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fsp from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";

import {
  DEFAULT_CONFIG,
  configPath,
  fetchPaperclipTotals,
  loadPaperclipConfig,
} from "../../../extensions/token-counter-ledger/paperclip.ts";
import extension from "../../../extensions/token-counter.ts";

const CONFIG_ENV = "PI_TOKEN_COUNTER_PAPERCLIP_CONFIG";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let root: string;
let counter = 0;

before(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), "tok-paperclip-test-"));
});

after(async () => {
  delete process.env[CONFIG_ENV];
  await fsp.rm(root, { recursive: true, force: true });
});

/** Point the module at a temp config file (contents as raw string). Returns the file path. */
async function useConfig(raw: string): Promise<string> {
  const file = path.join(root, `paperclip-config-${++counter}.json`);
  await fsp.writeFile(file, raw, "utf8");
  process.env[CONFIG_ENV] = file;
  return file;
}

/** Point the module at a config path that does not exist (defaults must apply). */
async function useNoConfig(): Promise<void> {
  process.env[CONFIG_ENV] = path.join(root, `missing-${++counter}.json`);
}

/** Fresh temp agent dir (with the session dirs seedIfNeeded expects); env pointed at it so the extension never touches the real ledger. */
async function makeAgentDir(): Promise<string> {
  const dir = path.join(root, `agent-${++counter}`);
  await fsp.mkdir(path.join(dir, "sessions"), { recursive: true });
  await fsp.mkdir(path.join(dir, "discarded-sessions"), { recursive: true });
  process.env.PI_CODING_AGENT_DIR = dir;
  return dir;
}

interface Hit {
  path: string;
  query: string;
  auth: string | undefined;
}

interface MockSpec {
  /** Response per request. `delayMs` simulates a slow server. */
  respond: (hit: Hit) => { status?: number; body: unknown | string; delayMs?: number };
}

interface MockServer {
  url: string;
  hits: Hit[];
  close: () => Promise<void>;
}

async function startMock(spec: MockSpec): Promise<MockServer> {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const hit: Hit = {
      path: url.pathname,
      query: url.search.replace(/^\?/, ""),
      auth: req.headers.authorization,
    };
    hits.push(hit);
    const out = spec.respond(hit);
    const done = () => {
      if (typeof out.body === "string") {
        res.writeHead(out.status ?? 200, { "content-type": "text/plain" });
        res.end(out.body);
      } else {
        res.writeHead(out.status ?? 200, { "content-type": "application/json" });
        res.end(JSON.stringify(out.body));
      }
    };
    if (out.delayMs) setTimeout(done, out.delayMs);
    else done();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  let closing: Promise<void> | null = null;
  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    // Idempotent: tests close the server both mid-test (simulate outage) and in finally.
    close: () => {
      closing ??= new Promise<void>((resolve, reject) =>
        server.close((err) =>
          err && (err as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING"
            ? reject(err)
            : resolve(),
        ),
      );
      return closing;
    },
  };
}

/** Port of a server that was started and already closed → guaranteed ECONNREFUSED. */
async function deadPort(): Promise<number> {
  const server = http.createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  return port;
}

async function waitFor(cond: () => boolean | Promise<boolean>, what: string, ms = 4000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await cond()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function cfg(over: Record<string, unknown> = {}): { baseUrl: string; pollMs: number; timeoutMs: number; token: string | null; enabled: boolean } {
  return { baseUrl: "http://127.0.0.1:1", pollMs: 30000, timeoutMs: 5000, token: null, enabled: true, ...over };
}

// ---------------------------------------------------------------------------
// Unit: config loading
// ---------------------------------------------------------------------------

test("config: missing file → DEFAULT_CONFIG", async () => {
  await useNoConfig();
  const { config, invalid } = loadPaperclipConfig();
  assert.equal(invalid, false);
  assert.deepEqual(config, {
    baseUrl: "http://127.0.0.1:3100",
    pollMs: 30000,
    timeoutMs: 5000,
    token: null,
    enabled: true,
  });
  assert.deepEqual(DEFAULT_CONFIG, config);
});

test("config: partial override merges onto defaults", async () => {
  await useConfig(JSON.stringify({ baseUrl: "http://127.0.0.1:9999", enabled: false }));
  const { config, invalid } = loadPaperclipConfig();
  assert.equal(invalid, false);
  assert.equal(config!.baseUrl, "http://127.0.0.1:9999");
  assert.equal(config!.enabled, false);
  assert.equal(config!.pollMs, 30000); // default retained
});

test("config: invalid JSON → { config: null, invalid: true }", async () => {
  await useConfig("{ not json");
  const res = loadPaperclipConfig();
  assert.equal(res.invalid, true);
  assert.equal(res.config, null);
});

test("config: non-object JSON (array / string) → invalid", async () => {
  await useConfig(JSON.stringify(["baseUrl"]));
  assert.equal(loadPaperclipConfig().invalid, true);
  await useConfig(JSON.stringify("http://x"));
  assert.equal(loadPaperclipConfig().invalid, true);
});

test("config: bad per-field values fall back to per-field defaults", async () => {
  // Non-numeric/out-of-type values → per-field default. (Finite-but-out-of-range
  // numbers are CLAMPED, not defaulted — see the clamp test below.)
  await useConfig(
    JSON.stringify({
      baseUrl: "not-a-url",
      pollMs: "soon",
      timeoutMs: null,
      token: 42,
      enabled: "yes",
    }),
  );
  const { config, invalid } = loadPaperclipConfig();
  assert.equal(invalid, false);
  assert.equal(config!.baseUrl, DEFAULT_CONFIG.baseUrl);
  assert.equal(config!.pollMs, DEFAULT_CONFIG.pollMs);
  assert.equal(config!.timeoutMs, DEFAULT_CONFIG.timeoutMs);
  assert.equal(config!.token, null);
  assert.equal(config!.enabled, DEFAULT_CONFIG.enabled);
});

test("config: pollMs clamped to [10000, 3600000], timeoutMs to [1000, 30000]", async () => {
  await useConfig(JSON.stringify({ pollMs: 1, timeoutMs: 1 }));
  let { config } = loadPaperclipConfig();
  assert.equal(config!.pollMs, 10000);
  assert.equal(config!.timeoutMs, 1000);
  await useConfig(JSON.stringify({ pollMs: 1e9, timeoutMs: 1e9 }));
  ({ config } = loadPaperclipConfig());
  assert.equal(config!.pollMs, 3600000);
  assert.equal(config!.timeoutMs, 30000);
});

test("config: string token is kept", async () => {
  await useConfig(JSON.stringify({ token: "sekret" }));
  assert.equal(loadPaperclipConfig().config!.token, "sekret");
});

test("config: env override is used (not the on-disk default path)", async () => {
  const file = await useConfig(JSON.stringify({ baseUrl: "http://127.0.0.1:7777" }));
  assert.equal(configPath(), file);
  assert.equal(loadPaperclipConfig().config!.baseUrl, "http://127.0.0.1:7777");
});

// ---------------------------------------------------------------------------
// Unit: fetchPaperclipTotals against a local mock
// ---------------------------------------------------------------------------

const COMPANY = { id: "c1", name: "Quantinvest" };

function standardMock(over: Partial<MockSpec> = {}): MockSpec {
  return {
    respond: (hit) => {
      if (hit.path === "/api/companies") return { body: [COMPANY] };
      if (hit.path === "/api/companies/c1/agents")
        return { body: [{ id: "a1", name: "Engineer", adapterType: "pi_local" }] };
      if (hit.path === "/api/companies/c1/costs/by-agent")
        return { body: [{ agentId: "a1", inputTokens: 123456, outputTokens: 6543 }] };
      return { status: 404, body: { error: "no route" } };
    },
    ...over,
  };
}

test("fetch: single company sums by-agent rows and sends period=all + bearer token", async () => {
  const mock = await startMock(standardMock());
  const res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url, token: "sekret" }));
  assert.deepEqual(res, { ok: true, input: 123456, output: 6543, companies: 1 });
  const costHit = mock.hits.find((h) => h.path.endsWith("/costs/by-agent"))!;
  assert.ok(costHit, "by-agent must be requested");
  assert.ok(costHit.query.includes("period=all"), `all-time range required, got "${costHit.query}"`);
  for (const h of mock.hits) assert.equal(h.auth, "Bearer sekret");
  await mock.close();
});

test("fetch: no token → no Authorization header", async () => {
  const mock = await startMock(standardMock());
  await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  for (const h of mock.hits) assert.equal(h.auth, undefined);
  await mock.close();
});

test("fetch: two companies are summed; company rows without id are skipped", async () => {
  const mock = await startMock({
    respond: (hit) => {
      if (hit.path === "/api/companies")
        return { body: [{ id: "c1" }, { broken: true }, { id: "c2" }] };
      if (hit.path === "/api/companies/c1/agents") return { body: [] };
      if (hit.path === "/api/companies/c2/agents") return { body: [] };
      if (hit.path === "/api/companies/c1/costs/by-agent")
        return { body: [{ agentId: "a1", inputTokens: 100, outputTokens: 10 }] };
      if (hit.path === "/api/companies/c2/costs/by-agent")
        return { body: [{ agentId: "b1", inputTokens: 200, outputTokens: 20 }] };
      return { status: 404, body: {} };
    },
  });
  const res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  assert.deepEqual(res, { ok: true, input: 300, output: 30, companies: 2 });
  assert.ok(!mock.hits.some((h) => h.path.includes("/broken/")));
  await mock.close();
});

test("fetch: non-pi agents excluded; orphan rows (deleted agents) counted", async () => {
  const mock = await startMock({
    respond: (hit) => {
      if (hit.path === "/api/companies") return { body: [COMPANY] };
      if (hit.path === "/api/companies/c1/agents")
        return {
          body: [
            { id: "a1", name: "Pi", adapterType: "pi_local" },
            { id: "a2", name: "Claude", adapterType: "claude_local" },
            { id: "a3", name: "OpenCode", adapterType: "opencode" },
          ],
        };
      if (hit.path === "/api/companies/c1/costs/by-agent")
        return {
          body: [
            { agentId: "a1", inputTokens: 100, outputTokens: 10 },
            { agentId: "a2", inputTokens: 200, outputTokens: 20 },
            { agentId: "a3", inputTokens: 300, outputTokens: 30 },
            { agentId: "orphan", inputTokens: 400, outputTokens: 40 }, // deleted pi agent
          ],
        };
      return { status: 404, body: {} };
    },
  });
  const res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  assert.deepEqual(res, { ok: true, input: 500, output: 50, companies: 1 }); // 100 + 400, not 200/300
  await mock.close();
});

test("fetch: agents endpoint 500 → count all rows (fail-open for tokens), still ok", async () => {
  const mock = await startMock({
    respond: (hit) => {
      if (hit.path === "/api/companies") return { body: [COMPANY] };
      if (hit.path === "/api/companies/c1/agents") return { status: 500, body: { error: "boom" } };
      if (hit.path === "/api/companies/c1/costs/by-agent")
        return {
          body: [
            { agentId: "a1", inputTokens: 100, outputTokens: 10 },
            { agentId: "a2", inputTokens: 200, outputTokens: 20 },
          ],
        };
      return { status: 404, body: {} };
    },
  });
  const res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  assert.deepEqual(res, { ok: true, input: 300, output: 30, companies: 1 });
  await mock.close();
});

test("fetch: connection refused → offline", async () => {
  const port = await deadPort();
  const res = await fetchPaperclipTotals(cfg({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 2000 }));
  assert.deepEqual(res, { ok: false, reason: "offline" });
});

test("fetch: 401 → auth", async () => {
  const mock = await startMock({ respond: () => ({ status: 401, body: { error: "unauthorized" } }) });
  const res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  assert.deepEqual(res, { ok: false, reason: "auth" });
  await mock.close();
});

test("fetch: non-JSON body → parse", async () => {
  const mock = await startMock({ respond: () => ({ body: "this is not json" }) });
  const res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  assert.deepEqual(res, { ok: false, reason: "parse" });
  await mock.close();
});

test("fetch: companies endpoint 500 → api with status", async () => {
  const mock = await startMock({ respond: () => ({ status: 500, body: { error: "boom" } }) });
  const res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  assert.deepEqual(res, { ok: false, reason: "api", status: 500 });
  await mock.close();
});

test("fetch: slow server → aborted as offline", async () => {
  const mock = await startMock({ respond: () => ({ body: [COMPANY], delayMs: 1500 }) });
  const res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url, timeoutMs: 1000 }));
  assert.deepEqual(res, { ok: false, reason: "offline" });
  await mock.close();
});

test("fetch: by-agent row missing token fields is skipped; all rows missing → parse", async () => {
  let allMissing = false;
  const mock = await startMock({
    respond: (hit) => {
      if (hit.path === "/api/companies") return { body: [COMPANY] };
      if (hit.path === "/api/companies/c1/agents") return { body: [] };
      if (hit.path === "/api/companies/c1/costs/by-agent")
        return {
          body: allMissing
            ? [{ agentId: "a1" }, { agentId: "a2" }]
            : [{ agentId: "a1", inputTokens: 100, outputTokens: 10 }, { agentId: "a3" }],
        };
      return { status: 404, body: {} };
    },
  });
  let res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  assert.deepEqual(res, { ok: true, input: 100, output: 10, companies: 1 });
  allMissing = true;
  res = await fetchPaperclipTotals(cfg({ baseUrl: mock.url }));
  assert.deepEqual(res, { ok: false, reason: "parse" });
  await mock.close();
});

test("fetch: company with no cost events → ok with zeros", async () => {
  const mock = await startMock({
    respond: (hit) => {
      if (hit.path === "/api/companies") return { body: [COMPANY] };
      if (hit.path === "/api/companies/c1/agents") return { body: [] };
      if (hit.path === "/api/companies/c1/costs/by-agent") return { body: [] };
      return { status: 404, body: {} };
    },
  });
  assert.deepEqual(await fetchPaperclipTotals(cfg({ baseUrl: mock.url })), {
    ok: true, input: 0, output: 0, companies: 1,
  });
  await mock.close();
});

// ---------------------------------------------------------------------------
// Wiring: token-counter.ts footer with a live mock (fake pi API)
// ---------------------------------------------------------------------------

function fakePi() {
  const handlers: Record<string, (event: any, ctx: any) => Promise<void>> = {};
  const commands: Record<string, unknown> = {};
  const api = {
    on: (name: string, h: (event: any, ctx: any) => Promise<void>) => {
      handlers[name] = h;
    },
    registerCommand: (name: string, def: unknown) => {
      commands[name] = def;
    },
  };
  return { handlers, commands, api };
}

/** tui ctx capturing footer status text (theme identity is stable across calls). */
function statusCtx(): { ctx: any; status: () => string | undefined } {
  let text: string | undefined;
  const theme = { fg: (_color: string, s: string) => s };
  const ctx: any = {
    mode: "tui",
    ui: {
      theme,
      setStatus: (_key: string, value: string | undefined) => {
        text = value;
      },
      notify: () => undefined,
    },
  };
  return { ctx, status: () => text };
}

async function runExtension(): Promise<ReturnType<typeof fakePi>> {
  const fake = fakePi();
  extension(fake.api as Parameters<typeof extension>[0]);
  return fake;
}

const GLOBAL_PART = "Σ↑0 Σ↓0 (global)";

test("wiring: paperclip segment in footer with totals from the API", async () => {
  await makeAgentDir();
  const mock = await startMock(standardMock());
  await useConfig(JSON.stringify({ baseUrl: mock.url }));
  const fake = await runExtension();
  const { ctx, status } = statusCtx();
  try {
    await fake.handlers.session_start({}, ctx);
    await waitFor(
      () => (status() ?? "").includes("Σ↑123.5k Σ↓6.5k (paperclip)"),
      "paperclip segment with formatted totals",
    );
    assert.ok(status()!.startsWith(GLOBAL_PART), `global part first, got: ${status()}`);
  } finally {
    await fake.handlers.session_shutdown({}, ctx);
    await mock.close();
  }
});

test("wiring: server down → paperclip:offline, global part intact, no throw", async () => {
  await makeAgentDir();
  const mock = await startMock(standardMock());
  await useConfig(JSON.stringify({ baseUrl: mock.url }));
  const fake = await runExtension();
  const { ctx, status } = statusCtx();
  try {
    await fake.handlers.session_start({}, ctx);
    await waitFor(() => (status() ?? "").includes("(paperclip)"), "initial paperclip segment");

    await mock.close(); // server is now gone
    await fake.handlers.session_start({}, ctx); // session switch → immediate poll
    await waitFor(() => (status() ?? "").includes("paperclip:offline"), "offline marker");
    assert.ok(status()!.startsWith(GLOBAL_PART), `global part intact, got: ${status()}`);
  } finally {
    await fake.handlers.session_shutdown({}, ctx);
    await mock.close(); // idempotent
  }
});

test("wiring: config rewritten between polls self-heals (no pi restart)", async () => {
  await makeAgentDir();
  const dead = await deadPort();
  await useConfig(JSON.stringify({ baseUrl: `http://127.0.0.1:${dead}` }));
  const fake = await runExtension();
  const { ctx, status } = statusCtx();
  // Recovery mock exists from the start; the config only points at it later.
  const mock = await startMock({
    respond: (hit) => {
      if (hit.path === "/api/companies") return { body: [COMPANY] };
      if (hit.path === "/api/companies/c1/agents") return { body: [] };
      if (hit.path === "/api/companies/c1/costs/by-agent")
        return { body: [{ agentId: "a1", inputTokens: 2500000, outputTokens: 100000 }] };
      return { status: 404, body: {} };
    },
  });
  try {
    await fake.handlers.session_start({}, ctx);
    await waitFor(() => (status() ?? "").includes("paperclip:offline"), "offline marker");

    await useConfig(JSON.stringify({ baseUrl: mock.url })); // user "moved" paperclip
    await fake.handlers.session_start({}, ctx);
    await waitFor(() => (status() ?? "").includes("Σ↑2.5M Σ↓100.0k (paperclip)"), "recovered segment");
  } finally {
    await fake.handlers.session_shutdown({}, ctx);
    await mock.close();
  }
});

test("wiring: invalid config file → paperclip:config marker", async () => {
  await makeAgentDir();
  await useConfig("{ broken");
  const fake = await runExtension();
  const { ctx, status } = statusCtx();
  try {
    await fake.handlers.session_start({}, ctx);
    await waitFor(() => (status() ?? "").includes("paperclip:config"), "config marker");
    assert.ok(status()!.startsWith(GLOBAL_PART));
  } finally {
    await fake.handlers.session_shutdown({}, ctx);
  }
});

test("wiring: enabled:false → no paperclip segment at all", async () => {
  await makeAgentDir();
  const mock = await startMock(standardMock());
  await useConfig(JSON.stringify({ baseUrl: mock.url, enabled: false }));
  const fake = await runExtension();
  const { ctx, status } = statusCtx();
  try {
    await fake.handlers.session_start({}, ctx);
    await waitFor(() => (status() ?? "").includes("(global)"), "global part rendered");
    assert.ok(!status()!.includes("paperclip"), `no paperclip segment expected, got: ${status()}`);
    assert.equal(mock.hits.length, 0, "no requests when disabled");
  } finally {
    await fake.handlers.session_shutdown({}, ctx);
    await mock.close();
  }
});

test("wiring: poll is interval-gated — immediate re-scan does not re-poll", async () => {
  await makeAgentDir();
  const mock = await startMock(standardMock());
  await useConfig(JSON.stringify({ baseUrl: mock.url, pollMs: 10000 }));
  const fake = await runExtension();
  const { ctx } = statusCtx();
  try {
    await fake.handlers.session_start({}, ctx);
    await waitFor(() => mock.hits.length >= 3, "initial poll (companies + agents + by-agent)");
    const afterFirst = mock.hits.length;

    await fake.handlers.session_before_switch({}, ctx); // triggers a scan, but poll is not due yet
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(mock.hits.length, afterFirst, "no second poll within the poll interval");
  } finally {
    await fake.handlers.session_shutdown({}, ctx);
    await mock.close();
  }
});
