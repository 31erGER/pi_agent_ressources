// full-confirmation-mode.test.mjs — unit + wiring tests for the
// full-confirmation-mode extension.
//
// Run:  node --test test/   (from ~/.pi/agent/projects/confirmation-dialogs/full-confirmation-mode)
//
// Contract under test:
//   - /confirmation-mode parsing: no arg toggles, strict|on / loose|off set,
//     anything else is invalid and must not change the mode.
//   - Footer text is exactly "mode: loose" / "mode: strict"; session_start
//     always resets to loose; session_shutdown clears the status.
//   - The dialog has NO timer / auto-approval: it waits until Yes, No or Esc.
//   - Loose mode never prompts; strict mode prompts for every bash call and
//     only Yes allows it; No/Esc/dialog-error/no-UI blocks. Non-bash tools
//     are never gated.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createJiti } from "file:///home/julian/.pi/agent/install/releases/1.9.0/node_modules/jiti/lib/jiti.mjs";

const REL = "/home/julian/.pi/agent/install/releases/1.9.0/node_modules";
const jiti = createJiti(import.meta.url, {
  moduleCache: false,
  interopDefault: true,
  alias: {
    "@earendil-works/pi-coding-agent": `${REL}/@earendil-works/pi-coding-agent/dist/index.js`,
    "@earendil-works/pi-tui": `${REL}/@earendil-works/pi-tui/dist/index.js`,
  },
});
const mod = jiti("/home/julian/.pi/agent/extensions/full-confirmation-mode.ts");
const factory = mod.default ?? mod;

// Keep the suite silent: never ring the real bell.
mod.setChime(() => {});

// ---- pure helpers -----------------------------------------------------------

test("parseModeArg: no argument toggles", () => {
  assert.deepEqual(mod.parseModeArg(""), { kind: "toggle" });
  assert.deepEqual(mod.parseModeArg("   "), { kind: "toggle" });
});

test("parseModeArg: strict/on and loose/off set the mode (case-insensitive)", () => {
  assert.deepEqual(mod.parseModeArg("strict"), { kind: "set", mode: "strict" });
  assert.deepEqual(mod.parseModeArg("on"), { kind: "set", mode: "strict" });
  assert.deepEqual(mod.parseModeArg("Strict"), { kind: "set", mode: "strict" });
  assert.deepEqual(mod.parseModeArg("loose"), { kind: "set", mode: "loose" });
  assert.deepEqual(mod.parseModeArg("off"), { kind: "set", mode: "loose" });
});

test("parseModeArg: anything else is invalid", () => {
  assert.deepEqual(mod.parseModeArg("banana"), { kind: "invalid" });
  assert.deepEqual(mod.parseModeArg("strictish"), { kind: "invalid" });
});

test("nextMode: toggle flips, set overrides, invalid yields null", () => {
  assert.equal(mod.nextMode("loose", { kind: "toggle" }), "strict");
  assert.equal(mod.nextMode("strict", { kind: "toggle" }), "loose");
  assert.equal(mod.nextMode("loose", { kind: "set", mode: "loose" }), "loose");
  assert.equal(mod.nextMode("strict", { kind: "set", mode: "loose" }), "loose");
  assert.equal(mod.nextMode("loose", { kind: "invalid" }), null);
});

test("formatStatus: exact footer text, dot-separated like the token counter", () => {
  assert.equal(mod.formatStatus("loose"), "· mode: loose");
  assert.equal(mod.formatStatus("strict"), "· mode: strict");
});

test("renderCommandLines: wraps long lines and keeps newlines", () => {
  const theme = { fg: (_c, t) => t, bold: (t) => t };
  const lines = mod.renderCommandLines("echo hello\nls -la", theme, 80);
  assert.deepEqual(lines, ["echo hello", "ls -la"]);
  const wrapped = mod.renderCommandLines("x".repeat(30), theme, 10);
  assert.ok(wrapped.length > 1);
  assert.ok(wrapped.every((l) => l.length <= 10));
});

// ---- fake ui.custom harness -------------------------------------------------

const fakeTheme = { fg: (_c, t) => t, bold: (t) => t };
const fakeKeybindings = {
  matches: (data, action) =>
    (action === "tui.select.confirm" && data === "\n") ||
    (action === "tui.select.cancel" && data === "\x1b") ||
    (action === "tui.select.up" && data === "\x1b[A") ||
    (action === "tui.select.down" && data === "\x1b[B"),
};

/** ctx whose ui.custom runs the factory and captures the component; the
 *  promise resolves when the component calls done(). */
