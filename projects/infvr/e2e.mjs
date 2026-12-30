/**
 * e2e.mjs — end-to-end test for the InfVR reasoning-effort wiring (PLAN step 4).
 *
 * Run: node /home/julian/.pi/agent/projects/infvr/e2e.mjs
 *
 * Spins up a mock OpenAI-compatible InfVR gateway on 127.0.0.1 (random port), then runs the
 * real `pi` CLI in print mode against it (global extensions load, so extensions/infvr.ts +
 * the efforts.json auto-creation are exercised for real). The child is pointed at the mock
 * via INFVR_BASE_URL and isolated from the real efforts file via INFVR_EFFORTS_FILE
 * (LM_STUDIO_EFFORTS_FILE/LM_STUDIO_BASE_URL are set to throwaway values so the sibling
 * lmstudio extension cannot touch the real file either).
 *
 * Asserts that the captured /v1/chat/completions JSON body carries the expected
 * `reasoning_effort` per thinking level — the same contract as the LM Studio e2e:
 *
 *   - --thinking off  -> "none"  (default entry maps off -> none)
 *   - --thinking high -> "high"
 *   - --thinking max  -> "xhigh" (default entry maps max -> xhigh)
 *   - pre-seeded per-model custom entry wins over the defaults
 *   - a model id with no entry gets one auto-created with DEFAULT_ENTRY
 *
 * Exit code 0 = all assertions passed.
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const PI_BIN = "/home/julian/.pi/agent/bin/pi";
const RUN_CWD = "/tmp/infvr-e2e-run"; // stable temp cwd (no .pi project -> no trust prompt)
const RUN_TIMEOUT_MS = 120_000;

const failures = [];
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  -> ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

// ------------------------------------------------------------------ mock server

const captured = []; // { model, body } per POST /v1/chat/completions

function sseChunk(model, delta, finishReason = null, usage = null) {
  const msg = { id: "cmpl-1", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason: finishReason }] };
  if (usage) msg.usage = usage;
  return `data: ${JSON.stringify(msg)}\n\n`;
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/v1/models") {
    // InfVR-style catalog: context published per entry, no capabilities field.
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: [
          { created: 0, context_length: 32000, context_window: 32000, id: "mock-infvr-thinking", max_model_len: 32000, object: "model", owned_by: "infvr" },
          { created: 0, context_length: 32000, context_window: 32000, id: "mock-infvr-custom", max_model_len: 32000, object: "model", owned_by: "infvr" },
          { created: 0, id: "vae", object: "model", owned_by: "infvr" }, // filtered: non-chat
        ],
      }),
    );
    return;
  }
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      captured.push({ body });
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const model = body.model ?? "mock";
      res.write(sseChunk(model, { role: "assistant", content: "" }));
      res.write(sseChunk(model, { content: "ok" }));
      res.write(sseChunk(model, {}, "stop", { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 }));
      res.write("data: [DONE]\n\n");
      res.end();
    });
    return;
  }
  // Everything else (e.g. LM Studio's /api/v0/models) fails fast and non-fatal.
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: `mock: ${req.method} ${req.url} not found` } }));
});

function runPi(args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    // Strip ALL PI_* vars: this script runs inside a live pi session and the child
    // must never inherit PI_SESSION_ID/PI_SESSION_FILE (would resume this session).
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_"))),
      ...extraEnv,
    };
    const child = spawn(PI_BIN, args, {
      cwd: RUN_CWD,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`pi run timed out after ${RUN_TIMEOUT_MS}ms: ${args.join(" ")}`));
    }, RUN_TIMEOUT_MS);
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve({ stdout, stderr })
        : reject(new Error(`pi exited ${code}\nstdout: ${stdout.slice(-500)}\nstderr: ${stderr.slice(-500)}`));
    });
  });
}

// --------------------------------------------------------------------------- run

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "infvr-e2e-"));
const effortsPath = path.join(tmp, "efforts.json");
// Pre-seeded custom entry: proves per-model values from the shared file win over defaults.
await fs.writeFile(
  effortsPath,
  `${JSON.stringify(
    {
      "mock-infvr-custom": { off: "off", minimal: null, low: null, medium: null, high: "minimal", xhigh: "xhigh", max: "low" },
    },
    null,
    2,
  )}\n`,
);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

function infvrEnv() {
  return {
    INFVR_BASE_URL: `${baseUrl}/v1`,
    INFVR_EFFORTS_FILE: effortsPath,
    // Keep the sibling lmstudio extension away from the real efforts.json / LM Studio.
    LM_STUDIO_BASE_URL: baseUrl,
    LM_STUDIO_EFFORTS_FILE: path.join(tmp, "lmstudio-efforts.json"),
  };
}

function bodiesSince(idx) {
  return captured.slice(idx);
}

async function case1_off() {
  const start = captured.length;
  const r = await runPi(["--print", "Reply with the single word: ok", "--provider", "infvr", "--model", "mock-infvr-thinking", "--thinking", "off"], infvrEnv());
  check("off: pi exited 0 and replied 'ok'", r.stdout.trim() === "ok", JSON.stringify(r.stdout.slice(-200)));
  const bodies = bodiesSince(start);
  check("off: exactly one completion request", bodies.length === 1, `got ${bodies.length}`);
  const effort = bodies[0]?.body?.reasoning_effort;
  check('--thinking off: reasoning_effort === "none" (default entry off->none)', effort === "none", `got ${JSON.stringify(effort)}`);
}

async function case2_high() {
  const start = captured.length;
  const r = await runPi(["--print", "Reply with the single word: ok", "--provider", "infvr", "--model", "mock-infvr-thinking", "--thinking", "high"], infvrEnv());
  check("high: pi exited 0 and replied 'ok'", r.stdout.trim() === "ok", JSON.stringify(r.stdout.slice(-200)));
  const bodies = bodiesSince(start);
  check("high: exactly one completion request", bodies.length === 1, `got ${bodies.length}`);
  const effort = bodies[0]?.body?.reasoning_effort;
  check('--thinking high: reasoning_effort === "high"', effort === "high", `got ${JSON.stringify(effort)}`);
}

async function case3_max() {
  const start = captured.length;
  const r = await runPi(["--print", "Reply with the single word: ok", "--provider", "infvr", "--model", "mock-infvr-thinking", "--thinking", "max"], infvrEnv());
  check("max: pi exited 0 and replied 'ok'", r.stdout.trim() === "ok", JSON.stringify(r.stdout.slice(-200)));
  const bodies = bodiesSince(start);
  check("max: exactly one completion request", bodies.length === 1, `got ${bodies.length}`);
  const effort = bodies[0]?.body?.reasoning_effort;
  check('--thinking max: reasoning_effort === "xhigh" (default entry max->xhigh)', effort === "xhigh", `got ${JSON.stringify(effort)}`);
}

async function case4_customEntry() {
  const start = captured.length;
  const r = await runPi(["--print", "Reply with the single word: ok", "--provider", "infvr", "--model", "mock-infvr-custom", "--thinking", "max"], infvrEnv());
  check("custom: pi exited 0 and replied 'ok'", r.stdout.trim() === "ok", JSON.stringify(r.stdout.slice(-200)));
  const bodies = bodiesSince(start);
  check("custom: exactly one completion request", bodies.length === 1, `got ${bodies.length}`);
  const effort = bodies[0]?.body?.reasoning_effort;
  check('custom entry wins: --thinking max -> "low" (pre-seeded value, not the default "xhigh")', effort === "low", `got ${JSON.stringify(effort)}`);
}

async function case5_customHigh() {
  const start = captured.length;
  const r = await runPi(["--print", "Reply with the single word: ok", "--provider", "infvr", "--model", "mock-infvr-custom", "--thinking", "high"], infvrEnv());
  check("custom high: pi exited 0 and replied 'ok'", r.stdout.trim() === "ok", JSON.stringify(r.stdout.slice(-200)));
  const bodies = bodiesSince(start);
  check("custom high: exactly one completion request", bodies.length === 1, `got ${bodies.length}`);
  const effort = bodies[0]?.body?.reasoning_effort;
  check('custom entry wins: --thinking high -> "minimal" (pre-seeded value)', effort === "minimal", `got ${JSON.stringify(effort)}`);
}

await fs.mkdir(RUN_CWD, { recursive: true });
await case1_off();
await case2_high();
await case3_max();
await case4_customEntry();
await case5_customHigh();

// Efforts file auto-creation (the shared-file contract, temp variant):
try {
  const file = JSON.parse(await fs.readFile(effortsPath, "utf8"));
  check("mock-infvr-thinking auto-created in the efforts file", file["mock-infvr-thinking"] !== undefined, JSON.stringify(Object.keys(file)));
  check("mock-infvr-custom entry kept (not clobbered by the refresh)", file["mock-infvr-custom"] !== undefined);
  const e = file["mock-infvr-thinking"] ?? {};
  check(
    "auto entry defaults (off=none, high=high, xhigh=xhigh, max=xhigh)",
    e.off === "none" && e.high === "high" && e.xhigh === "xhigh" && e.max === "xhigh",
    JSON.stringify(e),
  );
  const c = file["mock-infvr-custom"] ?? {};
  check("custom entry values survived (high=minimal, max=low, explicit nulls kept)", c.high === "minimal" && c.max === "low" && c.low === null, JSON.stringify(c));
} catch (err) {
  check("efforts file readable after runs", false, String(err));
}

server.close();
await fs.rm(tmp, { recursive: true, force: true });

console.log(failures.length === 0 ? "\nALL E2E CHECKS PASSED" : `\n${failures.length} E2E CHECK(S) FAILED`);
process.exit(failures.length === 0 ? 0 : 1);
