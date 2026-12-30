#!/usr/bin/env node
// rename-folder — deterministic folder rename + Pi session remap.
//
// Usage:
//   node rename-folder.mjs <source> <destination>          # dry-run (default)
//   node rename-folder.mjs <source> <destination> --apply  # do it
//
// Paths may be relative to the cwd or absolute. Apply: verbatim timestamped
// backup of affected session files -> move (git mv inside a worktree, else
// fs rename) -> remap sessions whose header `cwd` is exactly the source or
// under `source/` (header `cwd` + `parentSession` prefix only; transcript
// bodies untouched; source deleted only after the destination header
// re-validates; mtimes preserved). Invoke from OUTSIDE the source subtree:
// renaming a live session's own cwd wedges its shell.

import { existsSync, mkdirSync, readdirSync, statSync, copyFileSync, unlinkSync, utimesSync, openSync, readSync, closeSync, createReadStream, createWriteStream, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { pipeline } from "node:stream/promises";

export const encodeSessionDir = (cwd) => `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
const isUnder = (child, parent) => child.startsWith(parent + sep);
const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi/agent");
const sessionsRoot = join(agentDir, "sessions");

function readFirstLine(file) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString("utf8");
    const nl = text.indexOf("\n");
    return nl === -1 ? text : text.slice(0, nl);
  } finally { closeSync(fd); }
}

function findAffectedSessions(src) {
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
      try { header = JSON.parse(readFirstLine(path)); } catch { continue; }
      if (header?.type === "session" && typeof header.cwd === "string" &&
          (header.cwd === src || isUnder(header.cwd, src))) {
        found.push({ file, path, header, dirPath });
      }
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

function moveFolder(src, dst) {
  const git = spawnSync("git", ["-C", src, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (git.status === 0 && git.stdout.trim()) {
    const root = git.stdout.trim();
    const r = spawnSync("git", ["-C", root, "mv", "--", relative(root, src), relative(root, dst)], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git mv failed: ${r.stderr.trim() || r.stdout.trim()}`);
    return "git mv";
  }
  renameSync(src, dst);
  return "mv";
}

async function remapSession({ file, path: srcPath, header, dirPath }, src, dst) {
  const newCwd = dst + header.cwd.slice(src.length);
  const newDir = join(sessionsRoot, encodeSessionDir(newCwd));
  const dstPath = join(newDir, file);
  if (existsSync(dstPath)) return { status: "skip", reason: "destination already exists" };
  mkdirSync(newDir, { recursive: true });
  const newHeader = { ...header, cwd: newCwd };
  if (typeof header.parentSession === "string" && header.parentSession.startsWith(dirPath + sep)) {
    newHeader.parentSession = newDir + header.parentSession.slice(dirPath.length);
  }
  // Stream: write rewritten header, then copy the body verbatim from the
  // first newline onward. No transcript bytes are rewritten.
  const fd = openSync(srcPath, "r");
  let nl;
  try {
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    nl = buf.subarray(0, n).indexOf(10);
    if (nl === -1) throw new Error("session file has no body newline");
  } finally { closeSync(fd); }
  await pipeline(
    (async function* () {
      yield Buffer.from(JSON.stringify(newHeader) + "\n");
      yield* createReadStream(srcPath, { start: nl + 1 });
    })(),
    createWriteStream(dstPath),
  );
  // Re-validate destination header before deleting the source.
  const check = JSON.parse(readFirstLine(dstPath));
  if (check.type !== "session" || check.cwd !== newCwd) {
    throw new Error(`destination header validation failed for ${file} — source kept`);
  }
  const st = statSync(srcPath);
  utimesSync(dstPath, st.atime, st.mtime);
  unlinkSync(srcPath);
  return { status: "migrated", newCwd };
}

async function rewriteHeader(file, mutate) {
  const header = JSON.parse(readFirstLine(file));
  const next = mutate({ ...header });
  if (!next) return false;
  const fd = openSync(file, "r");
  let nl;
  try {
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    nl = buf.subarray(0, n).indexOf(10);
    if (nl === -1) throw new Error("session file has no body newline");
  } finally { closeSync(fd); }
  const tmp = `${file}.tmp-${process.pid}`;
  await pipeline(
    (async function* () {
      yield Buffer.from(JSON.stringify(next) + "\n");
      yield* createReadStream(file, { start: nl + 1 });
    })(),
    createWriteStream(tmp),
  );
  const st = statSync(file);
  renameSync(tmp, file);
  utimesSync(file, st.atime, st.mtime);
  return true;
}

