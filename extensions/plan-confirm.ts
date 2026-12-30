/**
 * plan-confirm.ts — pi extension
 *
 * Install:  mkdir -p ~/.pi/agent/extensions && cp plan-confirm.ts ~/.pi/agent/extensions/
 *           Restart pi; the startup header lists loaded extensions.
 *
 * What it does:
 *   Registers one agent-callable tool, `confirm_plan`, that pops a
 *   confirmation dialog asking whether to execute the plan in .pi/PLAN.md.
 *   The plan skill (Phase 5) calls it exactly once after writing a plan.
 *
 *   The dialog is a custom ui.custom() component with a live countdown and
 *   progress bar at the top: the wait is visible and ticks down every
 *   second. It waits up to 5 minutes (PLAN_TIMEOUT_MS). Three outcomes:
 *     - user presses Yes            -> approved
 *     - user presses No / Esc       -> rejected (plan stays unexecuted)
 *     - no reaction within 5 min    -> auto-approved ("auto-approved-timeout")
 *   Timeout auto-APPROVES, which is the opposite of ui.confirm's default
 *   (timeout returns false, indistinguishable from No). The custom dialog
 *   therefore resolves an explicit "timeout" choice when its interval
 *   expires. If ui.custom is unavailable, it falls back to ui.confirm with
 *   an AbortSignal (only an aborted signal means "no reaction").
 *
 *   This is NOT confirmation-dialog.ts: that one gates risky bash commands
 *   (git data-loss, rm -r) and has no timeout. This one gates plan execution.
 *
 *   In print/JSON mode there is no dialog possible: the tool returns
 *   isError and the agent must fall back to waiting for an explicit chat
 *   go-ahead. It never auto-approves without a UI.
 *
 * Tests: ~/.pi/agent/projects/confirmation-dialogs/plan-confirm/test/  (node --test test/)
 */

import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { toast } from "./notify-on-settle.ts"; // shared toast (same title/body pattern as its settle toast)

/** How long the confirmation dialog waits before auto-approving: 5 minutes. */
export const PLAN_TIMEOUT_MS = 300_000;

export type PlanOutcome = "approved" | "auto-approved-timeout" | "rejected";
export type DialogChoice = "yes" | "no" | "timeout";

/** Map the dialog's explicit choice to the plan decision. */
export function decideFromChoice(choice: DialogChoice): { approved: boolean; outcome: PlanOutcome } {
  if (choice === "yes") return { approved: true, outcome: "approved" };
  if (choice === "timeout") return { approved: true, outcome: "auto-approved-timeout" };
  return { approved: false, outcome: "rejected" };
}

// ---- Phase 5 handoff safety net -------------------------------------------
// The tool alone cannot force a call: an agent can emit the handoff text and
// end the turn (stopReason: stop, no tool call), so the dialog never opens.
// The turn_end handler below detects that exact failure (skill-mandated
// handoff phrasing, no confirm_plan call this run) and forces one
// continuation with an instruction to call the tool. It nudges at most once
// per run, so a model that ignores it settles instead of looping.

/** Both phrases the plan skill mandates in the Phase 5 handoff text. */
export function isPlanHandoffText(text: string): boolean {
  return /Should I proceed with Step \d+/.test(text) && /auto-approv\w* after 5 minutes/i.test(text);
}

/** The (CURRENT) step named in the handoff question, if present. */
export function extractHandoffStep(text: string): number | undefined {
  const m = /Should I proceed with Step (\d+)/.exec(text);
  return m ? Number(m[1]) : undefined;
}

export function shouldNudgeHandoff(input: {
  text: string;
  confirmPlanCalled: boolean;
  alreadyNudged: boolean;
  mode: string | undefined;
}): boolean {
  return (
    input.mode === "tui" &&
    !input.confirmPlanCalled &&
    !input.alreadyNudged &&
    isPlanHandoffText(input.text)
  );
}

