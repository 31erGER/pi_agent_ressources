/**
 * reattach-session — prompt-in, deterministic move out.
 *
 *   /reattach-session <prompt>   e.g. "attach the adlc session to the folder init-project"
 *   /reattach-session <id|path> <absolute-target-dir>   (legacy resolved form)
 *   /reattach-exit <prompt>      e.g. "attach this session to the folder xyz"
 *
 * The prompt is resolved HERE (header scan + folder-root search, ctx.ui.select
 * on >1 candidate) — no skill, no model needed. The move itself is the
 * deterministic reattach-session.mjs: dry-run preview -> confirm -> --apply.
 * /reattach-exit defers the live session's move to session_shutdown (pi
 * appends to the file while running; moving it mid-run wedges the session).
 *
 * Auto-loaded from ~/.pi/agent/extensions/.
 */
import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const execFileAsync = promisify(execFile);
const SCRIPT = join(homedir(), ".pi/agent/extensions/reattach-session/reattach-session.mjs");
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent");
const SESSIONS_ROOT = join(AGENT_DIR, "sessions");

const STOPWORDS = new Set([
  "attach", "reattach", "move", "the", "a", "an", "this", "current", "live",
  "session", "sessions", "one", "from", "folder", "directory", "dir", "path",
  "to", "into", "at", "in", "please",
]);

export type Destination = { kind: "path" | "name"; value: string };
export interface ParsedPrompt {
  live: boolean;
  sessionQuery: string | null;
  destination: Destination | null;
}

export function parsePrompt(prompt: string): ParsedPrompt {
  const tokens = prompt.trim().split(/\s+/).filter(Boolean);
  const lower = tokens.map((t) => t.toLowerCase().replace(/[.,;:]$/, ""));
  const live = /\b(this|current|live)\s+(session|one)\b/i.test(prompt) || /\bthis session\b/i.test(prompt);

  // Destination: last path-like token, else the token after folder/path/to.
  let destination: Destination | null = null;
  let destIndex = -1;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (/^(~|\/|\.{1,2}\/)/.test(t) || t.includes("/")) {
      destination = { kind: "path", value: t.replace(/[.,;:]$/, "") };
      destIndex = i;
      break;
    }
  }
  if (!destination) {
    for (let i = lower.length - 1; i >= 0; i--) {
      if (["folder", "directory", "dir", "path", "to", "into", "at"].includes(lower[i])) {
        // Skip stopwords after the keyword: "to the init-project" -> init-project.
        for (let j = i + 1; j < tokens.length; j++) {
          if (!STOPWORDS.has(lower[j])) {
            destination = { kind: "name", value: tokens[j].replace(/[.,;:]$/, "") };
            destIndex = j;
            break;
          }
        }
        if (destination) break;
      }
    }
  }

  const queryWords = tokens
    .filter((_, i) => i !== destIndex)
    .map((t) => t.toLowerCase().replace(/[.,;:]$/, ""))
    .filter((w) => !STOPWORDS.has(w) && w.length > 0);
  return { live, sessionQuery: live ? null : (queryWords.join(" ") || null), destination };
}

function readFirstLine(file: string): string | null {
  try {
    const fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(65536);
      const n = readSync(fd, buf, 0, buf.length, 0);
      const text = buf.subarray(0, n).toString("utf8");
      const nl = text.indexOf("\n");
      return nl === -1 ? text : text.slice(0, nl);
    } finally { closeSync(fd); }
  } catch { return null; }
}

export interface SessionCandidate { path: string; id: string; cwd: string; file: string; score: number; }

export function findSessionCandidates(query: string, sessionsRoot: string): SessionCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const found: SessionCandidate[] = [];
  if (!existsSync(sessionsRoot)) return found;
  for (const dir of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
    const dirPath = join(sessionsRoot, dir.name);
    let files: string[];
    try { files = readdirSync(dirPath).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const file of files.sort()) {
      const path = join(dirPath, file);
      const first = readFirstLine(path);
      if (!first) continue;
      let header: any;
      try { header = JSON.parse(first); } catch { continue; }
      if (header?.type !== "session" || typeof header.id !== "string") continue;
      const id = header.id.toLowerCase();
      const stem = file.replace(/\.jsonl$/, "").toLowerCase();
      const cwdBase = String(header.cwd ?? "").split(sep).filter(Boolean).pop()?.toLowerCase() ?? "";
      const score = id === q ? 4 : id.includes(q) ? 3 : stem.includes(q) ? 2 : cwdBase.includes(q) ? 1 : 0;
      if (score > 0) found.push({ path, id: header.id, cwd: String(header.cwd ?? ""), file, score });
    }
  }
  return found.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

