import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./reattach-session.mjs", import.meta.url));
const encode = (cwd) => `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;

let root, agentDir, sessionsRoot, src, dst;
function run(args, opts = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    cwd: opts.cwd,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, ...opts.env },
  });
}
// filename may differ from header id: identity is the header.
function writeSession(cwd, id, { filename, parentSession, body = '{"type":"message","text":"hello"}\n' } = {}) {
  const dir = path.join(sessionsRoot, encode(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = filename ?? `${id}.jsonl`;
  const header = { type: "session", version: 3, id, timestamp: "2026-12-30T00:00:00.000Z", cwd };
  if (parentSession) header.parentSession = parentSession;
  const filePath = path.join(dir, file);
  fs.writeFileSync(filePath, JSON.stringify(header) + "\n" + body);
  return filePath;
}
function readHeader(file) {
  return JSON.parse(fs.readFileSync(file, "utf8").split("\n")[0]);
}
function backupDirs() {
  return fs.existsSync(sessionsRoot)
    ? fs.readdirSync(sessionsRoot).filter((d) => d.startsWith(".reattach-session-"))
    : [];
}
function countSessionFiles() {
  let n = 0;
  for (const d of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith(".")) continue;
    n += fs.readdirSync(path.join(sessionsRoot, d.name)).filter((f) => f.endsWith(".jsonl")).length;
  }
  return n;
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "reattach-session-test-"));
  agentDir = path.join(root, "agent");
  sessionsRoot = path.join(agentDir, "sessions");
  src = path.join(root, "legacy");
  dst = path.join(root, "modern");
  fs.mkdirSync(src, { recursive: true });
  fs.mkdirSync(dst, { recursive: true });
});

test("--help exits 0", () => {
  const r = run(["--help"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage/);
});

test("dry-run is default: previews source, destination and header diff, changes nothing", () => {
  const f = writeSession(src, "a1");
  const before = fs.readFileSync(f, "utf8");
  const r = run(["a1", dst]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY-RUN/);
  assert.match(r.stdout, new RegExp(escapeRegExp(f)));
  assert.match(r.stdout, new RegExp(escapeRegExp(path.join(sessionsRoot, encode(dst), "a1.jsonl"))));
  assert.match(r.stdout, new RegExp(escapeRegExp(src)));
  assert.match(r.stdout, new RegExp(escapeRegExp(dst)));
  assert.equal(fs.existsSync(path.join(sessionsRoot, encode(dst))), false, "no destination dir created");
  assert.equal(fs.readFileSync(f, "utf8"), before, "source untouched");
  assert.equal(backupDirs().length, 0, "no backup made");
});
function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

test("apply by header ID moves file, rewrites header cwd only, preserves body/id/mtime, backs up verbatim", () => {
  const f = writeSession(src, "a1", {
    body: '{"type":"message","text":"hello"}\n{"type":"session","cwd":"not-a-header"}\n',
  });
  const orig = fs.readFileSync(f, "utf8");
  const mtime = new Date("2026-12-01T00:00:00.000Z");
  fs.utimesSync(f, mtime, mtime);
  const r = run(["a1", dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  const dest = path.join(sessionsRoot, encode(dst), "a1.jsonl");
  assert.equal(fs.existsSync(f), false, "source deleted after validation");
  assert.equal(readHeader(dest).cwd, dst);
  assert.equal(readHeader(dest).id, "a1", "identity preserved");
  assert.equal(
    fs.readFileSync(dest, "utf8").split("\n").slice(1).join("\n"),
    '{"type":"message","text":"hello"}\n{"type":"session","cwd":"not-a-header"}\n',
    "body streamed verbatim, even header-looking lines",
  );
  assert.equal(fs.statSync(dest).mtimeMs, mtime.getTime(), "mtime preserved");
  assert.equal(countSessionFiles(), 1, "exactly one session file exists afterwards");
  const backups = backupDirs();
  assert.equal(backups.length, 1, "one backup dir");
  assert.equal(fs.readFileSync(path.join(sessionsRoot, backups[0], "a1.jsonl"), "utf8"), orig, "backup is verbatim");
});

test("apply by path: filename differs from header id, found via path", () => {
  const f = writeSession(src, "real-id", { filename: "2026-12-30_real-id.jsonl" });
  const r = run([f, dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  const dest = path.join(sessionsRoot, encode(dst), "2026-12-30_real-id.jsonl");
  assert.equal(fs.existsSync(f), false);
  assert.equal(readHeader(dest).id, "real-id");
  assert.equal(readHeader(dest).cwd, dst);
});

test("find by header ID even when filename does not contain the id", () => {
  const f = writeSession(src, "hidden-id", { filename: "unrelated.jsonl" });
  const r = run(["hidden-id", dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(f), false);
  assert.equal(readHeader(path.join(sessionsRoot, encode(dst), "unrelated.jsonl")).cwd, dst);
});

test("find-by-ID: zero matches fails, duplicate matches fail", () => {
  writeSession(src, "a1");
  const zero = run(["nope", dst, "--apply"]);
  assert.notEqual(zero.status, 0);
  assert.match(zero.stderr, /ERROR/);
  const other = path.join(root, "other");
  fs.mkdirSync(other, { recursive: true });
  writeSession(other, "a1");
  const dup = run(["a1", dst, "--apply"]);
  assert.notEqual(dup.status, 0);
  assert.match(dup.stderr, /ERROR/);
  assert.equal(countSessionFiles(), 2, "nothing moved on duplicate");
});

test("parentSession prefix into old encoded dir is remapped, other parentSession untouched", () => {
  const parentFile = path.join(sessionsRoot, encode(src), "parent.jsonl");
  writeSession(src, "child", { parentSession: parentFile });
  const r = run(["child", dst, "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    readHeader(path.join(sessionsRoot, encode(dst), "child.jsonl")).parentSession,
    path.join(sessionsRoot, encode(dst), "parent.jsonl"),
  );
  writeSession(src, "orphan", { parentSession: "/somewhere/else/parent.jsonl" });
  const r2 = run(["orphan", dst, "--apply"]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(
    readHeader(path.join(sessionsRoot, encode(dst), "orphan.jsonl")).parentSession,
    "/somewhere/else/parent.jsonl",
  );
});

test("guard: destination folder missing fails and changes nothing", () => {
  const f = writeSession(src, "a1");
  const before = fs.readFileSync(f, "utf8");
  const r = run(["a1", path.join(root, "ghost"), "--apply"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ERROR/);
  assert.equal(fs.readFileSync(f, "utf8"), before);
  assert.equal(backupDirs().length, 0);
});

test("guard: destination collision fails and keeps source", () => {
  const f = writeSession(src, "a1");
  const destDir = path.join(sessionsRoot, encode(dst));
  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(path.join(destDir, "a1.jsonl"), '{"type":"session","id":"a1","cwd":"other"}\n');
  const r = run(["a1", dst, "--apply"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ERROR/);
  assert.equal(fs.existsSync(f), true, "source kept");
});

test("guard: already attached (header cwd == target) fails", () => {
  writeSession(dst, "a1");
  const r = run(["a1", dst, "--apply"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ERROR/);
  assert.equal(countSessionFiles(), 1);
});

test("guard: live session file (PI_SESSION_FILE) fails", () => {
  const f = writeSession(src, "a1");
  const r = run(["a1", dst, "--apply"], { env: { PI_SESSION_FILE: f } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ERROR/);
  assert.equal(fs.existsSync(f), true);
});

test("guard: non-absolute target fails", () => {
  writeSession(src, "a1");
  const r = run(["a1", "modern", "--apply"], { cwd: root });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ERROR/);
});

test("guard: path outside sessions root fails", () => {
  const outside = path.join(root, "outside.jsonl");
  fs.writeFileSync(outside, '{"type":"session","id":"x","cwd":"' + src + '"}\n');
  const r = run([outside, dst, "--apply"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ERROR/);
});

test("dry-run of already-attached session fails (guards run before preview)", () => {
  writeSession(dst, "a1");
  const r = run(["a1", dst]);
  assert.notEqual(r.status, 0);
});