export function buildHandoffNudge(step: number | undefined): string {
  return (
    "You emitted the plan-skill Phase 5 handoff text but ended the turn without calling confirm_plan, " +
    "so no confirmation dialog opened. Call confirm_plan exactly once now" +
    (step != null ? ` for Step ${step}` : "") +
    ", with a one-line summary of the plan. Do not end the turn with text only, and do not re-ask the question in chat text."
  );
}

/** Text of an assistant message (string or content blocks), else "". */
function assistantText(message: any): string {
  if (!message || message.role !== "assistant") return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((part: any) => part?.type === "text")
      .map((part: any) => String(part.text ?? ""))
      .join("\n");
  }
  return "";
}

/** Human wait time for the dialog: whole minutes when divisible, else seconds. */
export function formatTimeout(timeoutMs: number): string {
  return timeoutMs % 60_000 === 0 ? `${timeoutMs / 60_000} min` : `${Math.round(timeoutMs / 1000)} s`;
}

/** Countdown as m:ss, rounding up so 0:10 shows until the last second passes. */
export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

/** Progress bar of `width` cells: filled = elapsed fraction of the timeout. */
export function renderProgressBar(elapsedFraction: number, width = 24): string {
  const filled = Math.round(Math.min(1, Math.max(0, elapsedFraction)) * width);
  return "▓".repeat(filled) + "░".repeat(width - filled);
}

export function buildDialogMessage(
  params: { step?: number; summary?: string },
  timeoutMs: number = PLAN_TIMEOUT_MS,
): string {
  const step = params?.step != null ? `Step ${params.step} ` : "";
  const summary = String(params?.summary ?? "").trim();
  return [
    `Execute the plan in .pi/PLAN.md starting with ${step}?`,
    summary ? `Plan: ${summary}` : "",
    `If you do not react within ${formatTimeout(timeoutMs)}, the plan is executed automatically.`,
    "Press No (or Esc) to keep the plan unexecuted.",
  ]
    .filter(Boolean)
    .join("\n");
}

function errorResult(text: string, details: Record<string, unknown> = {}) {
  return { content: [{ type: "text" as const, text }], details, isError: true };
}

/** Minimal theme surface the dialog rendering needs (pi's Theme satisfies it). */
interface DialogTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

/** Custom dialog with a live countdown + progress bar at the top. Resolves
 *  the explicit choice: "yes", "no", or "timeout" when the interval expires. */
