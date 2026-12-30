/**
 * confirmation-dialog.ts — pi extension
 *
 * Install:  mkdir -p ~/.pi/agent/extensions && cp confirmation-dialog.ts ~/.pi/agent/extensions/
 *           Restart pi; the startup header lists loaded extensions.
 *
 * What it does:
 *   Before the agent runs a bash command, this extension checks it for
 *     - git commands that can DESTROY WORK (uncommitted changes, untracked files,
 *       commits, branches, remote history; list below), and
 *     - recursive deletion (rm -r, rm -rf, rm --recursive), except when
 *       every target is strictly inside /tmp (the agent's playground).
 *   Such a command only runs if you confirm it in a dialog.
 *   Everything else passes without asking, including git add, commit, init, clone,
 *   merge, pull, fetch, cherry-pick, revert and a plain push (no force).
 *
 *   The dialog rings the notification bell the moment it pops up, so you
 *   know when the session is waiting for you — in addition to the bell at
 *   turn end. The bell is the shared chime() from notify-on-settle.ts
 *   (dependency: keep that file, or the gate will not load).
 *
 *   The dialog is a custom ui.custom() component (ui.confirm paints its
 *   whole message in one colour, so it cannot highlight parts): normal
 *   text uses the theme's "text" colour, only the risky invocation in the
 *   command is highlighted ("error" + bold) and only the currently
 *   selected option (Yes/No) is highlighted ("accent"). If ui.custom is
 *   unavailable the plain ui.confirm dialog is used as a fallback.
 *   In print/JSON mode no dialog (and no bell) is possible; the command is
 *   blocked instead.
 *
 * Default is BLOCK:
 *   - you decline or close the dialog        -> blocked
 *   - no dialog possible (print / JSON mode) -> blocked
 *   - the dialog fails with an error         -> blocked
 *   There is no timer: if you are away, the agent waits until you answer, and nothing runs meanwhile.
 *
 * Git commands that ask (data-loss risk). Edit gitReason() to add or remove entries:
 *   reset --hard                          throws away uncommitted changes
 *   clean (unless -n / --dry-run)         deletes untracked files for good
 *   checkout (except -b)                  can overwrite files / discard changes;
 *                                         `git switch <branch>` changes branches without asking
 *   restore (unless --staged only)        overwrites files in the working tree
 *   switch -f / --discard-changes / -C    discards changes or resets a branch
 *   stash drop | clear                    deletes stashed work
 *   push --force[-with-lease] / --delete / --mirror / --prune / +ref / :ref
 *   branch -D / -M / -f, tag -f           deletes or moves refs
 *   rebase, commit --amend                rewrite history
 *   rm -f, mv -f, worktree / submodule / checkout-index with --force
 *   reflog expire|delete, gc --prune=now, prune, update-ref -d, filter-branch, filter-repo
 *
 * /tmp playground: a recursive rm passes without asking if it has at least
 *   one target and EVERY target is strictly inside /tmp (`/tmp/<child>`,
 *   quotes and globs under the prefix allowed). Trailing redirections
 *   (`2>/dev/null`, `> log`, `2>&1`, ...) are not operands and are ignored.
 *   `/tmp` itself, `/tmpfoo`,
 *   relative paths, `$VAR` / `~` and any `..` segment still ask — a `..`
 *   can escape through a symlinked intermediate, so it is rejected outright.
 *   A command mixing /tmp and other targets, or with a second rm outside
 *   /tmp, still asks.
 *
 * How it matches: every `git [global options] <subcommand> <args up to the next ; & | or newline>`
 * is looked at wherever it appears, even inside quotes, `$( )` or after `xargs`/`sudo`. Prose such as
 * `echo "no git repository"` is harmless because "repository" is not on the list above.
 *
 * Limits: the extension only sees commands of pi's bash tool. It is a pattern check,
 * not a sandbox; it errs on the side of asking (e.g. `echo "git reset --hard"` also asks).
 * It does NOT know your git aliases: `git co -- .` (alias for checkout) or a custom
 * `git nuke` passes. Add such names to gitReason() if you use them.
 */

import { chime as bell, toast } from "./notify-on-settle.ts";
import { trackExtensionRun } from "./stats.ts"; // global usage counter (stats extension)
import { wrapTextWithAnsi } from "@earendil-works/pi-tui"; // ANSI-aware line wrapping for the dialog

