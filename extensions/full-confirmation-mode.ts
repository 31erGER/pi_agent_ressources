/**
 * full-confirmation-mode.ts — pi extension
 *
 * Install:  mkdir -p ~/.pi/agent/extensions && cp full-confirmation-mode.ts ~/.pi/agent/extensions/
 *           Restart pi; the startup header lists loaded extensions.
 *
 * What it does:
 *   In strict mode, EVERY bash command the agent wants to run first pops a
 *   confirmation dialog showing the full command. The command only runs if
 *   you press Yes. In loose mode (the default) nothing is asked — bash runs
 *   exactly as before, and confirmation-dialog.ts still gates risky commands
 *   (git data-loss, rm -r) on its own.
 *
 *   Toggle with one slash command:
 *     /confirmation-mode            toggle loose <-> strict
 *     /confirmation-mode strict|on  strict (ask for every bash command)
 *     /confirmation-mode loose|off  loose (no prompts from this extension)
 *   The current mode is shown in the footer under the model line as
 *   "· mode: loose" / "· mode: strict" (ctx.ui.setStatus) — the leading
 *   middle dot makes it read as another segment of the token-counter line
 *   ("… (global) · Σ↑… (paperclip) · mode: loose"), since pi renders
 *   extension statuses left-aligned and collapses padding, so a real
 *   right-alignment is not possible via setStatus. The mode is
 *   session-only: every session starts in loose; nothing is persisted.
 *
 *   There is NO timer: if you are away, the agent waits until you answer,
 *   and nothing runs meanwhile. (Unlike plan-confirm.ts, which auto-approves
 *   after 5 minutes — this dialog never auto-approves.)
 *
 * Default is BLOCK:
 *   - you decline or close the dialog        -> blocked
 *   - no dialog possible (print / JSON mode) -> blocked
 *   - the dialog fails with an error         -> blocked
 *
 * The dialog is a custom ui.custom() component (same shape as
 * confirmation-dialog.ts: Yes is pre-selected, ↑↓/k/j navigate, Enter
 * selects, Esc cancels). If ui.custom is unavailable the plain ui.confirm
 * dialog is used as a fallback. The bell/toast on popup reuse chime()/toast()
 * from notify-on-settle.ts — the same dependency confirmation-dialog.ts has;
 * a broken bell/toast never blocks the dialog.
 *
 * Known limitation: in strict mode a risky command (git reset --hard, rm -r)
 * prompts twice — once here (every bash) and once in confirmation-dialog.ts
 * (risky only). The two extensions share no state, so they cannot
 * deduplicate; accept the second prompt as the risk-specific check.
 *
 * Tests: ~/.pi/agent/projects/confirmation-dialogs/full-confirmation-mode/test/  (node --test test/)
 */

import { chime as bell, toast } from "./notify-on-settle.ts";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui"; // ANSI-aware line wrapping for the dialog

export type Mode = "loose" | "strict";

/** Footer status key (rendered by pi's built-in footer under the model line). */
export const STATUS_KEY = "mode";

/** Test seam: replace the bell in unit tests (keeps the suite silent).
 *  Pass null to restore the real chime from notify-on-settle.ts. */
let ringBell: () => void = bell;
export function setChime(fn: (() => void) | null): void {
  ringBell = fn ?? bell;
}

export type ParsedModeArg =
  | { kind: "toggle" }
  | { kind: "set"; mode: Mode }
  | { kind: "invalid" };

/** Parse the `/confirmation-mode` argument: no argument toggles, strict/on and
 *  loose/off set the mode explicitly, anything else is invalid. */
