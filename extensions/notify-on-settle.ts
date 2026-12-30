/**
 * Notification chime — plays the turn-done sound the moment Pi settles
 * (run fully finished, waiting for user input again).
 *
 * Also exports chime(), which confirmation-dialog.ts rings the moment its
 * dialog pops up: you hear a bell every time the session needs you —
 * turn settle AND confirmation prompt. One chime at a time (shared state).
 *
 * On settle it also raises a visual toast (notify-send → freedesktop D-Bus):
 * title = the session name if set via /name (fallback "Pi"); under Paperclip
 * (PAPERCLIP_* env) it says "Paperclip" + the agent's human-readable name
 * (fetched via GET /api/agents/me, short ID as fallback; no company).
 *
 * Playback runs as a detached, unref'd daemon (ffplay): the handler returns
 * immediately, no stdio is piped, and the sound survives Pi exiting.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { trackExtensionRun } from "./stats.ts"; // global usage counter (stats extension)

// ── Global settings ──────────────────────────────────────────────────────────
const VOLUME = 100; // 0–100, maps 1:1 to ffplay -volume; 0 = mute
const TOAST = true; // visual toast on settle (independent of VOLUME)
const TOAST_BODY = "Turn done"; // default body = normal turn finished; dialog extensions pass their own

const WAV_PATH = "/home/julian/.pi/agent/notification/notification.wav";
const PLAYER = "ffplay";

let current: ChildProcess | null = null;

/** Fire-and-forget daemon spawn. Never blocks, never overlaps.
 *  Shared bell: called by agent_settled (below) and by confirmation-dialog.ts. */
export function chime(): void {
  if (VOLUME <= 0 || !existsSync(WAV_PATH)) return;
  trackExtensionRun(import.meta.url); // /stats global usage counter (one run per chime)
  current?.kill("SIGKILL"); // a new chime was due before the last one finished
  const child = spawn(
    PLAYER,
    [
      "-nodisp", "-autoexit", "-hide_banner", "-loglevel", "quiet",
      "-volume", String(VOLUME),
      "-i", WAV_PATH,
    ],
    { detached: true, stdio: "ignore" },
  );
  current = child;
  child.on("exit", () => {
    if (current === child) current = null;
  });
  child.on("error", () => {
    // e.g. ffplay missing: reset state, never let an unhandled 'error' crash pi
    if (current === child) current = null;
  });
  child.unref(); // daemonize: Pi neither waits for it nor is blocked by it
}

/** Fire-and-forget visual toast via notify-send (freedesktop D-Bus).
 *  Short-lived child, unref'd; no notify-send / no session bus → silent no-op.
 *  (Counted by the chime's trackExtensionRun — one settle = one run.) */
export function toast(title: string, body: string = TOAST_BODY): void {
  if (!TOAST) return;
  const child = spawn(
    "notify-send",
    ["-a", "Pi", title, body],
    { detached: true, stdio: "ignore" },
  );
  child.on("error", () => {
    // e.g. notify-send missing or no DBUS_SESSION_BUS_ADDRESS: never crash pi
  });
  child.unref();
}

// ── Paperclip: human-readable agent name (resolved once, cached) ──────────────
// The runner only injects the IDs, so the name is resolved from the Paperclip
// API (GET /api/agents/me, Bearer PAPERCLIP_API_KEY; the "name" field is
// present in every key-scope response variant). Successes are cached for the
// process lifetime; failures retry on the next settle. Never blocks: 1.5 s cap.
let agentNameCache: string | undefined; // undefined = not resolved yet
export function paperclipAgentName(): Promise<string | null> {
  if (agentNameCache !== undefined) return Promise.resolve(agentNameCache);
  const base = process.env.PAPERCLIP_API_URL;
  const key = process.env.PAPERCLIP_API_KEY;
  if (!base || !key) return Promise.resolve(null);
  return fetch(`${base.replace(/\/+$/, "")}/api/agents/me`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(1500),
  })
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json()) as { name?: unknown };
      return (typeof data.name === "string" && data.name.trim()) || null;
    })
    .then((name) => {
      if (name) agentNameCache = name; // cache successes only
      return name;
    })
    .catch(() => null);
}

export default function (pi: ExtensionAPI): void {
  // agent_settled: fires only after ALL automatic continuations (retries,
  // recovery, compaction, queued work) are exhausted — the true idle moment.
  pi.on("agent_settled", (event) => {
    if (event.aborted) return; // no chime or toast for your own Escape
    chime();
    const agentId = process.env.PAPERCLIP_AGENT_ID;
    if (agentId) {
      // Paperclip-managed run: toast the agent's human-readable name (fetched
      // once + cached; short ID as fallback). Company is intentionally dropped.
      void paperclipAgentName().then((name) =>
        toast("Paperclip", name ?? `Agent ${agentId.slice(0, 8)}`),
      );
      return;
    }
    toast(pi.getSessionName() ?? "Pi"); // /name, if set
  });
}
