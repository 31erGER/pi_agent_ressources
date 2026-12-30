---
name: rename-folder-audit
description: "Read-only pre-flight audit before renaming any folder (top-level project or nested folder) with /rename-folder or rename-folder.mjs. Finds every mention of the old name, classifies it as live path reference, live behavior, or historical/external, checks risk signals, and gives a verdict: safe mechanically / move + update references / refactor first (stop). Never moves anything."
---

# Skill: rename-folder-audit

Run this BEFORE any rename. Read-only: search and report only. The
deterministic script (`~/.pi/agent/tools/rename-folder.mjs`) does the move;
this audit decides whether a rename is safe and what must be updated first.

## Inputs

`<source>` and `<destination>` — paths, relative to the invoking cwd or
absolute. Resolve both to absolute paths first. The invoking session must be
**outside** the source subtree (anywhere else is fine); renaming a live
session's own cwd wedges its shell and is impossible in Pi (header `cwd`
is immutable).

## 1. Risk signals (check all, report all)

- Destination already exists? Destination parent missing? Cross-parent move
  (different parent directory)? Source inside a git worktree (prefer
  `git mv` — the script detects this; flag it, don't override)?
- Any session running inside the source subtree? (Cannot be detected
  reliably — state the limit and rely on the outside-the-source rule.)
- Is the source a parent of many projects (e.g. `projects/` itself)?
  Treat as a separate, higher-risk operation requiring explicit approval.
- Dry-run first, always: `node ~/.pi/agent/tools/rename-folder.mjs <src> <dst>`
  (no `--apply`).

## 2. Find every mention of the old name

Scope = the owning project (nearest ancestor with `.pi/`, or the
`projects/<name>` root for a top-level rename) + global Pi config
(`~/.pi/agent/{extensions,skills,settings.json,AGENTS.md}`). Never the
whole machine. Search the old **basename** and the full old absolute path:

```bash
rg -n --no-require-git --hidden -g '!.git' '<old-basename>' <scope> 2>/dev/null | head -50
rg -n --no-require-git --hidden -g '!.git' '<old-absolute-path>' <scope> 2>/dev/null | head -50
```

For **nested** folders also search relative references that only exist
inside the owning project: `../<basename>/`, `./<basename>/`, and
`from .*<basename>` / `import\(.*<basename>` (relative imports/paths).

## 3. Classify each hit

| Class | Meaning | Action |
|---|---|---|
| **Live path reference** | Path string used to locate the folder (config, docs, launchers) | Update after the move |
| **Live behavior** | Import, env var, hardcoded location, fixture, test expectation — the name *is* behavior | **Stop. Refactor first.** |
| **Historical / external** | `.pi/archive/*`, old notes, other projects' history, transcript bodies | Leave alone |

## 4. Verdict

- **Safe mechanically** — only historical/external hits (or none). Dry-run,
  confirm, `--apply`, verify.
- **Move + update references** — live path references only. List each file
  to update; update them after `--apply`, then verify `rg` shows 0 live hits.
- **Refactor first (stop)** — any live-behavior hit. Do not run the script
  until the dependency is refactored away from the name.

## 5. Verify after `--apply` (report to the user)

1. `rg -n '<old-basename>'` in live files → 0 (historical hits excluded).
2. Extensions load (no load errors on `/reload`).
3. `pi --continue` / `/resume` in the new folder finds the sessions.
4. On any failure: stop, restore from the script's timestamped backup,
   report — never improvise.

## Negative knowledge

- A bare `mv` orphans Pi sessions (header `cwd` never changes in Pi).
- Prompt-template slash commands are just text; only the extension-registered
  `/rename-folder` executes the script.
- Do not rewrite transcript bodies or system-message `cwd` — history stays
  truthful; only the identity header is remapped (by the script).
- Do not touch `~/.pi/agent/install/`, Pi core, or other projects' archives.