function ancestorSkillRoots(cwdPath: string): string[] {
  const roots: string[] = [];
  let dir = resolve(cwdPath);
  for (;;) {
    for (const sub of [join(dir, ".pi", "skills"), join(dir, ".agents", "skills")]) {
      if (existsSync(sub) && statSync(sub).isDirectory()) roots.push(sub);
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return roots;
}

export function findDestinationCandidates(name: string, cwdPath: string, homeDir: string): string[] {
  const needle = name.trim().toLowerCase();
  if (!needle) return [];
  if (needle.includes("/")) {
    const target = resolve(cwdPath, name);
    return existsSync(target) && statSync(target).isDirectory() ? [target] : [];
  }
  const roots = [
    join(homeDir, ".pi", "agent", "skills"),
    join(homeDir, ".agents", "skills"),
    ...ancestorSkillRoots(cwdPath),
    join(homeDir, ".pi", "agent", "projects"),
  ];
  const exact: string[] = [];
  const partial: string[] = [];
  for (const root of roots) {
    let entries: string[];
    try { entries = readdirSync(root); } catch { continue; }
    for (const entry of entries.sort()) {
      const full = join(root, entry);
      if (!existsSync(full) || !statSync(full).isDirectory()) continue;
      if (entry.toLowerCase() === needle) exact.push(full);
      else if (entry.toLowerCase().includes(needle)) partial.push(full);
    }
  }
  // cwd subdirectories last
  try {
    for (const entry of readdirSync(cwdPath).sort()) {
      const full = join(cwdPath, entry);
      if (!existsSync(full) || !statSync(full).isDirectory()) continue;
      if (entry.toLowerCase() === needle) exact.push(full);
      else if (entry.toLowerCase().includes(needle)) partial.push(full);
    }
  } catch { /* cwd unreadable */ }
  return [...new Set([...exact, ...partial])];
}

async function runScript(args: string[], opts: { clearLiveEnv?: boolean } = {}): Promise<{ stdout: string; stderr: string; status: number }> {
  const env = { ...process.env };
  // On the deferred shutdown move, pi has stopped writing; the script's live
  // guard must not see a stale PI_SESSION_FILE pointing at the file.
  if (opts.clearLiveEnv) delete env.PI_SESSION_FILE;
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env });
    return { stdout, stderr, status: 0 };
  } catch (e: any) {
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? String(e.message ?? e), status: e.code ?? 1 };
  }
}

