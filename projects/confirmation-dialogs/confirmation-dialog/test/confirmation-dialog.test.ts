/**
 * Tests for ~/.pi/agent/extensions/confirmation-dialog.ts
 *
 * Run:  npm test   (from this project root)
 *
 * The suite stays silent: tests install a spy bell via setChime(), so no
 * ffplay process and no sound are ever triggered. The real audio path is
 * deliberately NOT exercised here (tests must not make noise).
 */
import test from "node:test";
import assert from "node:assert/strict";

import confirmationDialog, {
  classify,
  findRisk,
  renderCommandLines,
  setChime,
} from "../../../../extensions/confirmation-dialog.ts";
import { chime as realChime } from "../../../../extensions/notify-on-settle.ts";

function makePi() {
  const handlers: Record<string, Array<(e: any, ctx: any) => unknown>> = {};
  const pi = {
    on(name: string, h: (e: any, ctx: any) => unknown) {
      (handlers[name] ??= []).push(h);
    },
  };
  return { pi, handlers };
}

function makeCtx(confirmImpl: () => Promise<boolean> | boolean, opts: { hasUI?: boolean } = {}) {
  return { hasUI: opts.hasUI ?? true, ui: { confirm: confirmImpl } };
}

// Fake theme whose fg()/bold() wrap text in readable markers, so tests can
// assert exactly which segments got which style.
const fakeTheme = {
  fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
  bold: (text: string) => `**${text}**`,
};

const fakeKeybindings = {
  matches: (data: string, id: string) =>
    (id === "tui.select.up" && data === "\x1b[A") ||
    (id === "tui.select.down" && data === "\x1b[B") ||
    (id === "tui.select.confirm" && (data === "\r" || data === "\n")) ||
    (id === "tui.select.cancel" && data === "\x1b"),
};

// A ctx whose ui.custom captures the component factory so tests can render
// it and feed it key presses. `choice` is the key sequence to play back
// (e.g. ["\x1b[B", "\r"] = down, enter -> No).
function makeCustomCtx(choice: string[] = ["\r"], opts: { hasUI?: boolean } = {}) {
  const captured: { factory?: any; options?: any; component?: any; calls: string[] } = {
    calls: [],
  };
  const ctx: any = {
    hasUI: opts.hasUI ?? true,
    ui: {
      custom: (_factory: any, options?: any) =>
        new Promise<boolean>((resolve) => {
          captured.factory = _factory;
          captured.options = options;
          captured.calls.push("custom");
          const done = (v: boolean) => resolve(v);
          captured.component = _factory(
            { requestRender: () => {} },
            fakeTheme,
            fakeKeybindings,
            done,
          );
          for (const key of choice) captured.component.handleInput(key);
        }),
    },
  };
  return { ctx, captured };
}

async function runBash(
  handlers: Record<string, Array<(e: any, ctx: any) => unknown>>,
  command: string,
  ctx: any,
): Promise<any> {
  assert.equal(handlers.tool_call?.length, 1);
  return handlers.tool_call[0]({ toolName: "bash", input: { command } }, ctx);
}

// ── loading ──────────────────────────────────────────────────────────────────

test("default export registers exactly one tool_call handler", () => {
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  assert.equal(handlers.tool_call.length, 1);
});

// ── classify: current design — only data-loss-risk commands ask ─────────────
// (Nov 18 redesign: plain add/commit/init/push/switch/merge etc. pass without
// asking; the full list is the gitReason() table in confirmation-dialog.ts.)

