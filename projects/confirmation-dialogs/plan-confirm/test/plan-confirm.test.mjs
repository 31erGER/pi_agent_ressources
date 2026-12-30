// plan-confirm.test.mjs — unit + wiring tests for the confirm_plan extension.
//
// Run:  node --test test/   (from ~/.pi/agent/projects/confirmation-dialogs/plan-confirm)
//
// Contract under test:
//   - PLAN_TIMEOUT_MS is exactly 5 minutes (300_000 ms).
//   - decideFromChoice(): "yes" -> approved; "timeout" -> approved with
//     outcome "auto-approved-timeout"; "no" -> rejected.
//   - The custom dialog (ui.custom) renders a live countdown + progress bar
//     at the top, ticks down on its interval, and resolves "yes" / "no" /
//     "timeout" from Enter / Esc / expiry. Falls back to ui.confirm +
//     AbortSignal when ui.custom is unavailable.
//   - No UI (non-tui mode) -> isError, never approved, no dialog.
//   - Wiring: the extension registers exactly one tool named "confirm_plan".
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
const mod = jiti("/home/julian/.pi/agent/extensions/plan-confirm.ts");
const factory = mod.default ?? mod;

test("PLAN_TIMEOUT_MS is exactly 5 minutes", () => {
  assert.equal(mod.PLAN_TIMEOUT_MS, 300_000);
});

test("decideFromChoice: yes approves", () => {
  assert.deepEqual(mod.decideFromChoice("yes"), { approved: true, outcome: "approved" });
});

test("decideFromChoice: timeout auto-approves", () => {
  assert.deepEqual(mod.decideFromChoice("timeout"), {
    approved: true,
    outcome: "auto-approved-timeout",
  });
});

test("decideFromChoice: no rejects", () => {
  assert.deepEqual(mod.decideFromChoice("no"), { approved: false, outcome: "rejected" });
});

// Toast format mirrors notify-on-settle's settle toast: fixed label as
// title, "Session: <name>" as body (not the other way round).
test("buildPlanToast: title is 'Plan needs confirmation', body is 'Session: <name>'", () => {
  assert.deepEqual(mod.buildPlanToast("my-session"), {
    title: "Plan needs confirmation",
    body: "Session: my-session",
  });
});

test("buildPlanToast: falls back to 'Pi' when no session name is set", () => {
  assert.deepEqual(mod.buildPlanToast(undefined), {
    title: "Plan needs confirmation",
    body: "Session: Pi",
  });
  assert.deepEqual(mod.buildPlanToast(null), {
    title: "Plan needs confirmation",
    body: "Session: Pi",
  });
});

test("formatCountdown renders mm:ss", () => {
  assert.equal(mod.formatCountdown(300_000), "5:00");
  assert.equal(mod.formatCountdown(10_000), "0:10");
  assert.equal(mod.formatCountdown(65_000), "1:05");
  assert.equal(mod.formatCountdown(0), "0:00");
});

test("buildDialogMessage mentions the step and the 5-minute auto-approval", () => {
  const msg = mod.buildDialogMessage({ step: 2, summary: "Add cache layer" }, 300_000);
  assert.match(msg, /Step 2/);
  assert.match(msg, /Add cache layer/);
  assert.match(msg, /5 min/);
  assert.match(msg, /automatically/);
});

