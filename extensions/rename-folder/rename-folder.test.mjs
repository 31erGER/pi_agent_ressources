import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./rename-folder.mjs", import.meta.url));
const encode = (cwd) => `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;

let root, agentDir, src, dst;
function run(args, opts = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    cwd: opts.cwd,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, ...opts.env },
  });
}
function writeSession(cwd, id, { parentSession, body = '{"type":"message","text":"hello"}\n' } = {}) {
  const dir = path.join(agentDir, "sessions", encode(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = `${id}.jsonl`;
  const header = { type: "session", version: 3, id, timestamp: "2026-12-30T00:00:00.000Z", cwd };
  if (parentSession) header.parentSession = parentSession;
  fs.writeFileSync(path.join(dir, file), JSON.stringify(header) + "\n" + body);
  return path.join(dir, file);
}
function readHeader(file) {
  return JSON.parse(fs.readFileSync(file, "utf8").split("\n")[0]);
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rename-folder-test-"));
  agentDir = path.join(root, "agent");
  src = path.join(root, "legacy");
  dst = path.join(root, "modern");
  fs.mkdirSync(src, { recursive: true });
});

test("dry-run is default: previews, changes nothing", () => {
  const f = writeSession(src, "a1");
  const before = fs.readFileSync(f, "utf8");
  const r = run([src, dst]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY-RUN/);
  assert.match(r.stdout, /a1/);
  assert.equal(fs.existsSync(dst), false);
  assert.equal(fs.readFileSync(f, "utf8"), before);
  assert.equal(fs.readdirSync(path.join(agentDir, "sessions")).filter((d) => d.startsWith(".rename-folder-")).length, 0);
});

test("apply moves folder and remaps header only, preserving body, id, mtime", () => {
  const f = writeSession(src, "a1");
  const mtime = new Date("2026-12-01T00:00:00.000Z");
  fs.utimesSync(f, mtime, mtime);
  const r = run([src, dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(src), false);
  assert.equal(fs.existsSync(dst), true);
  const dest = path.join(agentDir, "sessions", encode(dst), "a1.jsonl");
  assert.equal(fs.existsSync(f), false, "source session deleted after validation");
  assert.equal(readHeader(dest).cwd, dst);
  assert.equal(readHeader(dest).id, "a1");
  assert.equal(fs.readFileSync(dest, "utf8").split("\n")[1], '{"type":"message","text":"hello"}');
  assert.equal(fs.statSync(dest).mtimeMs, mtime.getTime());
});

test("subdir sessions remapped with cwd prefix; parentSession prefix rewritten", () => {
  const sub = path.join(src, "sub");
  fs.mkdirSync(sub, { recursive: true });
  const parentFile = path.join(agentDir, "sessions", encode(src), "parent.jsonl");
  writeSession(src, "parent");
  writeSession(path.join(sub), "child", { parentSession: parentFile });
  const r = run([src, dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  const child = path.join(agentDir, "sessions", encode(path.join(dst, "sub")), "child.jsonl");
  assert.equal(readHeader(child).cwd, path.join(dst, "sub"));
  assert.equal(readHeader(child).parentSession, path.join(agentDir, "sessions", encode(dst), "parent.jsonl"));
});

test("ancestor sessions untouched", () => {
  const parent = path.dirname(src);
  const f = writeSession(parent, "anc");
  writeSession(src, "a1");
  const r = run([src, dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readHeader(f).cwd, parent);
  assert.equal(fs.existsSync(f), true);
});

test("verbatim backup exists and destination-exists file is skipped, source kept", () => {
  const f = writeSession(src, "a1");
  const orig = fs.readFileSync(f, "utf8");
  const destDir = path.join(agentDir, "sessions", encode(dst));
  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(path.join(destDir, "a1.jsonl"), '{"type":"session","cwd":"other"}\n');
  const r = run([src, dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(f, "utf8"), orig, "source kept when destination already exists");
  const backups = fs.readdirSync(path.join(agentDir, "sessions")).filter((d) => d.startsWith(".rename-folder-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(agentDir, "sessions", backups[0], "a1.jsonl"), "utf8"), orig);
});

test("guards: destination exists, parent missing, source missing, same, nested", () => {
  fs.mkdirSync(dst, { recursive: true });
  assert.notEqual(run([src, dst, "--apply"]).status, 0);
  assert.notEqual(run([src, path.join(root, "nope", "x"), "--apply"]).status, 0);
  assert.notEqual(run([path.join(root, "ghost"), dst, "--apply"]).status, 0);
  assert.notEqual(run([src, src, "--apply"]).status, 0);
  assert.notEqual(run([src, path.join(src, "inner"), "--apply"]).status, 0);
  assert.notEqual(run([path.join(src, "sub"), src, "--apply"]).status, 0);
});

test("idempotent: second apply after success is a clean no-op", () => {
  writeSession(src, "a1");
  assert.equal(run([src, dst, "--apply"]).status, 0);
  const r = run([src, dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /already/i);
});

test("sessions-only dry-run: source missing + destination exists, previews, changes nothing", () => {
  fs.mkdirSync(dst, { recursive: true }); // folder already moved by hand
  const f = writeSession(src, "a1");
  const before = fs.readFileSync(f, "utf8");
  const r = run([src, dst, "--sessions-only"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY-RUN/);
  assert.match(r.stdout, /a1/);
  assert.doesNotMatch(r.stdout, /WOULD MOVE/);
  assert.equal(fs.readFileSync(f, "utf8"), before);
  assert.equal(fs.existsSync(path.join(agentDir, "sessions", encode(dst))), false);
  assert.equal(fs.readdirSync(path.join(agentDir, "sessions")).filter((d) => d.startsWith(".rename-folder-")).length, 0);
});

test("sessions-only apply: remaps header only, no folder move, backup made", () => {
  fs.mkdirSync(dst, { recursive: true });
  const f = writeSession(src, "a1");
  const orig = fs.readFileSync(f, "utf8");
  const r = run([src, dst, "--sessions-only", "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1 migrated/);
  assert.equal(fs.existsSync(f), false);
  const dest = path.join(agentDir, "sessions", encode(dst), "a1.jsonl");
  assert.equal(readHeader(dest).cwd, dst);
  assert.equal(fs.readFileSync(dest, "utf8").split("\n")[1], '{"type":"message","text":"hello"}');
  const backups = fs.readdirSync(path.join(agentDir, "sessions")).filter((d) => d.startsWith(".rename-folder-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(agentDir, "sessions", backups[0], "a1.jsonl"), "utf8"), orig);
});

test("sessions-only refuses when destination folder does not exist", () => {
  writeSession(src, "a1");
  assert.notEqual(run([src, dst, "--sessions-only", "--apply"]).status, 0);
});

test("sessions-only idempotent: second apply is a clean no-op", () => {
  fs.mkdirSync(dst, { recursive: true });
  writeSession(src, "a1");
  assert.equal(run([src, dst, "--sessions-only", "--apply"]).status, 0);
  const r = run([src, dst, "--sessions-only", "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing to remap/i);
});

test("relative paths resolve against cwd", () => {
  writeSession(src, "a1");
  const r = run(["legacy", "modern", "--apply"], { cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(dst), true);
  assert.equal(fs.existsSync(path.join(agentDir, "sessions", encode(dst), "a1.jsonl")), true);
});