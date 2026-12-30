#!/usr/bin/env node
// reattach-session — deterministic single-session reattach.
//
// Usage:
//   node reattach-session.mjs <session-id|path> <absolute-target-dir>          # dry-run (default)
//   node reattach-session.mjs <session-id|path> <absolute-target-dir> --apply  # do it
//
// Moves exactly one Pi session file into the target folder's encoded session
// dir and rewrites ONLY its header `cwd` (plus a `parentSession` prefix that
// points into the old encoded dir). Transcript bodies are streamed verbatim.
// Apply: verbatim timestamped backup -> header-only rewrite -> destination
// header re-validated -> source deleted -> mtimes preserved. Move, never copy
// (copies double-count in the token-counter ledger). The live session
// ($PI_SESSION_FILE) is refused: move it only via the deferred /reattach-exit
// path, after pi stops writing.

import { existsSync, mkdirSync, readdirSync, statSync, copyFileSync, unlinkSync, utimesSync, openSync, readSync, closeSync, createReadStream, createWriteStream } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve, sep, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";

export const encodeSessionDir = (cwd) => `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi/agent");
export const sessionsRoot = join(agentDir, "sessions");
const isUnder = (child, parent) => child.startsWith(parent + sep);

export function readFirstLine(file) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString("utf8");
    const nl = text.indexOf("\n");
    return nl === -1 ? text : text.slice(0, nl);
  } finally { closeSync(fd); }
}

function readHeader(file) {
  return JSON.parse(readFirstLine(file));
}

// Resolve a session id to exactly one file, scanning first-line headers only.
export function findById(id) {
  const found = [];
  if (!existsSync(sessionsRoot)) return found;
  for (const dir of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
    const dirPath = join(sessionsRoot, dir.name);
    let files;
    try { files = readdirSync(dirPath).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const file of files.sort()) {
      const path = join(dirPath, file);
      let header;
      try { header = readHeader(path); } catch { continue; }
      if (header?.type === "session" && header.id === id) found.push({ file, path, header, dirPath });
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

function resolveSession(arg) {
  const asPath = resolve(arg);
  if (existsSync(asPath) && statSync(asPath).isFile()) {
    if (!asPath.endsWith(".jsonl")) throw new Error(`not a session file: ${asPath}`);
    if (!isUnder(asPath, sessionsRoot)) throw new Error(`session file is outside ${sessionsRoot}: ${asPath}`);
    let header;
    try { header = readHeader(asPath); } catch { throw new Error(`cannot parse session header: ${asPath}`); }
    if (header?.type !== "session" || typeof header.id !== "string") throw new Error(`not a session header: ${asPath}`);
    return { file: asPath.split(sep).pop(), path: asPath, header, dirPath: dirname(asPath) };
  }
  const matches = findById(arg);
  if (matches.length === 0) throw new Error(`no session found with id: ${arg}`);
  if (matches.length > 1) throw new Error(`multiple sessions found with id ${arg}: ${matches.map((m) => m.path).join(", ")}`);
  return matches[0];
}

// All guards that must pass before any preview or move. Throws on failure.
export function guardTarget(session, target) {
  if (!isAbsolute(target)) throw new Error(`target must be an absolute path: ${target}`);
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error(`destination folder does not exist: ${target}`);
  const live = process.env.PI_SESSION_FILE;
  if (live && resolve(live) === resolve(session.path)) throw new Error("refusing to move the live session file while pi may still write to it (use /reattach-exit)");
  if (session.header.cwd === target) throw new Error(`session is already attached to ${target}`);
  const destPath = join(sessionsRoot, encodeSessionDir(target), session.file);
  if (existsSync(destPath)) throw new Error(`destination already exists: ${destPath}`);
  return destPath;
}

// Stream-copy with a header-only rewrite; re-validate the destination header
// before deleting the source; preserve mtimes. Returns the destination path.
export async function remapSession(session, target) {
  const destPath = join(sessionsRoot, encodeSessionDir(target), session.file);
  const newHeader = { ...session.header, cwd: target };
  if (typeof session.header.parentSession === "string" && session.header.parentSession.startsWith(session.dirPath + sep)) {
    newHeader.parentSession = join(sessionsRoot, encodeSessionDir(target)) + session.header.parentSession.slice(session.dirPath.length);
  }
  const fd = openSync(session.path, "r");
  let nl;
  try {
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    nl = buf.subarray(0, n).indexOf(10);
    if (nl === -1) throw new Error("session file has no body newline");
  } finally { closeSync(fd); }
  mkdirSync(dirname(destPath), { recursive: true });
  await pipeline(
    (async function* () {
      yield Buffer.from(JSON.stringify(newHeader) + "\n");
      yield* createReadStream(session.path, { start: nl + 1 });
    })(),
    createWriteStream(destPath),
  );
  const check = readHeader(destPath);
  if (check.type !== "session" || check.cwd !== target || check.id !== session.header.id) {
    throw new Error(`destination header validation failed for ${session.file} — source kept`);
  }
  const st = statSync(session.path);
  utimesSync(destPath, st.atime, st.mtime);
  unlinkSync(session.path);
  return destPath;
}

function fail(msg) { console.error(`ERROR: ${msg}`); process.exit(1); }

export async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node reattach-session.mjs <session-id|path> <absolute-target-dir> [--apply]  (dry-run by default)");
    return;
  }
  const apply = args.includes("--apply");
  const positional = args.filter((a) => !a.startsWith("--"));
  if (positional.length !== 2) fail("expected exactly <session-id|path> <absolute-target-dir>");
  const [sessionArg, target] = positional;

  let session;
  try { session = resolveSession(sessionArg); } catch (e) { fail(e.message); }
  let destPath;
  try { destPath = guardTarget(session, target); } catch (e) { fail(e.message); }

  console.log(`source:      ${session.path}`);
  console.log(`destination: ${destPath}`);
  console.log(`mode:        ${apply ? "APPLY" : "DRY-RUN (no changes)"}`);
  console.log(`header cwd:  ${session.header.cwd} -> ${target}`);
  if (!apply) {
    console.log(`\nWOULD REATTACH ${session.file} -> cwd ${target}`);
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = join(sessionsRoot, `.reattach-session-${stamp}`);
  mkdirSync(backupDir, { recursive: true });
  copyFileSync(session.path, join(backupDir, session.file));
  console.log(`backup: ${backupDir} (${session.file})`);

  await remapSession(session, target);
  console.log(`REATTACHED ${session.file} -> cwd ${target}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`ERROR: ${e.message}`); process.exit(1); });
}