export function parseModeArg(args: string): ParsedModeArg {
  const word = String(args ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
  if (word === "") return { kind: "toggle" };
  if (word === "strict" || word === "on") return { kind: "set", mode: "strict" };
  if (word === "loose" || word === "off") return { kind: "set", mode: "loose" };
  return { kind: "invalid" };
}

/** Next mode for a parsed argument, or null when the argument is invalid
 *  (mode must stay unchanged then). */
export function nextMode(current: Mode, parsed: ParsedModeArg): Mode | null {
  if (parsed.kind === "toggle") return current === "strict" ? "loose" : "strict";
  if (parsed.kind === "set") return parsed.mode;
  return null;
}

/** Footer text, exactly as the user sees it under the model line. The
 *  leading "·" separates it from the other footer statuses (e.g. the
 *  token counter), matching that extension's own segment separator. */
export function formatStatus(mode: Mode): string {
  return `· mode: ${mode}`;
}

/** Minimal theme surface the dialog rendering needs (pi's Theme satisfies it). */
export interface DialogTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

/** Render `command` as wrapped, theme-coloured lines (one entry per visual line). */
export function renderCommandLines(command: string, theme: DialogTheme, width: number): string[] {
  const lines: string[] = [];
  for (const raw of command.split("\n")) {
    lines.push(...wrapTextWithAnsi(theme.fg("text", raw), width));
  }
  return lines;
}

/** Ask once, showing the full command. Falls back to the plain ui.confirm
 *  dialog when ui.custom is unavailable. Returns true only on Yes.
 *  No timer, no auto-approval: the promise stays pending until the user
 *  answers (or the dialog is cancelled / errors). */
export async function askConfirmation(ctx: any, command: string): Promise<boolean> {
  if (typeof ctx?.ui?.custom === "function") {
    return ctx.ui.custom<boolean>(
      (tui: any, theme: DialogTheme, keybindings: any, done: (v: boolean) => void) => {
        let selectedIndex = 0; // 0 = Yes, 1 = No (same default as ui.confirm)
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;
        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };
        return {
          render(width: number): string[] {
            if (cachedLines && cachedWidth === width) return cachedLines;
            cachedWidth = width;
            const inner = Math.max(10, width - 2);
            const option = (index: number, label: string) =>
              selectedIndex === index
                ? theme.fg("accent", "→ ") + theme.fg("accent", label)
                : "  " + theme.fg("text", label);
            cachedLines = [
              theme.fg("text", "full-confirmation-mode"),
              "",
              theme.fg("text", "The agent wants to run:"),
              ...renderCommandLines(command, theme, inner).map((line) => "  " + line),
              "",
              theme.fg("text", "Allow this once?"),
              "",
              option(0, "Yes"),
              option(1, "No"),
              "",
              theme.fg("text", "↑↓ navigate  enter select  esc cancel"),
            ];
            return cachedLines;
          },
          handleInput(data: string): void {
            if (keybindings.matches(data, "tui.select.up") || data === "k") {
              selectedIndex = Math.max(0, selectedIndex - 1);
            } else if (keybindings.matches(data, "tui.select.down") || data === "j") {
              selectedIndex = Math.min(1, selectedIndex + 1);
            } else if (keybindings.matches(data, "tui.select.confirm") || data === "\n") {
              done(selectedIndex === 0);
              return;
            } else if (keybindings.matches(data, "tui.select.cancel")) {
              done(false);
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
      { blocked: { kind: "permission", message: "full-confirmation-mode" } },
    );
  }
  return ctx.ui.confirm(
    "full-confirmation-mode",
    `The agent wants to run:\n\n${command}\n\nAllow this once?`,
  );
}

export default function fullConfirmationMode(pi: any) {
  let mode: Mode = "loose";
  let activeCtx: any;

  const applyStatus = (ctx: any): void => {
    if (ctx?.mode !== "tui" || typeof ctx?.ui?.setStatus !== "function") return;
    try {
      ctx.ui.setStatus(
        STATUS_KEY,
        ctx.ui.theme.fg(mode === "strict" ? "warning" : "dim", formatStatus(mode)),
      );
    } catch {
      // a broken status render must never break the session
    }
  };

  pi.on("session_start", (_event: any, ctx: any) => {
    mode = "loose"; // session-only: every session starts loose
    activeCtx = ctx;
    applyStatus(ctx);
  });

  pi.on("session_shutdown", (_event: any, ctx: any) => {
    if (ctx?.mode === "tui" && typeof ctx?.ui?.setStatus === "function") {
      try {
        ctx.ui.setStatus(STATUS_KEY, undefined);
      } catch {
        // clearing the footer on shutdown is best-effort only
      }
    }
    activeCtx = undefined;
  });

  pi.registerCommand("confirmation-mode", {
    description:
      "Toggle bash confirmation mode (loose/strict): /confirmation-mode [strict|loose|on|off] (no argument toggles)",
    handler: async (args: string, ctx: any) => {
      const next = nextMode(mode, parseModeArg(args));
      if (next === null) {
        ctx.ui.notify(
          `Unknown argument: ${String(args ?? "").trim() || "(empty)"}. ` +
            "Usage: /confirmation-mode [strict|loose|on|off] (no argument toggles). Mode unchanged.",
          "error",
        );
        return;
      }
      mode = next;
      activeCtx = ctx;
      applyStatus(ctx);
      ctx.ui.notify(`Confirmation mode: ${mode}`, mode === "strict" ? "warning" : "info");
    },
  });

  pi.on("tool_call", async (event: any, ctx: any) => {
    if (event?.toolName !== "bash") return;
    if (mode !== "strict") return; // loose: this extension never asks
    const command = String(event?.input?.command ?? "");

    const blocked = {
      block: true,
      reason:
        "Blocked by full-confirmation-mode (strict): the user did not confirm this command. " +
        "Do not retry this in another form (no aliases, scripts, sh -c or full paths). " +
        "Continue without it, or ask the user to run it themselves.",
    };

    if (
      ctx?.hasUI === false ||
      (typeof ctx?.ui?.custom !== "function" && typeof ctx?.ui?.confirm !== "function")
    ) {
      return blocked;
    }

    try {
      ringBell(); // bell at the moment the dialog pops up (notify-on-settle.ts)
      toast(pi.getSessionName() ?? "Pi", "Command confirmation needed"); // toast at the moment the dialog pops up
    } catch {
      // a broken bell/toast must never keep the dialog (or the gate) from working
    }

    try {
      const ok = await askConfirmation(ctx, command);
      return ok === true ? undefined : blocked;
    } catch {
      return blocked;
    }
  });
}