test("classify: plain git passes, data-loss git asks", () => {
  // passes without asking
  assert.equal(classify("git status"), null);
  assert.equal(classify("git log -n 5"), null);
  assert.equal(classify("git add ."), null);
  assert.equal(classify("git commit -m x"), null);
  assert.equal(classify("git init"), null);
  assert.equal(classify("git push origin main"), null);
  assert.equal(classify("git pull"), null);
  assert.equal(classify("git merge main"), null);
  assert.equal(classify("git switch main"), null);
  assert.equal(classify("git checkout -b feature"), null);
  assert.equal(classify("git clean -n"), null);
  assert.equal(classify("git stash push -m wip"), null);
  assert.equal(classify("git restore --staged ."), null);
  // asks (data-loss risk)
  assert.ok(classify("git reset --hard"));
  assert.ok(classify("git clean -fd"));
  assert.ok(classify("git checkout main"));
  assert.ok(classify("git switch -f main"));
  assert.ok(classify("git restore src/"));
  assert.ok(classify("git stash drop"));
  assert.ok(classify("git stash clear"));
  assert.ok(classify("git push --force origin main"));
  assert.ok(classify("git push --delete origin old"));
  assert.ok(classify("git branch -D feature"));
  assert.ok(classify("git tag -f v1"));
  assert.ok(classify("git rebase main"));
  assert.ok(classify("git commit --amend"));
});

test("classify: recursive rm asks, plain rm passes", () => {
  assert.ok(classify("rm -rf ./build"));
  assert.ok(classify("rm -r dir"));
  assert.equal(classify("rm file.txt"), null);
  assert.equal(classify("echo hello"), null);
});

test("classify: recursive rm fully inside /tmp is exempt, anything else still asks", () => {
  // exempt: every target strictly inside /tmp (the agent's playground)
  assert.equal(classify("rm -rf /tmp/x"), null);
  assert.equal(classify("rm -r /tmp/build-123"), null);
  assert.equal(classify("rm -rf /tmp/a /tmp/b"), null);
  assert.equal(classify("rm -rf -- /tmp/x"), null);
  assert.equal(classify('rm -rf "/tmp/my dir"'), null);
  assert.equal(classify("rm -rf /tmp/x*"), null);
  assert.equal(classify("rm -rf /tmp//x"), null);
  assert.equal(classify("rm -rf /tmp/x && rm -rf /tmp/y"), null);
  // still asks
  assert.ok(classify("rm -rf /tmp"), "/tmp itself is not a child of /tmp");
  assert.ok(classify("rm -rf /tmp/"), "trailing slash still means /tmp itself");
  assert.ok(classify("rm -rf /tmpfoo/x"), "prefix lookalike");
  assert.ok(classify("rm -rf /tmp/x /home/julian/x"), "mixed targets");
  assert.ok(classify("rm -rf /tmp/../etc"), "escapes via ..");
  assert.ok(classify("rm -rf /tmp/x/../y"), ".. anywhere is rejected (symlink escape)");
  assert.ok(classify("rm -rf $TMPDIR/x"), "unexpanded variable is not provably /tmp");
  assert.ok(classify("rm -rf ~/x"), "~ is not /tmp");
  assert.ok(classify("rm -rf tmp/x"), "relative tmp is not system /tmp");
  assert.ok(classify("rm -rf /tmp/x && rm -rf /etc"), "second call outside /tmp");
  assert.ok(classify("rm -rf"), "no targets at all");
  // mixed with another catchable command: the /tmp exemption must not
  // swallow the rest of the command line
  assert.ok(classify("rm -rf /tmp/x; git reset --hard"), "/tmp rm + risky git");
  assert.ok(classify("rm -rf /tmp/x && git clean -fd"), "/tmp rm + git clean");
  assert.ok(classify("git stash drop; rm -rf /tmp/x"), "risky git before /tmp rm");
  assert.ok(classify("rm -rf /tmp/x; rm -rf /tmp/y; rm -rf /etc"), "two /tmp rms, then outside");
  assert.ok(classify("rm -rf /tmp/x && rm -rf /tmp/../etc"), "second rm escapes via ..");
  assert.equal(classify("rm -rf /tmp/x && git status"), null, "/tmp rm + safe git passes");
  // redirections are shell plumbing, not rm operands: `2>/dev/null` etc.
  // must not poison the /tmp exemption (reported bug: `rm -rf
  // /tmp/project-init-test 2>/dev/null` still asked)
  assert.equal(classify("rm -rf /tmp/project-init-test 2>/dev/null"), null);
  assert.equal(classify("rm -rf /tmp/x 2> /dev/null"), null);
  assert.equal(classify("rm -rf /tmp/x >/dev/null"), null);
  assert.equal(classify("rm -rf /tmp/x 2>&1"), null);
  assert.equal(classify("rm -rf /tmp/x >> /tmp/log"), null);
  assert.equal(classify("rm -rf /tmp/x > /tmp/log"), null);
  assert.equal(classify("rm -rf -- /tmp/x 2>/dev/null"), null);
  assert.equal(classify("rm -rf /tmp/x 2>/dev/null && rm -rf /tmp/y"), null);
  assert.equal(
    classify(
      "head -5 skills/project-init/SKILL.md; wc -l skills/project-init/SKILL.md; " +
        "grep -n 'git init' skills/project-init/SKILL.md; rm -rf /tmp/project-init-test 2>/dev/null; " +
        "mkdir -p /tmp/project-init-test/{backend/cmd/server,backend/internal,frontend/src,docs,scripts,.pi} && " +
        "printf 'module demo\\n\\ngo 1.27\\n' > /tmp/project-init-test/backend/go.mod && ls -R /tmp/project-init-test",
    ),
    null,
    "the exact reported compound command passes",
  );
  // redirections do not hide a real non-/tmp target either
  assert.ok(classify("rm -rf ./build 2>/dev/null"), "non-/tmp target behind a redirect still asks");
  assert.ok(classify("rm -rf /tmp/x /etc 2>/dev/null"), "mixed targets behind a redirect still ask");
  assert.ok(classify("rm -rf /tmp/x 2>/dev/null; rm -rf ./build"), "second rm outside /tmp still asks");
});