// Test seam: replace the bell in unit tests (keeps the suite silent).
// Pass null to restore the real chime from notify-on-settle.ts.
let ringBell: () => void = bell;
export function setChime(fn: (() => void) | null): void {
  ringBell = fn ?? bell;
}

// One argument: a "double quoted" or 'single quoted' string, or a run of non-blanks.
const ARG = /(?:"[^"]*"|'[^']*'|\S+)/.source;

// Global options that may stand between "git" and the subcommand:
//   -C <path>, -c <key=value>, --git-dir=<p> / --git-dir <p> (also --work-tree, ...), --no-pager, ...
const GLOBAL_OPT =
  "(?:-[Cc]\\s+" + ARG +
  "|--(?:git-dir|work-tree|namespace|config-env|exec-path|super-prefix)(?:=|\\s+)" + ARG +
  "|--?[A-Za-z][\\w-]*(?:=\\S+)?)";

// "git" at the start or after a blank, separator, quote, "(" , "`" or "/" (e.g. /usr/bin/git),
// then global options, then the subcommand (group 1). Group 2 is the rest of the line up to the
// next ; & | or newline; it sits in a lookahead so a nested `$(git ...)` in it is still found.
const GIT_CALL = new RegExp(
  "(?:^|[\\s;&|(`'\"/])git(?:\\s+" + GLOBAL_OPT + ")*\\s+([A-Za-z][\\w-]*)(?=([^;&|\\n]*))",
  "g",
);

// "rm" at the start or after a separator, then everything up to the next separator.
const RM_CALL = /(?:^|[\s;&|(`'"\/])rm\s+([^;&|\n]*)/g;

// --force, --force-with-lease[=...], --force-if-includes, or a short cluster containing f (-f, -fd, -uf).
const FORCE = /^(?:--force(?:-[\w-]+)?(?:=\S*)?|-[A-Za-z]*f[A-Za-z]*)$/;

// A short-option cluster (-n, -nd, -fdx) that contains one of the given letters.
const hasShort = (args: string[], letters: string): boolean =>
  args.some((a) => new RegExp(`^-[A-Za-z]*[${letters}][A-Za-z]*$`).test(a));

/** Reason why `git <sub> <args>` can lose data, or null if it cannot (as far as we can tell). */
function gitReason(sub: string, args: string[]): string | null {
  const has = (...flags: string[]) => args.some((a) => flags.includes(a));
  const forced = args.some((a) => FORCE.test(a));

  switch (sub) {
    case "reset":
      return has("--hard") ? "git reset --hard throws away uncommitted changes" : null;

    case "clean":
      return has("--dry-run") || hasShort(args, "n")
        ? null
        : "git clean deletes untracked files for good";

    case "checkout":
      if (forced) return "git checkout --force discards local changes";
      return args[0] === "-b" || has("--help")
        ? null
        : "git checkout can overwrite files and discard uncommitted changes " +
            "(git switch <branch> changes branches without that risk)";

    case "switch":
      return forced || has("--discard-changes", "-C", "--force-create")
        ? "git switch with force discards local changes or resets a branch"
        : null;

    case "restore": {
      const staged = has("--staged") || hasShort(args, "S");
      const worktree = has("--worktree") || hasShort(args, "W");
      return staged && !worktree ? null : "git restore overwrites files in the working tree";
    }

    case "stash":
      return args[0] === "drop" || args[0] === "clear" ? `git stash ${args[0]} deletes stashed work` : null;

    case "push":
      return forced ||
        has("--delete", "--mirror", "--prune") ||
        hasShort(args, "d") ||
        args.some((a) => a.startsWith("+") || a.startsWith(":"))
        ? "git push can overwrite or delete remote history"
        : null;

    case "branch":
      return forced || hasShort(args, "DM")
        ? "git branch -D / -M / -f deletes or moves a branch"
        : null;

    case "tag":
      return forced ? "git tag -f overwrites a tag" : null;

    case "rm":
      return forced && !has("--cached") ? "git rm --force deletes modified files" : null;

    case "mv":
    case "worktree":
    case "submodule":
    case "checkout-index":
      return forced ? `git ${sub} --force can overwrite or delete local files` : null;

    case "commit":
      return has("--amend") ? "git commit --amend rewrites the last commit" : null;

    case "rebase":
      return "git rebase rewrites history";

    case "reflog":
      return args[0] === "expire" || args[0] === "delete"
        ? `git reflog ${args[0]} removes the safety net for lost commits`
        : null;

    case "gc":
      return has("--prune=now") ? "git gc --prune=now deletes unreachable commits for good" : null;

    case "update-ref":
      return has("-d", "--delete") ? "git update-ref -d deletes a ref" : null;

    case "prune":
    case "filter-branch":
    case "filter-repo":
      return `git ${sub} deletes or rewrites history`;

    default:
      return null;
  }
}

/** A risky invocation found in a command: why it asks, and where it sits. */
export interface RiskHit {
  reason: string;
  /** Start offset (inclusive) of the responsible invocation in the command. */
  start: number;
  /** End offset (exclusive) of the responsible invocation in the command. */
  end: number;
}

/** Split an rm argument string into shell words, honouring single/double
 *  quotes (so `rm -rf "/tmp/my dir"` stays one target). Quote characters
 *  are stripped; a backslash outside quotes escapes the next character. */
function splitRmArgs(raw: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false; // an (empty) quoted word still counts as a token
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < raw.length && '"\\'.includes(raw[i + 1])) cur += raw[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      hasToken = true;
    } else if (c === "\\" && i + 1 < raw.length) {
      cur += raw[++i];
      hasToken = true;
    } else if (/\s/.test(c)) {
      if (hasToken || cur) {
        tokens.push(cur);
        cur = "";
        hasToken = false;
      }
    } else {
      cur += c;
      hasToken = true;
    }
  }
  if (hasToken || cur) tokens.push(cur);
  return tokens;
}

/** True if `target` is provably a child of /tmp: absolute `/tmp/<child>`
 *  with no `..` segment, no variable/`~` expansion, and not /tmp itself. */
function isTmpOnlyTarget(target: string): boolean {
  if (!target.startsWith("/tmp/") || /[$`~]/.test(target)) return false;
  const parts = target.slice("/tmp/".length).split("/").filter((p) => p.length > 0);
  return parts.length > 0 && !parts.some((p) => p === "..") && !parts.every((p) => p === ".");
}