// Second pass: re-point parentSession at the (possibly already moved) parent
// file, located by basename under sessionsRoot. Order-independent.
async function fixParentSessions(affected, src, dst) {
  for (const a of affected) {
    const newCwd = dst + a.header.cwd.slice(src.length);
    const dest = join(sessionsRoot, encodeSessionDir(newCwd), a.file);
    if (!existsSync(dest)) continue;
    const header = JSON.parse(readFirstLine(dest));
    if (typeof header.parentSession !== "string") continue;
    const base = header.parentSession.split(sep).pop();
    if (!base) continue;
    for (const dir of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
      const candidate = join(sessionsRoot, dir.name, base);
      if (candidate !== header.parentSession && existsSync(candidate)) {
        await rewriteHeader(dest, (h) => { h.parentSession = candidate; return h; });
        break;
      }
    }
  }
}

function fail(msg) { console.error(`ERROR: ${msg}`); process.exit(1); }

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node rename-folder.mjs <source> <destination> [--apply]  (dry-run by default)");
    return;
  }
  const apply = args.includes("--apply");
  const sessionsOnly = args.includes("--sessions-only"); // folder already moved: remap sessions only
  const positional = args.filter((a) => !a.startsWith("--"));
  if (positional.length !== 2) fail("expected exactly <source> <destination>");
  const [src, dst] = positional.map((p) => resolve(p));
  if (src === dst) fail("source and destination are the same path");
  if (isUnder(dst, src)) fail("destination is inside source");
  if (isUnder(src, dst)) fail("source is inside destination");
  if (sessionsOnly) {
    if (!existsSync(dst)) fail(`sessions-only: destination does not exist: ${dst}`);
  } else {
    if (!existsSync(src)) {
      // Idempotent re-run: only when the destination already holds sessions
      // (its encoded session dir exists) and none remain under the old path.
      if (existsSync(dst) && existsSync(join(sessionsRoot, encodeSessionDir(dst))) &&
          findAffectedSessions(src).length === 0) {
        console.log("Already renamed: source is gone, destination exists, no sessions to remap.");
        return;
      }
      fail(`source does not exist: ${src}`);
    }
    if (existsSync(dst)) fail(`destination already exists: ${dst}`);
    if (!existsSync(dirname(dst))) fail(`destination parent does not exist: ${dirname(dst)}`);
  }

  const affected = findAffectedSessions(src);
  console.log(`source:      ${src}`);
  console.log(`destination: ${dst}`);
  console.log(`mode:        ${apply ? "APPLY" : "DRY-RUN (no changes)"}`);
  console.log(`sessions:    ${affected.length} affected`);
  for (const a of affected) console.log(`  ${a.file}  (cwd ${a.header.cwd})`);
  if (!apply) {
    if (!sessionsOnly) console.log(`\nWOULD MOVE ${src} -> ${dst}`);
    console.log(`WOULD REMAP ${affected.length} session(s)`);
    return;
  }
  if (sessionsOnly && affected.length === 0) {
    console.log("nothing to remap");
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = join(sessionsRoot, `.rename-folder-${stamp}`);
  mkdirSync(backupDir, { recursive: true });
  for (const a of affected) copyFileSync(a.path, join(backupDir, a.file));
  console.log(`backup: ${backupDir} (${affected.length} file(s))`);

  if (!sessionsOnly) {
    const how = moveFolder(src, dst);
    console.log(`moved via ${how}`);
  }

  let migrated = 0, skipped = 0;
  for (const a of affected) {
    try {
      const r = await remapSession(a, src, dst);
      if (r.status === "migrated") { migrated++; console.log(`MIGRATED ${a.file} -> cwd ${r.newCwd}`); }
      else { skipped++; console.log(`SKIP ${a.file}: ${r.reason}`); }
    } catch (e) { skipped++; console.error(`SKIP ${a.file}: ${e.message}`); }
  }
  await fixParentSessions(affected, src, dst);
  console.log(`\nDone: ${migrated} migrated, ${skipped} skipped, backup: ${backupDir}`);
}

main().catch((e) => { console.error(`ERROR: ${e.message}`); process.exit(1); });