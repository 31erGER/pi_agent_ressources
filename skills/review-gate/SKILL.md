---
name: review-gate
description: Mandatory human review checkpoint after each child plan or UI milestone. Use when executing a plan tree, a UI redesign, or any multi-step change where continuing without review would let bad early decisions propagate. Stops autonomous execution until the user approves the actual result.
---

# Skill: Review Gate (stop, show, wait)

"Work through everything without stopping" is how mediocre early
decisions propagate into finished work. This skill inserts a human
checkpoint that cannot be auto-approved away.

## 1. When the gate applies

- After each child plan in a `plan-tree` execution (overrides the
  "do not stop" instruction for UI-affecting children).
- After any UI milestone (layout, forms, new view).
- After any change that alters data formats or write paths.

Not needed for: pure docs, test-only changes, or single-file fixes
(the normal `confirm_plan` flow already covers those).

## 2. What the gate shows (chat text, then stop)

1. What was built, in one paragraph — not what was planned.
2. **Evidence**: screenshot paths (from `visual-verifier`) and the
   verification commands that passed. No evidence, no gate pass.
3. What is visibly wrong or unfinished — say it before the user does.
4. The exact decision needed: approve, fix X, or rethink Y.

Then stop. Do not start the next child plan, do not call
`confirm_plan`, do not edit. The user answers in chat.

## 3. Rules

- A gate is **not** auto-approved by any timeout. Silence is not
  approval (unlike `confirm_plan`'s 5-minute dialog).
- The user may approve, request fixes, or redirect. Fixes go back
  through the current child plan's remaining steps; a redirect starts
  a new child plan — never silently expand the current one.
- Log the gate outcome as a `DECISION` entry in `.pi/LOG.md`.
- If the user explicitly says "keep going, no gates" for a specific
  stretch, honor it for that stretch only and note it in the log —
  the default for UI work stays gated.

## 4. Why this exists

The failure it prevents: a 3-pane layout shipped on grep/curl
verification, seven child plans archived as "complete", and the user
discovering the UI was never actually looked at. A gate after P2
would have caught it in one screenshot.