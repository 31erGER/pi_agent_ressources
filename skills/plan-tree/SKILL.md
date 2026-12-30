---
name: plan-tree
description: "Plan huge, multi-part changes as a recursive plan tree: one stable master plan plus one small, confirmable child plan at a time. Use when a request spans multiple subsystems, is too big for a single .pi/PLAN.md, or needs sequential workstreams with dependencies. Builds on the `plan` skill (load it too for the single-plan phases, checklist bookkeeping, and confirmation dialog)."
---

# Skill: Plan Tree (recursive planning for huge changes)

A single `.pi/PLAN.md` cannot hold a huge change. Split it into a
**master plan** (stable, strategic) and **child plans** (one active at a
time, executed exactly like a normal `plan` skill plan). The child plans
are the recursion: each one is planned, confirmed, executed, archived,
and the next one starts — until the master plan's checklist is done.

## When to use

- The change touches 3+ subsystems, or would need more than ~8 atomic
  steps in one plan, or has real dependencies between parts.
- The user asks for an "extra large plan", a split, or recursive planning.
- NOT for small features or single-file fixes — use the plain `plan` skill.

## Layout

```
.pi/MASTER_PLAN.md     stable, edited only when a decision changes
.pi/PLAN.md            ONE active child plan (the plan skill's file)
.pi/PROJECT_MAP.md     shared, from the plan skill
.pi/LOG.md             append-only; entries tagged with the child plan id
.pi/archive/           finished child plans + logs (never deleted)
.pi/baseline/<ts>/     snapshot per child plan (plan skill Phase 4)
```

The master plan is never archived and never overwritten by a child plan.
Child plans follow the `plan` skill exactly: Phases 1–5 (read-only,
clarification gate, write `.pi/PLAN.md`, snapshot, `confirm_plan`
dialog), then Phase 6 execution. Git safety, read-only mode, and
`confirm_plan` rules from the `plan` skill apply unchanged.

## Phase 0 — Decompose (once, before any child plan)

1. Recon first (read-only): project root, `.pi/` state, existing plans.
   If a previous plan is unfinished, decide park / discard / finish
   before decomposing (plan skill Phase 1.3).
2. Write `.pi/MASTER_PLAN.md` with exactly these sections:
   - **Goal** — the end state in 2–3 sentences.
   - **Workstreams** — table: id (P0, P1, …), name, delivers, depends-on.
     Each workstream must be independently verifiable and fit in one
     child plan (≤ ~8 atomic steps). Foundations first (data model,
     storage, contracts), then backend, then UI, then docs, then verify.
   - **Cross-cutting decisions** — decisions that bind all children
     (storage/abstraction choices, safety guardrails, naming, versioning).
   - **Guardrails** — what must never be built/touched, for every child.
   - **Child plan checklist** — one line per child plan, ticked when its
     `.pi/PLAN.md` reaches `Status: completed` and is archived.
3. Discuss the tree with the user **before** writing the first child
   plan: show the decomposition, order, and risks; ask for approval of
   the shape (not of every detail). Do not execute anything yet.

## Child plan loop (repeat per workstream)

1. **Start:** read `.pi/MASTER_PLAN.md` and `tail -n 60 .pi/LOG.md`;
   verify the previous child plan is archived (or still active — if
   active, finish or park it first, never two active plans).
2. **Plan:** run the `plan` skill Phases 1–5 for this workstream only.
   The child plan's header must include `Parent: .pi/MASTER_PLAN.md (P<n>)`.
   Scope strictly to the workstream; cross-cutting decisions come from
   the master plan — do not relitigate them without a master-plan edit.
3. **Confirm:** `confirm_plan` exactly once, as the `plan` skill requires.
   Rejection halts that child plan only; the master plan stays intact.
4. **Execute:** `plan` skill Phase 6, one step at a time, baseline-diff
   verification, log entries tagged `P<n> · Step <m>`.
5. **Finish:** set `Status: completed`, tick the child plan in
   `.pi/MASTER_PLAN.md`, archive `.pi/PLAN.md` + `.pi/LOG.md` to
   `.pi/archive/` (plan skill Phase 4 archiving rules), then start the
   next child plan.

## Rules

- **One active child plan.** Never two `.pi/PLAN.md` generations at once;
  archiving is the handoff between children.
- **Master plan is the contract.** A child plan that discovers a decision
  was wrong stops, updates the master plan (with a `DECISION` log entry),
  and re-plans — it does not silently fork the design.
- **Dependencies are strict.** A child plan starts only when its
  dependencies' plans are `completed` and archived. "Mostly done" is not
  done.
- **Guardrails propagate.** Every child plan copies the master plan's
  guardrails into its own Negative Knowledge section, plus its own.
- **No execution before confirmation** — per child plan, not per tree.
  Approving the master plan's shape is not approval to execute P0.
- **Log everything once:** `PLAN`, `DECISION`, `STEP done`, failures —
  append-only, tagged with the child plan id.
- **Versions:** bump the project version once per *released* milestone
  (e.g. when a meaningful child plan completes), never per step, and
  never invent a version source.

## Anti-patterns

- One mega-plan with 30+ steps (unreviewable, unconfirmable).
- Writing all child plans up front (they go stale; plan each child
  fresh against the code as it stands after the previous child).
- Letting a child plan quietly expand scope into the next workstream.
- Treating master-plan approval as execution approval.
- Deleting or overwriting archived plans to "clean up".

## Example shape

Master plan: "3-pane workbench with target CRUD".
Children: P0 foundations (storage abstraction) → P1 CRUD backend →
P2 layout → P3 workflow actions → P4 gap analysis → P5 docs → P6 verify.
Each child: ~5–8 steps, its own baseline, its own confirmation dialog.