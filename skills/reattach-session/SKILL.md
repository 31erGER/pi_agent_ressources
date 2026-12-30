---
name: reattach-session
description: "Reattach a Pi session to a different folder by resolving a short, fuzzy prompt (\"the adlc session to the init-project skill\") into exactly one session file and one existing destination folder, then running the deterministic reattach-session.mjs (dry-run first, confirm, --apply). Use for any request to make a session resumable from another folder. Never hand-move or copy session files."
---

# Skill: reattach-session

> **Primary path: the slash command.** `/reattach-session <prompt>` and
> `/reattach-exit <prompt>` resolve the prompt themselves (header scan +
> folder-root search, `select` on ambiguity) — no skill loading needed.
> This skill is the chat fallback: the agent loads it itself when the user
> phrases a reattach as a message instead of a command.

Fuzzy front end only. You resolve a short prompt into **one session + one
existing destination folder**; the deterministic script
(`~/.pi/agent/extensions/reattach-session/reattach-session.mjs`) does the
move. Never pass fuzzy text to the script — resolved absolute paths only,
dry-run first, explicit confirmation before `--apply`.

## 1. Resolve the session (exactly one)

Scan first-line headers of every file under `~/.pi/agent/sessions/*/` (skip
dot-directories like `.reattach-session-*` backups). Match on:

- header `id` (substring or full),
- filename (basename / stem, e.g. `2026-12-30_…_<id>.jsonl`),
- header `cwd` basename when the prompt names the folder the session lived in.

```bash
for f in ~/.pi/agent/sessions/*/*.jsonl; do head -1 "$f"; done | head -50
# or: rg -l --no-require-git '<id-substring>' ~/.pi/agent/sessions/  (then read the header)
```

- **"This / current session"** → the live file (`$PI_SESSION_FILE`). Stop
  here: it cannot be moved while pi runs. Use the deferred path instead:
  `/reattach-exit <absolute-target-dir>` (see §4).
- **Zero or more than one candidate** → ask the user. Never guess. Show the
  candidates (id, cwd, file) and let them pick.

## 2. Resolve the destination (exactly one, must already exist)

Search in this order:

1. `~/.pi/agent/skills/<name>/` and `~/.agents/skills/<name>/`
2. Project-local `.pi/skills/` and `.agents/skills/` (cwd and ancestors)
3. `~/.pi/agent/projects/<name>/`
4. Subdirectories of the current working directory

- **Zero or more than one candidate** → ask. Never create the destination;
  the script refuses a missing target.
- The destination is the folder itself (absolute path), not the encoded
  session dir — the script encodes it.

## 3. Dry-run → confirm → apply

```bash
node ~/.pi/agent/extensions/reattach-session/reattach-session.mjs <id|path> <absolute-target-dir>
# show the preview (source, destination, header cwd old -> new) and get explicit confirmation
node ~/.pi/agent/extensions/reattach-session/reattach-session.mjs <id|path> <absolute-target-dir> --apply
```

Script guards (all fail with `ERROR:` and change nothing): zero/duplicate id
matches, missing destination, destination collision, already attached,
live session file, non-absolute target, path outside `sessions/`.

## 4. Live session (current session only)

`/reattach-exit <absolute-target-dir>` registers a pending move and quits;
the move runs on `session_shutdown`, after pi stops writing. Never move the
live file mid-run, and never hand-move it as a shortcut.

## 5. Verify after `--apply`

1. Destination file exists under `sessions/--<encoded-target>--/` with the
   same filename; header `cwd` == target; transcript body unchanged.
2. Source file is gone; exactly one session file with that id exists.
3. A verbatim backup exists under `sessions/.reattach-session-<stamp>/`.
4. `pi --resume` from the target folder lists the session.
5. On any failure: stop, restore from the timestamped backup, report —
   never improvise.

## Negative knowledge

- A bare `mv` does not reattach: pi discovers sessions only in the encoded
  dir for the cwd, and listing does not read the folder itself.
- Copying breaks the token-counter ledger (it recursively sums all of
  `sessions/`) and confuses `/nuke`. Move, never copy.
- Only the identity header changes (`cwd`, plus a `parentSession` prefix into
  the old encoded dir). Transcript bodies and system-message `cwd` stay
  truthful.
- Do not touch `~/.pi/agent/install/`, Pi core, or `rename-folder` (batch
  remap is its job, not this skill's).