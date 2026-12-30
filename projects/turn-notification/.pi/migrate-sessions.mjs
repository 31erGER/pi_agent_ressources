#!/usr/bin/env node
// Migrate Pi sessions from the old project dir to the renamed one.
//
// Pi groups sessions under ~/.pi/agent/sessions/--<encoded-cwd>--/ and
// matches `pi --continue` against the header's `cwd` (session-manager.js:
// sessionCwdMatches). Moving the files alone is NOT enough: the first
// line of each .jsonl ({"type":"session",...,"cwd":...}) must be rewritten
// to the new cwd, or --continue in the new dir will not find them.
//
// Safety: run only when NO session from the old dir is running (including
// the session you are in now — moving its file mid-run breaks it).
// Verbatim backup is made first; source files are deleted only after the
// destination copy is written and its header re-validated; mtimes are
// preserved (findMostRecentSession sorts by mtime).
//
// Usage (from ~/.pi/agent/projects/turn-notification):
//   node .pi/migrate-sessions.mjs --dry-run   # report only
//   node .pi/migrate-sessions.mjs             # migrate

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, copyFileSync, writeFileSync, unlinkSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const OLD = "/home/julian/.pi/agent/projects/audio-notification";
const NEW = "/home/julian/.pi/agent/projects/turn-notification";
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi/agent");
const dryRun = process.argv.includes("--dry-run");

const encode = (cwd) => `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
const oldDir = join(AGENT_DIR, "sessions", encode(OLD));
const newDir = join(AGENT_DIR, "sessions", encode(NEW));

console.log(`old session dir: ${oldDir}`);
console.log(`new session dir: ${newDir}`);
console.log(`mode: ${dryRun ? "DRY-RUN (no changes)" : "MIGRATE"}`);

if (!existsSync(oldDir)) {
  console.log("Old session dir does not exist — nothing to migrate.");
  process.exit(0);
}
if (!existsSync(NEW)) {
  console.error(`New project dir does not exist: ${NEW}`);
  process.exit(1);
}

const files = readdirSync(oldDir).filter((f) => f.endsWith(".jsonl")).sort();
console.log(`found ${files.length} session file(s)`);
if (files.length === 0) process.exit(0);

if (!dryRun) mkdirSync(newDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupDir = join(AGENT_DIR, "sessions", `.turn-notification-migration-${stamp}`);
if (!dryRun) mkdirSync(backupDir, { recursive: true });

let migrated = 0, skipped = 0;
for (const file of files) {
  const src = join(oldDir, file);
  const dst = join(newDir, file);
  const raw = readFileSync(src, "utf8");
  const nl = raw.indexOf("\n");
  const firstLine = nl === -1 ? raw : raw.slice(0, nl);
  let header;
  try { header = JSON.parse(firstLine); } catch { header = null; }

  if (!header || header.type !== "session" || header.cwd !== OLD) {
    console.log(`SKIP ${file}: header cwd is ${header?.cwd ?? "<unparsable>"} (expected ${OLD})`);
    skipped++;
    continue;
  }
  if (existsSync(dst)) {
    console.error(`SKIP ${file}: destination already exists: ${dst}`);
    skipped++;
    continue;
  }
  if (dryRun) {
    console.log(`WOULD MIGRATE ${file} (id ${header.id})`);
    migrated++;
    continue;
  }
  copyFileSync(src, join(backupDir, file)); // verbatim backup
  header.cwd = NEW;
  if (typeof header.parentSession === "string" && header.parentSession.startsWith(oldDir + "/")) {
    header.parentSession = newDir + header.parentSession.slice(oldDir.length);
  }
  writeFileSync(dst, JSON.stringify(header) + (nl === -1 ? "" : raw.slice(nl)));
  // Re-validate destination header before deleting the source.
  const check = JSON.parse(readFileSync(dst, "utf8").split("\n")[0]);
  if (check.type !== "session" || check.cwd !== NEW) {
    console.error(`ERROR ${file}: destination header validation failed — source kept`);
    skipped++;
    continue;
  }
  const st = statSync(src);
  utimesSync(dst, st.atime, st.mtime);
  unlinkSync(src);
  console.log(`MIGRATED ${file} (id ${header.id})`);
  migrated++;
}

console.log(`\nDone: ${migrated} migrated, ${skipped} skipped${dryRun ? "" : `, backup: ${backupDir}`}`);