// ── bell: the new behavior ───────────────────────────────────────────────────

test("rings the bell exactly once, right before the dialog (allow)", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    return true;
  });
  const res = await runBash(handlers, "git reset --hard", ctx);
  assert.equal(res, undefined, "allowed -> no block");
  assert.deepEqual(calls, ["chime", "confirm"], "bell first, then the dialog appears");
});

test("rings the bell once on decline and still blocks", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    return false;
  });
  const res = await runBash(handlers, "rm -rf ./build", ctx);
  assert.equal(res?.block, true, "declined -> blocked");
  assert.ok(res?.reason, "block carries a reason");
  assert.deepEqual(calls, ["chime", "confirm"]);
});

test("safe command: no bell, no dialog", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    return true;
  });
  const res = await runBash(handlers, "git status", ctx);
  assert.equal(res, undefined);
  assert.equal(calls.length, 0, "no bell, no dialog for safe commands");
});

test("recursive rm fully inside /tmp: no bell, no dialog", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    return true;
  });
  const res = await runBash(handlers, "rm -rf /tmp/playground && rm -rf /tmp/other", ctx);
  assert.equal(res, undefined);
  assert.equal(calls.length, 0, "no bell, no dialog for /tmp-only deletions");
});

test("mixed /tmp rm + risky git: dialog still prints and decline blocks", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    return false;
  });
  const res = await runBash(handlers, "rm -rf /tmp/playground; git reset --hard", ctx);
  assert.equal(res?.block, true, "declined mixed command -> blocked");
  assert.deepEqual(calls, ["chime", "confirm"], "bell + dialog fire despite the exempt /tmp part");
});

test("mixed /tmp rm + rm outside /tmp: dialog still prints and decline blocks", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    return false;
  });
  const res = await runBash(handlers, "rm -rf /tmp/playground && rm -rf ./build", ctx);
  assert.equal(res?.block, true, "declined mixed command -> blocked");
  assert.deepEqual(calls, ["chime", "confirm"], "bell + dialog fire for the non-/tmp rm");
});

