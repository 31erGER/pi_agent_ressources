import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "file:///home/julian/.pi/agent/install/releases/1.12.0/node_modules/jiti/lib/jiti.mjs";

const jiti = createJiti(import.meta.url);
const ext = await jiti.import("/home/julian/.pi/agent/extensions/reattach-session.ts");
const { parsePrompt, findSessionCandidates, findDestinationCandidates } = ext;

const encode = (cwd) => `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;

let root, home, cwd, sessionsRoot;
function writeSession(cwdPath, id, { filename, body = '{"type":"message","text":"hi"}\n' } = {}) {
  const dir = path.join(sessionsRoot, encode(cwdPath));
  fs.mkdirSync(dir, { recursive: true });
  const file = filename ?? `${id}.jsonl`;
  const header = { type: "session", version: 3, id, timestamp: "2026-12-30T00:00:00.000Z", cwd: cwdPath };
  const p = path.join(dir, file);
  fs.writeFileSync(p, JSON.stringify(header) + "\n" + body);
  return p;
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "reattach-prompt-test-"));
  home = path.join(root, "home");
  cwd = path.join(root, "work");
  sessionsRoot = path.join(root, "agent", "sessions");
  fs.mkdirSync(cwd, { recursive: true });
});

test("parsePrompt: 'attach this session to the folder xyz' -> live + destination name", () => {
  const r = parsePrompt("attach this session to the folder xyz");
  assert.equal(r.live, true);
  assert.equal(r.sessionQuery, null);
  assert.deepEqual(r.destination, { kind: "name", value: "xyz" });
});

test("parsePrompt: 'attach the adlc session from this folder to the path xyz' -> query adlc", () => {
  const r = parsePrompt("attach the adlc session from this folder to the path xyz");
  assert.equal(r.live, false);
  assert.equal(r.sessionQuery, "adlc");
  assert.deepEqual(r.destination, { kind: "name", value: "xyz" });
});

test("parsePrompt: absolute path destination wins, session query kept", () => {
  const r = parsePrompt("attach the adlc session to /home/julian/projects/dummy");
  assert.equal(r.live, false);
  assert.equal(r.sessionQuery, "adlc");
  assert.deepEqual(r.destination, { kind: "path", value: "/home/julian/projects/dummy" });
});

test("parsePrompt: 'attach current session to projects/dummy' -> live + relative path", () => {
  const r = parsePrompt("attach current session to projects/dummy");
  assert.equal(r.live, true);
  assert.deepEqual(r.destination, { kind: "path", value: "projects/dummy" });
});

test("parsePrompt: 'to the init-project folder' skips 'the' and finds the name", () => {
  const r = parsePrompt("attach the adlc session to the init-project folder");
  assert.equal(r.sessionQuery, "adlc");
  assert.deepEqual(r.destination, { kind: "name", value: "init-project" });
});

test("parsePrompt: 'reattach this session to the corrosponding project folder' -> live (description, not a name)", () => {
  const r = parsePrompt("reattach this session to the corrosponding project folder");
  assert.equal(r.live, true);
  assert.equal(r.sessionQuery, null);
});

test("parsePrompt: no destination -> null destination, query still extracted", () => {
  const r = parsePrompt("attach the adlc session");
  assert.equal(r.live, false);
  assert.equal(r.sessionQuery, "adlc");
  assert.equal(r.destination, null);
});

test("findSessionCandidates: id substring ranks above filename/cwd matches", () => {
  const byId = writeSession(path.join(root, "elsewhere"), "adlc-123");
  writeSession(path.join(root, "adlc-project"), "other-1", { filename: "adlc-notes.jsonl" });
  const found = findSessionCandidates("adlc", sessionsRoot);
  assert.equal(found[0].path, byId, "id match first");
  assert.equal(found.length, 2);
});

test("findSessionCandidates: exact id match is first; no match -> empty", () => {
  const f = writeSession(path.join(root, "a"), "abc");
  writeSession(path.join(root, "b"), "abc-def");
  assert.equal(findSessionCandidates("abc", sessionsRoot)[0].path, f);
  assert.deepEqual(findSessionCandidates("zzz", sessionsRoot), []);
});

test("findSessionCandidates: skips dot-directories (backups)", () => {
  const backup = path.join(sessionsRoot, ".reattach-session-2026-01-01T00-00-00-000Z");
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(path.join(backup, "ghost.jsonl"), '{"type":"session","id":"ghost","cwd":"/x"}\n');
  assert.deepEqual(findSessionCandidates("ghost", sessionsRoot), []);
});

test("findDestinationCandidates: skills root beats projects root; exact beats substring", () => {
  const skillDir = path.join(home, ".pi", "agent", "skills", "init-project");
  const projDir = path.join(home, ".pi", "agent", "projects", "init-project");
  const subDir = path.join(home, ".pi", "agent", "skills", "init-project-extra");
  for (const d of [skillDir, projDir, subDir]) fs.mkdirSync(d, { recursive: true });
  const found = findDestinationCandidates("init-project", cwd, home);
  assert.equal(found[0], skillDir, "exact in skills root first");
  assert.ok(found.indexOf(projDir) < found.indexOf(subDir), "exact in projects root before substring");
});

test("findDestinationCandidates: project-local .pi/skills beats projects; cwd subdir last", () => {
  const local = path.join(cwd, ".pi", "skills", "foo");
  const proj = path.join(home, ".pi", "agent", "projects", "foo");
  const sub = path.join(cwd, "foo");
  for (const d of [local, proj, sub]) fs.mkdirSync(d, { recursive: true });
  assert.deepEqual(findDestinationCandidates("foo", cwd, home), [local, proj, sub]);
});

test("findDestinationCandidates: path-like name resolves directly when it exists", () => {
  const target = path.join(cwd, "projects", "dummy");
  fs.mkdirSync(target, { recursive: true });
  assert.deepEqual(findDestinationCandidates("projects/dummy", cwd, home), [target]);
  assert.deepEqual(findDestinationCandidates("projects/missing", cwd, home), []);
});

test("findDestinationCandidates: no match -> empty", () => {
  assert.deepEqual(findDestinationCandidates("nothing-here", cwd, home), []);
});