function customCtx() {
  const captured = {};
  return {
    mode: "tui",
    hasUI: true,
    captured,
    ui: {
      notify: () => {},
      setStatus: () => {},
      theme: fakeTheme,
      custom: (factoryFn) =>
        new Promise((resolve) => {
          captured.component = factoryFn({ requestRender: () => {} }, fakeTheme, fakeKeybindings, resolve);
        }),
    },
  };
}

test("dialog: initial render shows the full command and no timer text", async () => {
  const ctx = customCtx();
  const p = mod.askConfirmation(ctx, "git status && echo done");
  await new Promise((r) => setTimeout(r, 10));
  const text = ctx.captured.component.render(60).join("\n");
  assert.match(text, /full-confirmation-mode/);
  assert.match(text, /git status && echo done/);
  assert.match(text, /Allow this once\?/);
  assert.match(text, /→ Yes/); // Yes pre-selected
  assert.doesNotMatch(text, /auto-approv/i);
  assert.doesNotMatch(text, /remaining|countdown/i);
  ctx.captured.component.handleInput("\n"); // Enter on Yes
  assert.equal(await p, true);
});

test("dialog: Enter on Yes allows, down + Enter denies, Esc denies", async () => {
  const ctx1 = customCtx();
  const p1 = mod.askConfirmation(ctx1, "ls");
  await new Promise((r) => setTimeout(r, 10));
  ctx1.captured.component.handleInput("\n");
  assert.equal(await p1, true);

  const ctx2 = customCtx();
  const p2 = mod.askConfirmation(ctx2, "ls");
  await new Promise((r) => setTimeout(r, 10));
  ctx2.captured.component.handleInput("\x1b[B"); // down -> No
  ctx2.captured.component.handleInput("\n");
  assert.equal(await p2, false);

  const ctx3 = customCtx();
  const p3 = mod.askConfirmation(ctx3, "ls");
  await new Promise((r) => setTimeout(r, 10));
  ctx3.captured.component.handleInput("\x1b"); // Esc
  assert.equal(await p3, false);
});

test("dialog: j/k navigate like the arrow keys", async () => {
  const ctx = customCtx();
  const p = mod.askConfirmation(ctx, "ls");
  await new Promise((r) => setTimeout(r, 10));
  ctx.captured.component.handleInput("j"); // down -> No
  ctx.captured.component.handleInput("\n");
  assert.equal(await p, false);

  const ctx2 = customCtx();
  const p2 = mod.askConfirmation(ctx2, "ls");
  await new Promise((r) => setTimeout(r, 10));
  ctx2.captured.component.handleInput("j");
  ctx2.captured.component.handleInput("k"); // back up -> Yes
  ctx2.captured.component.handleInput("\n");
  assert.equal(await p2, true);
});

test("dialog: waits indefinitely — no input, no resolution", async () => {
  const ctx = customCtx();
  let resolved = false;
  const p = mod.askConfirmation(ctx, "ls").then((v) => {
    resolved = true;
    return v;
  });
  await new Promise((r) => setTimeout(r, 120)); // would exceed any short timer
  assert.equal(resolved, false);
  ctx.captured.component.handleInput("\n");
  assert.equal(await p, true);
});

test("dialog fallback: without ui.custom, ui.confirm decides", async () => {
  const seen = [];
  const yes = {
    mode: "tui",
    hasUI: true,
    ui: { confirm: async (title, message) => { seen.push([title, message]); return true; } },
  };
  assert.equal(await mod.askConfirmation(yes, "rm file.txt"), true);
  assert.match(seen[0][1], /rm file\.txt/);

  const no = { mode: "tui", hasUI: true, ui: { confirm: async () => false } };
  assert.equal(await mod.askConfirmation(no, "rm file.txt"), false);
});

// ---- wiring -----------------------------------------------------------------

function loadExtension() {
  const handlers = {};
  const commands = {};
  const pi = {
    on: (name, fn) => { handlers[name] = fn; },
    registerCommand: (name, def) => { commands[name] = def; },
    getSessionName: () => "test",
  };
  factory(pi);
  return { handlers, commands };
}

function sessionCtx(extra = {}) {
  const statusCalls = [];
  const notifications = [];
  return {
    mode: "tui",
    hasUI: true,
    statusCalls,
    notifications,
    ui: {
      setStatus: (key, value) => statusCalls.push([key, value]),
      notify: (message, type) => notifications.push([message, type]),
      theme: fakeTheme,
      ...extra,
    },
  };
}

test("wiring: registers /confirmation-mode and the expected handlers", () => {
  const { handlers, commands } = loadExtension();
  assert.deepEqual(Object.keys(commands), ["confirmation-mode"]);
  assert.equal(typeof handlers.tool_call, "function");
  assert.equal(typeof handlers.session_start, "function");
  assert.equal(typeof handlers.session_shutdown, "function");
});