/** The operands of an rm invocation: everything that is not a flag, with
 *  `--` ending flag parsing. Redirections are shell plumbing, not operands:
 *  `2>/dev/null`, `> file`, `2> file`, `2>&1`, `&> file`, `>> file` (and a
 *  redirect glued to a target, `/tmp/x>log`) are skipped, along with the
 *  token after a bare operator (`2> /dev/null`). Counting `/dev/null` as a
 *  target used to defeat the /tmp exemption for the common
 *  `rm -rf /tmp/x 2>/dev/null` idiom. */
function rmTargets(tokens: string[]): string[] {
  const targets: string[] = [];
  let flagsDone = false;
  let redirectTargetNext = false;
  // Optional fd digits, then a redirect operator; group 2 is whatever is
  // glued to it (a target, `&1` for a dup, or "" for a bare operator).
  const REDIRECT = /^(\d*)(?:&>>?|>>?|<<<?|\|>|[<>])(.*)$/;
  for (const t of tokens) {
    if (redirectTargetNext) {
      redirectTargetNext = false;
      continue;
    }
    const redir = REDIRECT.exec(t);
    if (redir) {
      if (redir[2] === "") redirectTargetNext = true;
      continue;
    }
    const emb = t.search(/[<>]/);
    if (emb > 0) {
      // Redirect glued to an operand: `/tmp/x>log`, `/tmp/x>`.
      const prefix = t.slice(0, emb);
      if (flagsDone || prefix.length <= 1 || !prefix.startsWith("-")) targets.push(prefix);
      const rest = t.slice(emb);
      const opLen = rest.startsWith("<<<")
        ? 3
        : rest.startsWith(">>") || rest.startsWith("<<") || rest.startsWith("&>") || rest.startsWith(">|")
          ? 2
          : 1;
      if (rest.length === opLen) redirectTargetNext = true;
      continue;
    }
    if (!flagsDone && t === "--") {
      flagsDone = true;
      continue;
    }
    if (!flagsDone && t.length > 1 && t.startsWith("-")) continue;
    targets.push(t);
  }
  return targets;
}