async function askCustomDialog(
  ctx: any,
  params: { step?: number; summary?: string },
  timeoutMs: number,
): Promise<DialogChoice> {
  const deadline = Date.now() + timeoutMs;
  const step = params?.step != null ? `Step ${params.step} ` : "";
  const summary = String(params?.summary ?? "").trim();

  return ctx.ui.custom<DialogChoice>(
    (tui: any, theme: DialogTheme, keybindings: any, done: (v: DialogChoice) => void) => {
      let selectedIndex = 0; // 0 = Yes, 1 = No
      let finished = false;
      let paused = false; // first navigation key freezes the countdown: user is reading
      let remainingMs = timeoutMs;
      let cachedLines: string[] | undefined;
      const invalidate = () => {
        cachedLines = undefined;
      };
      const finish = (choice: DialogChoice) => {
        if (finished) return;
        finished = true;
        clearInterval(timer);
        done(choice);
      };
      const timer = setInterval(() => {
        if (paused) return; // frozen: no ticking, no auto-approve while reading
        remainingMs = Math.max(0, deadline - Date.now());
        if (remainingMs <= 0) {
          finish("timeout");
          return;
        }
        invalidate();
        tui.requestRender();
      }, 250);

      return {
        render(width: number): string[] {
          if (cachedLines) return cachedLines;
          const option = (index: number, label: string) =>
            selectedIndex === index
              ? theme.fg("accent", "→ ") + theme.fg("accent", label)
              : "  " + theme.fg("text", label);
          cachedLines = [
            theme.fg("text", "Execute plan?"),
            // Countdown first and loud: bold + accent, with progress bar.
            // Paused (user is reading): frozen, clearly marked.
            paused
              ? theme.bold(theme.fg("accent", `⏸ Timer paused — ${formatCountdown(remainingMs)} remaining`))
              : theme.bold(theme.fg("accent", `⏳ Auto-approves in ${formatCountdown(remainingMs)}`)),
            theme.fg("accent", renderProgressBar(1 - remainingMs / timeoutMs)),
            "",
            theme.fg("text", `Execute the plan in .pi/PLAN.md starting with ${step}?`),
            ...(summary ? [theme.fg("text", `Plan: ${summary}`)] : []),
            "",
            option(0, "Yes — execute now"),
            option(1, "No — keep plan unexecuted"),
            "",
            theme.fg("text", "↑↓ navigate (pauses timer)  enter select  esc cancel  ·  no reaction = auto-approve"),
          ];
          void width;
          return cachedLines;
        },
        handleInput(data: string): void {
          if (finished) return;
          if (keybindings.matches(data, "tui.select.up") || data === "k") {
            if (!paused) {
              remainingMs = Math.max(0, deadline - Date.now());
              paused = true; // user is here and reading: stop the clock
            }
            selectedIndex = Math.max(0, selectedIndex - 1);
          } else if (keybindings.matches(data, "tui.select.down") || data === "j") {
            if (!paused) {
              remainingMs = Math.max(0, deadline - Date.now());
              paused = true; // user is here and reading: stop the clock
            }
            selectedIndex = Math.min(1, selectedIndex + 1);
          } else if (keybindings.matches(data, "tui.select.confirm") || data === "\n") {
            finish(selectedIndex === 0 ? "yes" : "no");
            return;
          } else if (keybindings.matches(data, "tui.select.cancel") || data === "\x1b") {
            finish("no");
            return;
          } else {
            return;
          }
          invalidate();
          tui.requestRender();
        },
        invalidate,
      };
    },
    { blocked: { kind: "permission", message: "confirm-plan" } },
  );
}

/** Fallback when ui.custom is unavailable: ui.confirm + AbortSignal, so a
 *  timeout (aborted) stays distinguishable from an explicit No. */
async function askConfirmFallback(
  ctx: any,
  params: { step?: number; summary?: string },
  timeoutMs: number,
): Promise<DialogChoice> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const confirmed = await ctx.ui.confirm("Execute plan?", buildDialogMessage(params, timeoutMs), {
      signal: controller.signal,
      blockedKind: "permission",
    });
    if (confirmed === true) return "yes";
    return controller.signal.aborted ? "timeout" : "no";
  } finally {
    clearTimeout(timer);
  }
}

/** Toast arguments, mirroring notify-on-settle's settle toast: fixed label
 *  as title, "Session: <name>" as body (fallback "Pi" when unnamed). */
export function buildPlanToast(sessionName: string | null | undefined): { title: string; body: string } {
  return { title: "Plan needs confirmation", body: `Session: ${sessionName ?? "Pi"}` };
}

/** Session name for the toast body: set by the extension factory; a tool's
 *  ctx carries no session name, so the factory injects the getter. */
let sessionName: () => string | null | undefined = () => "Pi";
export function setSessionName(fn: () => string | null | undefined): void {
  sessionName = fn;
}

/** Pop the dialog once and return the tool result. `timeoutMs` is injectable
 *  for tests only; the registered tool always uses PLAN_TIMEOUT_MS. */