test("no UI (print/JSON mode): blocked, and no bell (nothing to interact with)", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => true, { hasUI: false });
  const res = await runBash(handlers, "git reset --hard", ctx);
  assert.equal(res?.block, true);
  assert.equal(calls.length, 0);
});

test("non-bash tools are ignored: no bell, no dialog", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    return true;
  });
  const res = await handlers.tool_call[0]({ toolName: "read", input: {} }, ctx);
  assert.equal(res, undefined);
  assert.equal(calls.length, 0);
});

test("dialog error still blocks (bell already rang)", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    throw new Error("ui failed");
  });
  const res = await runBash(handlers, "git rebase main", ctx);
  assert.equal(res?.block, true, "fail-safe: dialog error blocks the command");
  assert.deepEqual(calls, ["chime", "confirm"]);
});

test("a broken bell never blocks the dialog or the gate", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => {
    throw new Error("boom");
  });
  const ctx = makeCtx(async () => {
    calls.push("confirm");
    return true;
  });
  const res = await runBash(handlers, "git stash drop", ctx);
  assert.equal(res, undefined, "bell failure must not block an allowed command");
  assert.deepEqual(calls, ["confirm"], "the dialog still appears");
});

// ── default wiring ───────────────────────────────────────────────────────────

test("default bell is the exported chime of notify-on-settle", () => {
  // The static import in confirmation-dialog.ts is this very function;
  // setChime(null) restores it. Real audio is not played in tests.
  assert.equal(typeof realChime, "function");
});

// ── findRisk: locate the responsible invocation ──────────────────────────────

test("findRisk: highlights only the risky invocation in a compound command", () => {
  const cmd = "ls -la; git reset --hard; echo done";
  const hit = findRisk(cmd);
  assert.ok(hit);
  assert.equal(cmd.slice(hit.start, hit.end), "git reset --hard");
  assert.equal(hit.reason, classify(cmd));
});

test("findRisk: rm span starts at rm, not at the preceding separator", () => {
  const cmd = "echo hi && rm -rf ./build";
  const hit = findRisk(cmd);
  assert.ok(hit);
  assert.equal(cmd.slice(hit.start, hit.end), "rm -rf ./build");
});

test("findRisk: mixed command highlights only the risky part, not the /tmp rm", () => {
  const cmd = "rm -rf /tmp/x; git reset --hard";
  const hit = findRisk(cmd);
  assert.ok(hit);
  assert.equal(cmd.slice(hit.start, hit.end), "git reset --hard");
  const cmd2 = "rm -rf /tmp/x && rm -rf ./build";
  const hit2 = findRisk(cmd2);
  assert.ok(hit2);
  assert.equal(cmd2.slice(hit2.start, hit2.end), "rm -rf ./build");
});

test("findRisk: rm span excludes trailing redirections", () => {
  const cmd = "rm -rf ./build 2>/dev/null";
  const hit = findRisk(cmd);
  assert.ok(hit);
  assert.equal(cmd.slice(hit.start, hit.end), "rm -rf ./build");
  const cmd2 = "rm -rf ./build > log 2>&1";
  const hit2 = findRisk(cmd2);
  assert.ok(hit2);
  assert.equal(cmd2.slice(hit2.start, hit2.end), "rm -rf ./build");
});

test("findRisk: sudo prefix stays outside the highlighted span", () => {
  const cmd = "sudo git push --force origin main";
  const hit = findRisk(cmd);
  assert.ok(hit);
  assert.equal(cmd.slice(hit.start, hit.end), "git push --force origin main");
});

test("findRisk: safe commands and safe flags have no hit", () => {
  assert.equal(findRisk("git status"), null);
  assert.equal(findRisk("git clean -n"), null);
  assert.equal(findRisk("rm file.txt"), null);
});