/** First match wins (git is checked before rm, as before). The span covers the
 *  whole responsible invocation — `git … <subcommand> <args>` or `rm <args>` —
 *  so in a compound command only that part is highlighted, not the whole line. */
export function findRisk(command: string): RiskHit | null {
  for (const m of command.matchAll(GIT_CALL)) {
    const sub = m[1].toLowerCase();
    // Split the rest of the line into words; strip quotes and brackets glued to them: `--hard)` -> `--hard`.
    const args = m[2]
      .split(/\s+/)
      .map((t) => t.replace(/^["'`({]+|["'`)}]+$/g, ""))
      .filter(Boolean);
    const reason = gitReason(sub, args);
    if (!reason) continue;
    // m[0] ends at the subcommand; m[2] is the lookahead rest of the segment.
    // The leading separator char (if any) is not part of the invocation.
    const start = m.index + (m[0].charAt(0) === "g" ? 0 : 1);
    let end = m.index + m[0].length + m[2].length;
    while (end > start && /\s/.test(command.charAt(end - 1))) end--;
    return { reason, start, end };
  }
  for (const m of command.matchAll(RM_CALL)) {
    const tokens = splitRmArgs(m[1]);
    if (!tokens.some((a) => /^-[A-Za-z]*[rR][A-Za-z]*$/.test(a) || a === "--recursive")) continue;
    // /tmp playground: exempt only if there is at least one target and
    // every target is strictly inside /tmp. Keep scanning — a later rm
    // outside /tmp in the same command still asks.
    const targets = rmTargets(tokens);
    if (targets.length > 0 && targets.every(isTmpOnlyTarget)) continue;
    const start = m.index + (m[0].charAt(0) === "r" ? 0 : 1);
    let end = m.index + m[0].length;
    while (end > start && /\s/.test(command.charAt(end - 1))) end--;
    // Highlight only the rm invocation, not trailing shell redirections
    // (`rm -rf ./build 2>/dev/null` highlights `rm -rf ./build`).
    const TRAILING_REDIRECT = /\s+\d*(?:&>>?|>>?|<<<?|\|>|[<>])(?:\s*\S+)?$/;
    while (TRAILING_REDIRECT.test(command.slice(start, end))) {
      end -= command.slice(start, end).match(TRAILING_REDIRECT)![0].length;
      while (end > start && /\s/.test(command.charAt(end - 1))) end--;
    }
    return { reason: "rm with a recursive flag deletes whole directories", start, end };
  }
  return null;
}

/** Returns a reason string if the command needs confirmation, otherwise null. */
export function classify(command: string): string | null {
  return findRisk(command)?.reason ?? null;
}

/** Minimal theme surface the dialog rendering needs (pi's Theme satisfies it). */
export interface DialogTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

/** Render `command` as styled lines: risky ranges in error+bold, everything
 *  else in the theme's normal "text" colour. Wrapped to `width` with
 *  ANSI-aware wrapping so styles survive line breaks. */
export function renderCommandLines(
  command: string,
  ranges: ReadonlyArray<{ start: number; end: number }>,
  theme: DialogTheme,
  width: number,
): string[] {
  const spans = ranges
    .map((r) => ({ start: Math.max(0, r.start), end: Math.min(command.length, r.end) }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const merged: typeof spans = [];
  for (const s of spans) {
    const last = merged.at(-1);
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else merged.push({ ...s });
  }
  const style = (text: string, risky: boolean) =>
    risky ? theme.bold(theme.fg("error", text)) : theme.fg("text", text);

  const lines: string[] = [];
  let offset = 0;
  for (const raw of command.split("\n")) {
    let styled = "";
    let cursor = offset;
    for (const span of merged) {
      if (span.end <= offset || span.start >= offset + raw.length) continue;
      const from = Math.max(span.start, offset);
      const to = Math.min(span.end, offset + raw.length);
      if (from > cursor) styled += style(raw.slice(cursor - offset, from - offset), false);
      styled += style(raw.slice(from - offset, to - offset), true);
      cursor = to;
    }
    if (cursor < offset + raw.length) styled += style(raw.slice(cursor - offset), false);
    lines.push(...wrapTextWithAnsi(styled, width));
    offset += raw.length + 1;
  }
  return lines;
}

/** Ask once, with the risky invocation highlighted. Falls back to the plain
 *  ui.confirm dialog when ui.custom is unavailable. Returns true only on Yes. */
async function askConfirmation(ctx: any, command: string, hit: RiskHit): Promise<boolean> {
  if (typeof ctx?.ui?.custom === "function") {
    return ctx.ui.custom<boolean>(
      (tui: any, theme: DialogTheme, keybindings: any, done: (v: boolean) => void) => {
        let selectedIndex = 0; // 0 = Yes, 1 = No (same default as ui.confirm)
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;
        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };
        return {
          render(width: number): string[] {
            if (cachedLines && cachedWidth === width) return cachedLines;
            cachedWidth = width;
            const inner = Math.max(10, width - 2);
            const option = (index: number, label: string) =>
              selectedIndex === index
                ? theme.fg("accent", "→ ") + theme.fg("accent", label)
                : "  " + theme.fg("text", label);
            cachedLines = [
              theme.fg("text", "confirmation-dialog"),
              "",
              theme.fg("text", "The agent wants to run:"),
              ...renderCommandLines(command, [hit], theme, inner).map((line) => "  " + line),
              "",
              ...wrapTextWithAnsi(
                theme.fg("text", "Risk: ") +
                  theme.bold(theme.fg("error", command.slice(hit.start, hit.end))),
                inner,
              ),
              theme.fg("text", `${hit.reason}.`),
              theme.fg("text", "Allow this once?"),
              "",
              option(0, "Yes"),
              option(1, "No"),
              "",
              theme.fg("text", "↑↓ navigate  enter select  esc cancel"),
            ];
            return cachedLines;
          },
          handleInput(data: string): void {
            if (keybindings.matches(data, "tui.select.up") || data === "k") {
              selectedIndex = Math.max(0, selectedIndex - 1);
            } else if (keybindings.matches(data, "tui.select.down") || data === "j") {
              selectedIndex = Math.min(1, selectedIndex + 1);
            } else if (keybindings.matches(data, "tui.select.confirm") || data === "\n") {
              done(selectedIndex === 0);
              return;
            } else if (keybindings.matches(data, "tui.select.cancel")) {
              done(false);
              return;
            } else {
              return;
            }
            invalidate();
            tui.requestRender();
          },
          invalidate,
        };
      },
      { blocked: { kind: "permission", message: "confirmation-dialog" } },
    );
  }
  return ctx.ui.confirm(
    "confirmation-dialog",
    `The agent wants to run:\n\n${command}\n\nRisk: ${command.slice(hit.start, hit.end)}\n${hit.reason}.\nAllow this once?`,
  );
}

export default function (pi: any) {
  pi.on("tool_call", async (event: any, ctx: any) => {
    if (event?.toolName !== "bash") return;
    const command = String(event?.input?.command ?? "");
    const hit = findRisk(command);
    if (!hit) return;
    const reason = hit.reason;

    const blocked = {
      block: true,
      reason:
        `Blocked by confirmation-dialog: ${reason}. Do not retry this in another form ` +
        `(no aliases, scripts, sh -c or full paths). Continue without it, or ask the user ` +
        `to run it themselves.`,
    };

    if (
      ctx?.hasUI === false ||
      (typeof ctx?.ui?.custom !== "function" && typeof ctx?.ui?.confirm !== "function")
    ) {
      return blocked;
    }

    try {
      ringBell(); // bell at the moment the dialog pops up (notify-on-settle.ts)
      toast(pi.getSessionName() ?? "Pi", "Command-Confirmation needed"); // toast at the moment the dialog pops up
    } catch {
      // a broken bell/toast must never keep the dialog (or the gate) from working
    }

    try {
      // v1.6 self-report: event-driven extension (no slash command), so the
      // global command tracker in stats.ts can't see it — one count per dialog.
      trackExtensionRun(import.meta.url);
      const ok = await askConfirmation(ctx, command, hit);
      return ok === true ? undefined : blocked;
    } catch {
      return blocked;
    }
  });
}