export default function reattachSessionExtension(pi: ExtensionAPI) {
  // Set by /reattach-exit. The move runs in session_shutdown, after pi has
  // finished the current run and written its last entry.
  let pendingMove: { file: string; target: string } | undefined;

  pi.on("session_shutdown", async (event) => {
    if (!pendingMove || event.reason !== "quit") return;
    const { file, target } = pendingMove;
    pendingMove = undefined;
    if (!existsSync(file)) return;
    const result = await runScript([file, target, "--apply"], { clearLiveEnv: true });
    if (result.status !== 0) {
      console.error(`[reattach] Move failed, session still at ${file}:\n${result.stderr || result.stdout}`);
    }
  });

  async function resolveDestination(ctx: any, parsed: ParsedPrompt): Promise<string | null> {
    if (parsed.destination) {
      const { kind, value } = parsed.destination;
      if (kind === "path") {
        const target = resolve(ctx.cwd, value);
        if (existsSync(target) && statSync(target).isDirectory()) return target;
      } else {
        const candidates = findDestinationCandidates(value, ctx.cwd, homedir());
        if (candidates.length === 1) return candidates[0];
        if (candidates.length > 1) {
          const pick = await ctx.ui.select(`Multiple folders match "${value}":`, candidates);
          if (pick) return pick;
          return null;
        }
      }
    }
    // No usable destination in the prompt (e.g. "the corresponding project
    // folder" is a description, not a name) — ask instead of dead-ending.
    const entered = await ctx.ui.input("Destination folder name or path:", "e.g. init-project or /home/julian/projects/dummy");
    if (!entered?.trim()) return null;
    const value = entered.trim().replace(/^"|"$/g, "");
    if (value.includes("/")) {
      const target = resolve(ctx.cwd, value);
      if (existsSync(target) && statSync(target).isDirectory()) return target;
      ctx.ui.notify(`Destination does not exist: ${target}`, "error");
      return null;
    }
    const candidates = findDestinationCandidates(value, ctx.cwd, homedir());
    if (candidates.length === 0) {
      ctx.ui.notify(`No folder found matching "${value}".`, "error");
      return null;
    }
    if (candidates.length === 1) return candidates[0];
    return (await ctx.ui.select(`Multiple folders match "${value}":`, candidates)) ?? null;
  }

  async function deferLiveMove(ctx: any, target: string) {
    const file = ctx.sessionManager.getSessionFile();
    if (!file) {
      ctx.ui.notify("This session was never saved; nothing to reattach. Quitting.", "info");
      ctx.shutdown();
      return;
    }
    pendingMove = { file, target };
    ctx.ui.notify(`Quitting. The session file moves to ${target} as soon as pi has stopped writing to it.`, "info");
    ctx.shutdown(); // deferred until the agent is idle; session_shutdown then moves the file
  }

  async function dryRunConfirmApply(ctx: any, sessionArg: string, target: string) {
    const preview = await runScript([sessionArg, target]);
    if (preview.status !== 0 || !preview.stdout.includes("DRY-RUN")) {
      ctx.ui.notify(`Dry-run failed:\n${preview.stderr || preview.stdout}`, "error");
      return;
    }
    const ok = await ctx.ui.confirm("Reattach session?", `${sessionArg}\n→ ${target}\n\n${preview.stdout}\nRun with --apply?`);
    if (!ok) {
      ctx.ui.notify("Reattach cancelled.", "info");
      return;
    }
    const result = await runScript([sessionArg, target, "--apply"]);
    if (result.status === 0 && result.stdout.includes("REATTACHED")) {
      ctx.ui.notify(`Reattach complete:\n${result.stdout}`, "info");
    } else {
      ctx.ui.notify(`Reattach did not complete:\n${result.stderr || result.stdout}`, "error");
    }
  }

  pi.registerCommand("reattach-session", {
    description: "Reattach a session from a prompt, e.g. \"attach the adlc session to the folder init-project\" (dry-run + confirm)",
    handler: async (args, ctx) => {
      const trimmed = args.trim().replace(/^"|"$/g, "").trim();
      if (!trimmed) {
        ctx.ui.notify("Usage: /reattach-session <prompt>  — e.g. \"attach the adlc session to the folder init-project\"", "warning");
        return;
      }
      const parts = trimmed.split(/\s+/);
      // Legacy resolved form: <id|path> <existing absolute/relative dir>.
      if (parts.length === 2 && (isAbsolute(parts[1]) || (existsSync(resolve(ctx.cwd, parts[1])) && statSync(resolve(ctx.cwd, parts[1])).isDirectory()))) {
        const liveFile = ctx.sessionManager.getSessionFile();
        if (liveFile && resolve(ctx.cwd, parts[0]) === resolve(liveFile)) {
          ctx.ui.notify("Refusing: that is the live session file. Use /reattach-exit instead.", "error");
          return;
        }
        await dryRunConfirmApply(ctx, parts[0], resolve(ctx.cwd, parts[1]));
        return;
      }
      const parsed = parsePrompt(trimmed);
      if (parsed.live) {
        const target = await resolveDestination(ctx, parsed);
        if (target) await deferLiveMove(ctx, target);
        return;
      }
      if (!parsed.sessionQuery) {
        ctx.ui.notify("No session named in the prompt. Say e.g. \"attach the adlc session to the folder init-project\".", "warning");
        return;
      }
      const candidates = findSessionCandidates(parsed.sessionQuery, SESSIONS_ROOT);
      if (candidates.length === 0) {
        ctx.ui.notify(`No session found matching "${parsed.sessionQuery}".`, "error");
        return;
      }
      let session = candidates[0];
      if (candidates.length > 1) {
        const labels = candidates.map((c) => `${c.id} — ${c.cwd} (${c.file})`);
        const pick = await ctx.ui.select(`Multiple sessions match "${parsed.sessionQuery}":`, labels);
        const idx = pick ? labels.indexOf(pick) : -1;
        if (idx === -1) return;
        session = candidates[idx];
      }
      const liveFile = ctx.sessionManager.getSessionFile();
      if (liveFile && resolve(session.path) === resolve(liveFile)) {
        ctx.ui.notify("That is the live session file. Use /reattach-exit instead.", "error");
        return;
      }
      const target = await resolveDestination(ctx, parsed);
      if (target) await dryRunConfirmApply(ctx, session.path, target);
    },
  });

  pi.registerCommand("reattach-exit", {
    description: "Reattach the current session from a prompt, e.g. \"attach this session to the folder xyz\" (quits, moves on shutdown)",
    handler: async (args, ctx) => {
      const trimmed = args.trim().replace(/^"|"$/g, "").trim();
      if (!trimmed) {
        ctx.ui.notify("Usage: /reattach-exit <prompt>  — e.g. \"attach this session to the folder xyz\"", "warning");
        return;
      }
      const parsed = parsePrompt(trimmed);
      if (!parsed.live && parsed.sessionQuery) {
        ctx.ui.notify("That names another session — use /reattach-session for non-live sessions.", "warning");
        return;
      }
      const target = await resolveDestination(ctx, parsed);
      if (target) await deferLiveMove(ctx, target);
    },
  });
}