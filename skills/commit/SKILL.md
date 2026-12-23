---
name: commit
description: Use ONLY when the user explicitly asks to commit or push changes in a git repo. Never commit or push on your own initiative after editing files.
---

# Commit

Committing is a destructive, history-writing operation. Only do it when the user explicitly asked ("commit", "push", "commit and push") — and only for the scope they described. A generic request authorizes the related changes, not every dirty file in the tree.

## 1. Pre-flight (read-only first)

The current directory is **not** necessarily the repo root — a session may start in a subdirectory (e.g. `skills/commit/`). Running unscoped `git status` there shows the *entire* repo's dirty files, which is exactly how unrelated work gets swept in.

Before staging anything:

1. `git rev-parse --show-toplevel` — discover the repo root, then scope every command below to the pathspec the user asked about (`git status --short -- <pathspec>`, `git diff --stat -- <pathspec>`). Report out-of-scope dirty files; never stage, unstage, or "tidy" them.
2. `git diff --stat -- <pathspec>` and `git diff --cached --stat -- <pathspec>` — understand what actually changed. If the scoped diff is empty, stop and say there is nothing to commit.
3. `git diff --check -- <pathspec>` — catch conflict markers and whitespace errors before they get committed.
4. `git log --oneline -5` — match the repo's existing message style.
5. `git branch --show-current` and check whether the branch has an upstream and is ahead/behind.
6. Determine the current version from a discoverable source only (`package.json`, a `VERSION` file, release notes, or the latest `v*` git tag). If none exists, there is no version to bump — do not invent one.
7. Check the remote (`git remote -v`) and run the privacy gate (section 2) before staging anything.

If the working tree contains unrelated work, do not sweep it in. Commit only the connected feature the user asked about, and report what was left behind.

## 2. Privacy gate (top priority, especially when pushing)

Privacy is a top priority — **not every repo is private**, only a few are. Never assume a repo or remote is private; treat every remote as potentially public until confirmed otherwise.

Before committing — and **definitely before pushing or starting to track a new file** — check:

- **Repo visibility:** never infer it from the remote URL. Check it concretely (`gh repo view --json visibility` when `gh` is available); if that fails or is unavailable and a push is planned, ask the user to confirm whether the remote is private or public.
- **Content:** scan the diff for anything not meant for the public — secrets, API keys/tokens, passwords, private keys, credentials, `.env` files, personal data (names, emails, addresses, phone numbers), internal configs/paths, unreleased or private information, and logs/state files that may contain private data. Scan concretely, not by eyeballing: `git diff --cached | rg -i 'password|api[_-]?key|secret|token|-----BEGIN|\.env'`. Before the *first* `git add` of an untracked file, scan its content the same way — the cached diff does not exist yet.
- **New files:** `git add` starts tracking a file. Be extra careful with untracked files whose purpose or content is unclear (configs, data dumps, logs, backups, `*.bak`, local state files). An entirely untracked *directory* means every file inside is a new tracking decision — check each one, not just the directory name.

**If it is uncertain whether a file or change contains information not meant for the public: STOP and ask the user first.** Do not stage it, do not start tracking it, do not commit it, and do not push it until the user confirms explicitly. Say which file(s) are questionable and why.

A push to a public repo is effectively permanent — rewriting history afterwards does not un-leak it. The gate runs *before* the push, not after. Never put secrets or private data into commit messages or reports either.

## 3. Grouping

- **One commit = one connected feature.** Related files and changes that only make sense together belong in one commit.
- **Split when unrelated.** If the diff contains two independent concerns (e.g. a bug fix plus an unrelated refactor), make separate commits, foundational change first.
- **Never commit a broken state.** Run the relevant verification first (see `quiet-verifier` skill) — once per commit when splitting, not once for the whole batch. If tests/typecheck fail, stop and fix — do not commit known-broken code, do not use `--no-verify` or `--no-gpg-sign` to get around it. If a commit hook fails, fix the underlying problem and re-stage; never bypass the hook.
- **Exclude noise:** build artifacts, generated files, `*.bak`, local state files (e.g. `perf-stats.json`, `token-ledger.jsonl`), and anything containing secrets or credentials. If unsure whether a file belongs, ask or leave it out.