test("buildDialogMessage derives the wait time from the timeout (10 s test mode)", () => {
  const msg = mod.buildDialogMessage({ step: 1, summary: "x" }, 10_000);
  assert.match(msg, /10 s/);
  assert.doesNotMatch(msg, /5 min/);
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

/** ctx whose ui.custom runs the factory and captures the component. */
function customCtx() {
  const captured = {};
  return {
    mode: "tui",
    captured,
    ui: {
      notify: () => {},
      custom: async (factoryFn) => {
        const tui = { requestRender: () => {} };
        const done = (v) => {
          captured.result = v;
        };
        captured.component = factoryFn(tui, fakeTheme, fakeKeybindings, done);
        return new Promise((resolve) => {
          captured.resolve = resolve;
          // Resolve as soon as the component calls done().
          const iv = setInterval(() => {
            if (captured.result !== undefined) {
              clearInterval(iv);
              resolve(captured.result);
            }
          }, 5);
        });
      },
    },
  };
}

test("custom dialog: initial render shows countdown + progress bar at the top", async () => {
  const ctx = customCtx();
  const p = mod.runPlanConfirmation(ctx, { step: 1, summary: "Add cache" }, 10_000);
  await new Promise((r) => setTimeout(r, 20));
  const lines = ctx.captured.component.render(60);
  assert.match(lines.join("\n"), /Auto-approv\w* in 0:10/);
  assert.match(lines.join("\n"), /[▓░]/); // progress bar
  assert.match(lines.join("\n"), /Add cache/);
  ctx.captured.component.handleInput("\n"); // Enter on Yes -> resolves
  const r = await p;
  assert.equal(r.details.outcome, "approved");
});

test("custom dialog: countdown ticks down on the interval", async () => {
  const ctx = customCtx();
  const p = mod.runPlanConfirmation(ctx, { step: 1, summary: "x" }, 10_000);
  await new Promise((r) => setTimeout(r, 20));
  assert.match(ctx.captured.component.render(60).join("\n"), /0:10/);
  await new Promise((r) => setTimeout(r, 1150));
  assert.match(ctx.captured.component.render(60).join("\n"), /0:09/);
  ctx.captured.component.handleInput("\n");
  await p;
});

test("custom dialog: arrow key pauses the countdown", async () => {
  const ctx = customCtx();
  const p = mod.runPlanConfirmation(ctx, { step: 1, summary: "x" }, 10_000);
  await new Promise((r) => setTimeout(r, 20));
  ctx.captured.component.handleInput("\x1b[B"); // down arrow -> pause
  await new Promise((r) => setTimeout(r, 1150));
  const text = ctx.captured.component.render(60).join("\n");
  assert.match(text, /Paused/i);
  assert.match(text, /0:10/); // frozen, not 0:09
  ctx.captured.component.handleInput("\x1b[A"); // up -> back to Yes
  ctx.captured.component.handleInput("\n"); // Enter -> approved
  const r = await p;
  assert.equal(r.details.outcome, "approved");
});

test("custom dialog: paused timer never auto-approves past the original timeout", async () => {
  const ctx = customCtx();
  const p = mod.runPlanConfirmation(ctx, { step: 1, summary: "x" }, 300);
  await new Promise((r) => setTimeout(r, 20));
  ctx.captured.component.handleInput("\x1b[B"); // pause before expiry
  await new Promise((r) => setTimeout(r, 500)); // past the original 300 ms
  assert.equal(ctx.captured.result, undefined); // still waiting for the user
  ctx.captured.component.handleInput("\x1b"); // Esc -> rejected, not auto-approved
  const r = await p;
  assert.equal(r.details.approved, false);
  assert.equal(r.details.outcome, "rejected");
});

test("custom dialog: Esc rejects", async () => {
  const ctx = customCtx();
  const p = mod.runPlanConfirmation(ctx, { step: 1, summary: "x" }, 60_000);
  await new Promise((r) => setTimeout(r, 20));
  ctx.captured.component.handleInput("\x1b");
  const r = await p;
  assert.equal(r.details.approved, false);
  assert.equal(r.details.outcome, "rejected");
});

test("custom dialog: expiry auto-approves without input", async () => {
  const ctx = customCtx();
  const r = await mod.runPlanConfirmation(ctx, { step: 1, summary: "x" }, 30);
  assert.equal(r.details.approved, true);
  assert.equal(r.details.outcome, "auto-approved-timeout");
});

test("fallback: without ui.custom, ui.confirm + AbortSignal still distinguishes timeout", async () => {
  const ctx = {
    mode: "tui",
    ui: {
      notify: () => {},
      confirm: async (_t, _m, opts) => {
        await new Promise((resolve) =>
          opts.signal.addEventListener("abort", resolve, { once: true }),
        );
        return false;
      },
    },
  };
  const r = await mod.runPlanConfirmation(ctx, { step: 1, summary: "x" }, 20);
  assert.equal(r.details.approved, true);
  assert.equal(r.details.outcome, "auto-approved-timeout");
});

test("runPlanConfirmation: non-tui mode -> isError, never approved, no dialog", async () => {
  let called = false;
  const ctx = {
    mode: "print",
    ui: {
      custom: async () => {
        called = true;
      },
      confirm: async () => {
        called = true;
        return true;
      },
    },
  };
  const r = await mod.runPlanConfirmation(ctx, { step: 1, summary: "x" }, 20);
  assert.equal(r.isError, true);
  assert.equal(r.details.approved, false);
  assert.equal(called, false);
});

test("wiring: registers exactly one tool named confirm_plan", () => {
  const tools = [];
  factory({ registerTool: (t) => tools.push(t), on: () => {} });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "confirm_plan");
  assert.equal(typeof tools[0].execute, "function");
});

// ---- handoff safety net ----------------------------------------------------
// Regression: 2026-12-23 paperclip session ended the turn after the Phase 5
// handoff text (stopReason: stop, toolCalls: 0) and never called confirm_plan,
// so no dialog ever appeared. The turn_end handler must force one
// continuation when handoff text is emitted without a confirm_plan call.

const HANDOFF_TEXT =
  "I have translated your request into a rigorous technical implementation plan in `.pi/PLAN.md`. Should I proceed with Step 1?\n\n" +
  "The dialog auto-approves after 5 minutes without a reaction, so you can simply walk away.";

test("isPlanHandoffText: both skill-mandated phrases required", () => {
  assert.equal(mod.isPlanHandoffText(HANDOFF_TEXT), true);
  assert.equal(mod.isPlanHandoffText("Should I proceed with Step 1?"), false);
  assert.equal(
    mod.isPlanHandoffText("The dialog auto-approves after 5 minutes without a reaction."),
    false,
  );
  assert.equal(mod.isPlanHandoffText("All done."), false);
});

test("extractHandoffStep: reads the (CURRENT) step from the handoff question", () => {
  assert.equal(mod.extractHandoffStep(HANDOFF_TEXT), 1);
  assert.equal(mod.extractHandoffStep("Should I proceed with Step 12?"), 12);
  assert.equal(mod.extractHandoffStep("no step here"), undefined);
});

test("shouldNudgeHandoff: only when handoff text, no call yet, not already nudged, tui", () => {
  assert.equal(
    mod.shouldNudgeHandoff({ text: HANDOFF_TEXT, confirmPlanCalled: false, alreadyNudged: false, mode: "tui" }),
    true,
  );
  assert.equal(
    mod.shouldNudgeHandoff({ text: HANDOFF_TEXT, confirmPlanCalled: true, alreadyNudged: false, mode: "tui" }),
    false,
  );
  assert.equal(
    mod.shouldNudgeHandoff({ text: HANDOFF_TEXT, confirmPlanCalled: false, alreadyNudged: true, mode: "tui" }),
    false,
  );
  assert.equal(
    mod.shouldNudgeHandoff({ text: HANDOFF_TEXT, confirmPlanCalled: false, alreadyNudged: false, mode: "print" }),
    false,
  );
  assert.equal(
    mod.shouldNudgeHandoff({ text: "unrelated", confirmPlanCalled: false, alreadyNudged: false, mode: "tui" }),
    false,
  );
});

test("buildHandoffNudge: names the tool, the step, and forbids a text-only turn", () => {
  const nudge = mod.buildHandoffNudge(3);
  assert.match(nudge, /confirm_plan/);
  assert.match(nudge, /Step 3/);
  assert.match(nudge, /do not end.*text.only|text-only/i);
});

/** Factory stub capturing tool + event handlers. */
function factoryStub() {
  const handlers = {};
  const tools = [];
  factory({
    registerTool: (t) => tools.push(t),
    on: (event, handler) => {
      handlers[event] = handler;
    },
  });
  return { handlers, tools };
}

const handoffEvent = (text) => ({
  message: { role: "assistant", content: [{ type: "text", text }] },
  toolResults: [],
});

test("turn_end safety net: handoff text without a call forces one continuation", async () => {
  const { handlers } = factoryStub();
  await handlers.agent_start({}, { mode: "tui" });
  const result = await handlers.turn_end(handoffEvent(HANDOFF_TEXT), { mode: "tui" });
  assert.equal(result.continue, true);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].type, "custom_message");
  assert.match(result.entries[0].content, /confirm_plan/);
  // Second handoff-only turn: no infinite nudge loop.
  assert.equal(await handlers.turn_end(handoffEvent(HANDOFF_TEXT), { mode: "tui" }), undefined);
});

test("turn_end safety net: silent once confirm_plan was called; silent for other text and non-tui", async () => {
  const { handlers } = factoryStub();
  await handlers.agent_start({}, { mode: "tui" });
  handlers.tool_execution_start({ toolName: "confirm_plan" }, { mode: "tui" });
  assert.equal(await handlers.turn_end(handoffEvent(HANDOFF_TEXT), { mode: "tui" }), undefined);

  await handlers.agent_start({}, { mode: "tui" });
  assert.equal(await handlers.turn_end(handoffEvent("All done."), { mode: "tui" }), undefined);
  assert.equal(await handlers.turn_end(handoffEvent(HANDOFF_TEXT), { mode: "print" }), undefined);
});