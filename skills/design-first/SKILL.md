---
name: design-first
description: "Design a UI before writing any UI code: wireframe/mockup, design tokens, and visual acceptance criteria. Load whenever a task adds or restructures UI (new views, layout changes, forms, panels) — before touching index.html, app.js, or any stylesheet."
---

# Skill: Design First (mockup before code)

A layout verified by `curl` and grep is a claim, not a result. UI work
starts with a picture of the target, not with code. No UI file is
edited until this skill's checklist is done.

## 1. Wireframe first

Produce a wireframe before coding — ASCII in chat, or a static
`mockup.html` in `.pi/` (never in `web/`). It must show, for every
viewport in scope:

- The exact panes/regions and their order (what is left, center, right).
- What lives in each region: lists, tabs, forms, actions, empty states.
- The primary action per region and its position.
- What happens on narrow viewports (stack, collapse, hide — decide now).

If the user has not approved the wireframe, show it and wait. Do not
"build it and see".

## 2. Design tokens

Before styling, fix the tokens the UI will use, from the existing
stylesheet if one exists (`:root` variables, spacing, type scale,
colors, radii). Record them in the plan or a short note. New
components reuse tokens; they do not invent one-off values.

## 3. Visual acceptance criteria

Write acceptance criteria that can only be verified by looking:

- "At 1280×800 the right rail fits without horizontal scroll."
- "One click from the surface list to the runbook."
- "Empty state explains what to do next, not just 'nothing here'."

These go into the plan's Acceptance Criteria section. "File exists",
"tests pass", and `curl` 200 are **not** UI acceptance criteria.

## 4. Anti-patterns (from real failures)

- Shipping a "rail" made of bare headings and lists because the layout
  was never pictured.
- Verifying a layout with `node --check` and `grep` only.
- Adding a "mark started" state that forgets on reload — persistence
  decisions belong in the design, not as an afterthought.
- One more pane added without deciding what it replaces or collapses.

## 5. Handoff to verification

After building, verify with the `visual-verifier` skill (screenshots)
and `e2e-smoke` (real interactions). If a screenshot shows the design
was not met, fix the UI — do not relax the acceptance criteria to
match what was built.