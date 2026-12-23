/**
 * keep-awake — keep the PC awake ONLY while the pi agent is actively working.
 *
 * Design v2 (two layers, held by a single helper process for the turn):
 *   Layer A (hard, logind):  logind Inhibit(what=sleep, mode=block) fd —
 *                            nothing can sleep the machine mid-turn.
 *   Layer B (KDE-native):    powerdevil legacy-fdo inhibition cookie — the
 *                            same D-Bus call as the tray "block sleep" toggle.
 *                            On release, powerdevil re-arms its one-shot
 *                            idle-suspend timer, so the machine sleeps within
 *                            the user-configured idle timeout (15 min) after
 *                            the turn ends.
 *
 * The helper (`~/.local/bin/pi-awake-inhibit`, source:
 * ~/.pi/agent/projects/keep_pc_awake_while_agent_running/src/pi-awake-inhibit.py)
 * releases both locks itself on SIGTERM, on parent death (prctl PDEATHSIG),
 * and the cookie is auto-released by powerdevil if our bus connection dies —
 * so no lock can be held by a dead/orphaned process.
 *
 * Hooks:
 *   agent_start       → spawn helper (idempotent)
 *   agent_settled     → release (FINAL boundary: retries/compaction/queued
 *                       follow-ups exhausted; also fires for aborted runs)
 *   session_shutdown  → release (quit/reload/new/resume/fork safety net)
 *   agent_end is deliberately NOT used (pi may auto-continue after it).
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const HELPER = "/home/julian/.local/bin/pi-awake-inhibit";

let holder: ChildProcess | null = null;
let warned = false;

function warn(ctx: ExtensionContext | undefined, message: string): void {
  if (warned || !ctx?.hasUI) return;
  warned = true;
  ctx.ui.notify(`keep-awake: ${message}`, "warning");
}

function release(): void {
  if (!holder) return;
  const child = holder;
  holder = null;
  try {
    child.kill("SIGTERM"); // helper: UnInhibit + close fd + exit 0
  } catch {
    /* already gone */
  }
}

function acquire(ctx: ExtensionContext): void {
  if (holder) return; // idempotent: one holder per run
  warned = false;
  let child: ChildProcess;
  try {
    // NOT detached: the helper's direct parent must stay the pi process so
    // its prctl(PR_SET_PDEATHSIG) keeps orphan-safety working.
    child = spawn(HELPER, [], { stdio: "ignore" });
  } catch (err) {
    warn(ctx, `could not spawn helper (${String(err)}); the PC may sleep during this turn`);
    return;
  }
  holder = child;
  child.on("exit", (code, signal) => {
    if (holder === child) holder = null;
    // Expected deaths: clean exit 0 (we killed it) or the SIGTERM we sent.
    // Anything else = the lock dropped mid-run (safe direction, but tell the user).
    if (code !== 0 && !(code === null && signal === "SIGTERM")) {
      warn(ctx, `helper exited unexpectedly (code=${code} signal=${signal}); sleep protection may be off`);
    }
  });
  child.on("error", (err) => {
    if (holder === child) holder = null;
    warn(ctx, `helper failed to start (${err.message}); the PC may sleep during this turn`);
  });
  child.unref(); // pi neither waits for it nor is blocked by it
}

export default function (pi: ExtensionAPI): void {
  pi.on("agent_start", (_event, ctx) => acquire(ctx));
  pi.on("agent_settled", (_event, _ctx) => release());
  pi.on("session_shutdown", () => release());
}