export async function runPlanConfirmation(
  ctx: any,
  params: { step?: number; summary?: string },
  timeoutMs: number = PLAN_TIMEOUT_MS,
) {
  if (
    ctx?.mode !== "tui" ||
    (typeof ctx?.ui?.custom !== "function" && typeof ctx?.ui?.confirm !== "function")
  ) {
    return errorResult(
      "confirm_plan: no UI available (non-interactive mode). Do NOT auto-execute: " +
        "ask the user for an explicit go-ahead in chat and wait.",
      { approved: false, outcome: "no-ui", step: params?.step ?? null },
    );
  }

  try {
    const planToast = buildPlanToast(sessionName()); // toast the moment the dialog pops up
    toast(planToast.title, planToast.body);
    if (typeof ctx?.ui?.notify === "function") {
      ctx.ui.notify(`Plan confirmation dialog open — auto-approves in ${formatTimeout(timeoutMs)}`, "warning");
    }
    const choice =
      typeof ctx?.ui?.custom === "function"
        ? await askCustomDialog(ctx, params, timeoutMs)
        : await askConfirmFallback(ctx, params, timeoutMs);
    const { approved, outcome } = decideFromChoice(choice);
    const text =
      outcome === "approved"
        ? "Plan approved by the user. Proceed with execution (Phase 6)."
        : outcome === "auto-approved-timeout"
          ? `No reaction within ${formatTimeout(timeoutMs)}: plan auto-approved. Proceed with execution (Phase 6).`
          : "Plan rejected by the user. Do NOT execute; the plan stays active and unexecuted.";
    return {
      content: [{ type: "text" as const, text }],
      details: { approved, outcome, step: params?.step ?? null, timeoutMs },
    };
  } catch (err: any) {
    return errorResult(`confirm_plan: dialog failed (${err?.message ?? String(err)}). Do not execute.`, {
      approved: false,
      outcome: "dialog-error",
      step: params?.step ?? null,
    });
  }
}

const confirmPlanTool = defineTool({
  name: "confirm_plan",
  label: "Confirm Plan",
  description:
    "Show a confirmation dialog asking whether to execute the plan in .pi/PLAN.md. " +
    "The dialog shows a live countdown and auto-approves after 5 minutes: " +
    "Yes approves, No/Esc rejects, and no reaction auto-approves. " +
    "Call exactly once, only from the plan skill Phase 5 handoff. " +
    "In non-interactive mode returns an error — then wait for an explicit chat go-ahead.",
  promptSnippet: "Confirm plan execution with a 5-minute auto-approve dialog (plan skill Phase 5 only)",
  promptGuidelines: [
    "Call confirm_plan exactly once per plan handoff (plan skill Phase 5), in the SAME assistant message as the handoff summary (text first, then the tool call). Ending the turn after the handoff text without calling it is a failure: no dialog opens.",
    "approved / auto-approved-timeout: start execution immediately (Phase 6) in the same turn.",
    "rejected: halt; do not execute and do not call confirm_plan again.",
    "isError (no UI): fall back to the chat question and wait for an explicit go-ahead; never auto-execute.",
  ],
  parameters: {
    type: "object",
    properties: {
      step: { type: "integer", minimum: 1, description: "Number of the (CURRENT) step to start with" },
      summary: { type: "string", description: "One-line summary of the plan, shown in the dialog" },
    },
    required: ["step", "summary"],
  },
  executionMode: "sequential",

  execute: async (_toolCallId: string, params: any, _signal?: AbortSignal, _onUpdate?: any, ctx?: any) =>
    runPlanConfirmation(ctx, { step: params?.step, summary: params?.summary }),
});

export default function planConfirmExtension(pi: ExtensionAPI) {
  pi.registerTool(confirmPlanTool);
  setSessionName(() => pi.getSessionName()); // toast body = "Session: /name" if set

  // Safety net for the failure mode above: handoff text, no tool call.
  let confirmPlanCalled = false;
  let handoffNudged = false;
  pi.on("agent_start", () => {
    confirmPlanCalled = false;
    handoffNudged = false;
  });
  pi.on("tool_execution_start", (event) => {
    if (event.toolName === "confirm_plan") {
      confirmPlanCalled = true;
      handoffNudged = false;
    }
  });
  pi.on("turn_end", (event, ctx) => {
    const text = assistantText(event.message);
    if (
      !shouldNudgeHandoff({
        text,
        confirmPlanCalled,
        alreadyNudged: handoffNudged,
        mode: ctx?.mode,
      })
    ) {
      return;
    }
    handoffNudged = true;
    return {
      continue: true,
      entries: [
        {
          type: "custom_message" as const,
          customType: "plan-confirm-handoff-nudge",
          content: buildHandoffNudge(extractHandoffStep(text)),
          display: false,
        },
      ],
    };
  });
}