## 4. Staging discipline

- Stage **explicit paths only**: `git add path/to/file`. Never `git add -A`, `git add .`, or `git add -u` on a dirty tree.
- If unrelated files are *already staged* by someone else, unstage only those explicit paths (`git restore --staged <path>`) — never a broad `git reset`.
- Review `git diff --cached --stat` (and the diff itself for anything risky) before committing.
- Use `git add -p` only when part of a file belongs and part does not.
- Never rewrite pushed history: no `git commit --amend` on pushed commits, no force-push, no `git reset --hard` to tidy up. If a blocked git command is declined, do not retry it in another form — report it.

## 5. Commit message format (Conventional Commits)

```
<type>[optional scope]: <imperative description>

[optional body: why, not just what — only when non-obvious]

[optional footer: BREAKING CHANGE: ... / Refs: ...]
```

- **Types:** `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `build`, `ci`, `style`, `revert`.
- Subject line: English, imperative mood ("add", not "added"), lowercase after the type, max 72 characters.
- Use a scope only when it disambiguates (e.g. `fix(token-counter): ...`); omit it when the subject is already clear.
- **Version:** include the new version in the subject (e.g. `feat: ... (v0.6.0)`) only when a bump actually happened per the rules below. Never invent a version.
- Bad: `update stuff`, `fix bug`, `IMPORTANT: last commit was not complete`. Good: `fix: token counter now also counts deleted sessions`.

### Version bumps (semver, pre-1.0 scheme)

Bump the version in the version source and in the same commit as the change — never in a separate commit, and only once per feature/fix:

| Change | Bump | Example |
|---|---|---|
| New, **finished** feature (`feat`) | Minor: `0.X.0` (patch resets to 0) | `0.5.2` → `0.6.0` |
| Bug fix (`fix`) | Patch: `0.0.X` | `0.5.2` → `0.5.3` |
| Major update | `X.0.0` | `0.5.2` → `1.0.0` |

- A major bump (`X.0.0`) happens **only if the user explicitly says so** (e.g. "major update/release"). A breaking change alone never triggers it — still ask/confirm first.
- Unfinished or WIP work does not bump anything, even if it uses `feat`.
- `docs`, `refactor`, `test`, `chore`, `perf`, `build`, `ci`, `style`, `revert` do not bump the version.
- No discoverable version source → no bump, no version in the message; say so in the report.

## 6. Push

- Re-run the privacy gate (section 2) immediately before pushing: confirm the remote's visibility and re-scan the diff to be pushed. If anything is uncertain, ask first — a push to a public repo cannot be undone.
- `git fetch` first, then re-check ahead/behind/divergence — the state from pre-flight may be stale. If the branch has diverged, stop and report; do not rebase or force-push without an explicit instruction.
- Push only if the user asked for it (or said "commit and push") and a remote exists.
- Plain `git push` to the branch's upstream; `git push -u origin <branch>` if there is no upstream yet.
- Never force-push. If the branch has diverged from upstream, stop and report — do not rebase or force without an explicit instruction.
- If there is no remote, say so instead of failing silently.

## 7. Report back

List what was done, e.g.:

```
Committed:
  a1b2c3d feat: flip session name and current directory sides at the border
  e4f5g6h docs: document the new border behaviour

Left uncommitted: extensions/lmstudio.ts (unrelated WIP)
Pushed: origin/main (2 commits)
```

Always state the scope you committed in (repo root + pathspec) and, when no version source was found, say "no version source → no bump" explicitly rather than silently omitting it.

If nothing was committed (verification failed, ambiguous scope, diverged branch), say exactly why and what the user needs to decide.