---
name: visual-verifier
description: Verify UI visually with headless-browser screenshots instead of grep/curl. Load after any UI change (index.html, app.js, stylesheets) to screenshot the running app at multiple viewports, read the images, and check layout, overflow, hierarchy, and empty states against the design-first mockup.
---

# Skill: Visual Verifier (screenshots, not grep)

A UI change is verified only when it has been *seen*. `node --check`,
`curl`, and grep prove the server responds — they say nothing about
whether the layout works. This skill makes looking mandatory.

## 1. Prerequisite: Playwright + Chromium (one-time, ask first)

There is no browser automation on most of these machines (Firefox is
often a snap stub; no Chromium by default). Before installing anything:

1. Check: `node --version`, `npx playwright --version`,
   `ls ~/.cache/ms-playwright`.
2. If Playwright/Chromium are missing, **STOP and ask the user** before
   installing (~150 MB): `npm i playwright` in a dedicated tools dir
   (e.g. `~/.pi/agent/skills/visual-verifier/tools/`) and
   `npx playwright install chromium`. Never install silently.

## 2. No-vision fallback (when the model cannot read images)

If `read` on a screenshot returns "model does not support images", you
**cannot claim visual verification**. Instead:

1. Run the DOM audit: `node <skill>/scripts/audit.mjs <url> [--viewport WxH]`
   It checks horizontal overflow (document + every major pane),
   presence of expected regions, and reports PASS/FAIL per check.
2. Still take the screenshots (they go to the human reviewer) and list
   their paths in the final answer.
3. State explicitly: "layout verified programmatically (overflow/regions),
   aesthetics need a human look — see screenshots".

Never substitute `grep`/`curl` for this. The audit is the floor, not the ceiling.

## 3. Screenshot protocol

Use `scripts/screenshot.mjs` (this skill's directory) via `bash`:

```bash
node ~/.pi/agent/skills/visual-verifier/scripts/screenshot.mjs \
  http://127.0.0.1:8111 /tmp/ui-desktop.png 1280 800
node ~/.pi/agent/skills/visual-verifier/scripts/screenshot.mjs \
  http://127.0.0.1:8111 /tmp/ui-narrow.png 900 800
node ~/.pi/agent/skills/visual-verifier/scripts/screenshot.mjs \
  http://127.0.0.1:8111 /tmp/ui-mobile.png 390 844
```

Rules:

- Start the real server first (`python3 server.py` or the project's
  dev command) on a port known free; check `ss -tlnp` before starting
  and kill only the PID you started. Never screenshot a stale server.
- Take screenshots of the states that matter: default view, selected
  item, empty state, and the narrow viewport.
- **Read every screenshot with the `read` tool** (images are sent as
  vision attachments). Do not claim success from file existence or
  exit code alone.

## 4. What to check (images when available, audit output otherwise)

- No horizontal overflow, clipped text, or overlapping regions.
- The design-first wireframe's regions are all present and in order.
- Primary actions are visible without scrolling on desktop.
- Empty states explain what to do next.
- Text is legible: contrast, truncation, and wrapping look deliberate.
- The narrow/mobile shot stacks instead of squeezing.

## 5. Reporting

State explicitly which viewports were screenshotted and what each
showed. If a screenshot fails a visual criterion, fix the UI and
re-screenshot — never relax the criterion to match the build. Attach
the screenshot paths in the final answer.