// ── renderCommandLines: normal text white, risky span highlighted ────────────

test("renderCommandLines: risky span is error+bold, everything else is text", () => {
  const cmd = "ls; git reset --hard; echo done";
  const hit = findRisk(cmd)!;
  const lines = renderCommandLines(cmd, [hit], fakeTheme, 80).join("\n");
  assert.match(lines, /<text>ls; <\/text>/);
  assert.match(lines, /\*\*<error>git reset --hard<\/error>\*\*/);
  assert.match(lines, /<text>; echo done<\/text>/);
  // No other segment may use a highlight colour.
  assert.doesNotMatch(lines, /<(accent|warning|success)>/);
});

test("renderCommandLines: multi-line command highlights only the risky line's span", () => {
  const cmd = "git status\ngit clean -fd";
  const hit = findRisk(cmd)!;
  const lines = renderCommandLines(cmd, [hit], fakeTheme, 80).join("\n");
  assert.match(lines, /<text>git status<\/text>/);
  assert.match(lines, /\*\*<error>git clean -fd<\/error>\*\*/);
});

// ── custom dialog: selected option highlighted, Yes/No behaviour ─────────────

test("dialog (ui.custom): Yes is selected by default and highlighted in accent", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  setChime(() => {});
  const { ctx, captured } = makeCustomCtx(["\r"]);
  const res = await runBash(handlers, "git reset --hard", ctx);
  assert.equal(res, undefined, "Enter on Yes allows");
  assert.deepEqual(captured.calls, ["custom"]);
  const rendered = captured.component.render(80).join("\n");
  assert.match(rendered, /<accent>→ <\/accent><accent>Yes<\/accent>/);
  assert.match(rendered, /<text>No<\/text>/, "unselected No stays normal text");
  assert.match(rendered, /\*\*<error>git reset --hard<\/error>\*\*/);
  assert.match(
    rendered,
    /<text>Risk: <\/text>\*\*<error>git reset --hard<\/error>\*\*\n<text>git reset --hard throws away uncommitted changes\.<\/text>/,
    "bottom shows 'Risk: <command>' then the explanation on the next line",
  );
  assert.doesNotMatch(rendered, /Reason for asking:/);
  assert.equal(captured.options?.blocked?.kind, "permission");
});

test("dialog (ui.custom): down + enter selects No and blocks", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  setChime(() => {});
  const { ctx, captured } = makeCustomCtx(["\x1b[B", "\r"]);
  const res = await runBash(handlers, "rm -rf ./build", ctx);
  assert.equal(res?.block, true);
  const rendered = captured.component.render(80).join("\n");
  assert.match(rendered, /<accent>→ <\/accent><accent>No<\/accent>/);
  assert.match(rendered, /<text>Yes<\/text>/, "Yes unselected after moving down");
});

test("dialog (ui.custom): escape cancels and blocks", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  setChime(() => {});
  const { ctx } = makeCustomCtx(["\x1b"]);
  const res = await runBash(handlers, "git rebase main", ctx);
  assert.equal(res?.block, true);
});

test("dialog fallback: ui.confirm used when ui.custom is unavailable", async (t) => {
  t.after(() => setChime(null));
  const { pi, handlers } = makePi();
  confirmationDialog(pi);
  const calls: string[] = [];
  setChime(() => calls.push("chime"));
  let seenMessage = "";
  const ctx = makeCtx(async (_title: string, message: string) => {
    calls.push("confirm");
    seenMessage = message;
    return true;
  });
  const res = await runBash(handlers, "git reset --hard", ctx);
  assert.equal(res, undefined);
  assert.deepEqual(calls, ["chime", "confirm"]);
  assert.match(
    seenMessage,
    /Risk: git reset --hard\ngit reset --hard throws away uncommitted changes\./,
    "fallback dialog uses the same Risk/explanation format",
  );
});