test("session_start: starts loose and shows the footer status", async () => {
  const { handlers } = loadExtension();
  const ctx = sessionCtx();
  await handlers.session_start({}, ctx);
  assert.deepEqual(ctx.statusCalls, [["mode", "· mode: loose"]]);
});

test("loose mode: bash runs without any dialog", async () => {
  const { handlers } = loadExtension();
  const ctx = sessionCtx({
    custom: async () => { throw new Error("dialog must not open in loose mode"); },
    confirm: async () => { throw new Error("dialog must not open in loose mode"); },
  });
  await handlers.session_start({}, ctx);
  assert.equal(await handlers.tool_call({ toolName: "bash", input: { command: "rm -rf /tmp/x" } }, ctx), undefined);
});

test("strict mode: non-bash tools are never gated", async () => {
  const { handlers, commands } = loadExtension();
  const ctx = sessionCtx({ custom: async () => { throw new Error("no dialog for read"); } });
  await handlers.session_start({}, ctx);
  await commands["confirmation-mode"].handler("strict", ctx);
  assert.equal(await handlers.tool_call({ toolName: "read", input: { path: "x" } }, ctx), undefined);
});

test("strict mode: Yes allows, No blocks with a no-retry reason", async () => {
  const { handlers, commands } = loadExtension();
  const yesCtx = customCtx();
  yesCtx.ui.setStatus = () => {};
  yesCtx.ui.notify = () => {};
  await handlers.session_start({}, yesCtx);
  await commands["confirmation-mode"].handler("strict", yesCtx);
  const p = handlers.tool_call({ toolName: "bash", input: { command: "ls" } }, yesCtx);
  await new Promise((r) => setTimeout(r, 10));
  yesCtx.captured.component.handleInput("\n"); // Yes
  assert.equal(await p, undefined);

  const noCtx = customCtx();
  noCtx.ui.setStatus = () => {};
  noCtx.ui.notify = () => {};
  await handlers.session_start({}, noCtx);
  await commands["confirmation-mode"].handler("strict", noCtx);
  const p2 = handlers.tool_call({ toolName: "bash", input: { command: "ls" } }, noCtx);
  await new Promise((r) => setTimeout(r, 10));
  noCtx.captured.component.handleInput("\x1b"); // Esc
  const blocked = await p2;
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /full-confirmation-mode/);
  assert.match(blocked.reason, /Do not retry/);
});

test("strict mode: no UI blocks instead of running", async () => {
  const { handlers, commands } = loadExtension();
  const ctx = { hasUI: false, mode: "print", ui: {} };
  const session = sessionCtx();
  await handlers.session_start({}, session);
  await commands["confirmation-mode"].handler("strict", session);
  const result = await handlers.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
  assert.equal(result.block, true);
});

test("strict mode: a dialog error blocks", async () => {
  const { handlers, commands } = loadExtension();
  const ctx = sessionCtx({ custom: async () => { throw new Error("boom"); }, confirm: async () => true });
  await handlers.session_start({}, ctx);
  await commands["confirmation-mode"].handler("strict", ctx);
  const result = await handlers.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
  assert.equal(result.block, true);
});

test("command: toggle flips and updates the footer; invalid arg changes nothing", async () => {
  const { handlers, commands } = loadExtension();
  const ctx = sessionCtx();
  await handlers.session_start({}, ctx);
  await commands["confirmation-mode"].handler("", ctx); // toggle -> strict
  assert.deepEqual(ctx.statusCalls.at(-1), ["mode", "· mode: strict"]);
  await commands["confirmation-mode"].handler("banana", ctx);
  assert.equal(ctx.statusCalls.length, 2); // no new status write
  assert.match(ctx.notifications.at(-1)[0], /Unknown argument/);
  await commands["confirmation-mode"].handler("off", ctx); // -> loose
  assert.deepEqual(ctx.statusCalls.at(-1), ["mode", "· mode: loose"]);
});

test("session_start resets strict back to loose; shutdown clears the status", async () => {
  const { handlers, commands } = loadExtension();
  const ctx = sessionCtx({ custom: async () => { throw new Error("must not prompt after reset"); } });
  await handlers.session_start({}, ctx);
  await commands["confirmation-mode"].handler("strict", ctx);
  await handlers.session_start({}, ctx); // new session -> loose again
  assert.deepEqual(ctx.statusCalls.at(-1), ["mode", "· mode: loose"]);
  assert.equal(await handlers.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx), undefined);

  await handlers.session_shutdown({}, ctx);
  assert.deepEqual(ctx.statusCalls.at(-1), ["mode", undefined]);
});