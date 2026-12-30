---
name: e2e-smoke
description: Prove user flows work in a real headless browser, not just via API tests. Load after UI or CRUD changes to drive the actual app (click tabs, open runbooks, submit forms, CRUD round-trip) with Playwright against a throwaway server and temp data dir.
---

# Skill: E2E Smoke (real browser, real flows)

API tests prove endpoints; they do not prove the user can do the
thing. This skill drives the actual UI in a headless browser and
checks the flows end to end.

## 1. No extension needed — Playwright via bash

Pi has no built-in browser tool, and none is needed: Playwright runs
as a Node script via `bash` (same prerequisite as `visual-verifier`:
ask before installing Chromium). An extension exposing browser tools
natively would be nicer, but only worth building later — the bash
route works today and keeps the harness untouched.

## 2. Isolation rules (non-negotiable)

- Start the server yourself on a **free port** with a **temp data
  dir** (e.g. `python3 server.py --port 0` is not usable from the
  shell; use a fixed free port and `--data-dir /tmp/...` or the
  project's equivalent). Check `ss -tlnp` first; kill only the PID
  you started.
- **Never run write flows against real data** (`~/.killchain` or a
  production database). CRUD round-trips happen only in the temp dir.
- Seed minimal fixtures (one target with two surfaces) so flows are
  deterministic; clean up the temp dir and server afterwards.

## 3. Flow script pattern

Write a small throwaway Node script (in `/tmp`, not committed) using
the same `playwright` install as `visual-verifier`:

```js
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto("http://127.0.0.1:<port>/", { waitUntil: "networkidle" });
// click a project, open a surface tab, open a workflow, submit the form...
await page.screenshot({ path: "/tmp/e2e-result.png" });
await browser.close();
```

Cover the flows the change claims to support — e.g. select target →
select surface → open workflow → submit update form → verify the
change appears after refresh. Assert on visible text/DOM, not only on
HTTP status.

## 4. Reporting

Report each flow as pass/fail with the screenshot path. A flow that
"should work" because the API test passed is **not** verified. If the
browser cannot be started (missing Chromium), say so explicitly and
fall back to `visual-verifier` screenshots — never claim e2e coverage
you did not run.