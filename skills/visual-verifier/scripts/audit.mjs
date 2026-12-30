// DOM layout audit for the visual-verifier skill (no-vision fallback).
// Usage: node audit.mjs <url> [WxH]  (default 1280x800)
// Checks: horizontal overflow (document + panes), region presence/widths,
// expected elements. Prints PASS/FAIL per check; exit 1 on any FAIL.
import { chromium } from "playwright";

const url = process.argv[2];
const [W, H] = (process.argv[3] || "1280x800").split("x").map(Number);
if (!url) {
  console.error("usage: node audit.mjs <url> [WxH]");
  process.exit(2);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForTimeout(500);

let fails = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) fails++;
};

const data = await page.evaluate(() => {
  const doc = document.documentElement;
  const pane = (sel) => {
    const e = document.querySelector(sel);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return {
      w: Math.round(r.width),
      h: Math.round(r.height),
      overflow: e.scrollWidth - e.clientWidth,
    };
  };
  const text = (sel) => document.querySelector(sel)?.textContent?.trim() || "";
  return {
    docScrollW: doc.scrollWidth,
    innerW: window.innerWidth,
    bodyOverflow: document.body.scrollWidth - doc.clientWidth,
    panes: {
      nav: pane("#nav"),
      main: pane("#main"),
      rail: pane("#info-rail"),
    },
    header: !!document.querySelector("#view-targets"),
    navProjects: document.querySelectorAll("#nav .target-item").length,
    surfaceTabs: document.querySelectorAll("#surface-tabs .tab").length,
    phaseTabs: document.querySelectorAll("#phase-tabs .tab").length,
    findingCards: document.querySelectorAll("#phase-content .finding").length,
    railTabs: [...document.querySelectorAll("#rail-tabs .rail-tab")].map(
      (b) => `${b.dataset.tab}:${b.textContent.trim()}`
    ),
    activeRailTab: document.querySelector("#rail-tabs .rail-tab.active")?.dataset.tab || null,
    gapsRows: document.querySelectorAll("#rail-gaps .gap-row").length,
    workflowRows: document.querySelectorAll("#rail-workflows .workflow-row").length,
  };
});

check("no document horizontal overflow", data.bodyOverflow <= 1 && data.docScrollW <= data.innerW + 1,
  `scrollW=${data.docScrollW} innerW=${data.innerW} bodyOverflow=${data.bodyOverflow}`);
check("no pane horizontal overflow",
  Object.values(data.panes).every((p) => p && p.overflow <= 1),
  JSON.stringify(Object.fromEntries(Object.entries(data.panes).map(([k, v]) => [k, v?.overflow]))));

if (W >= 1100) {
  check("three panes present", !!(data.panes.nav && data.panes.main && data.panes.rail),
    JSON.stringify(data.panes));
  check("nav width 220–300px", !!data.panes.nav && data.panes.nav.w >= 220 && data.panes.nav.w <= 300,
    `w=${data.panes.nav?.w}`);
  check("rail width 300–400px", !!data.panes.rail && data.panes.rail.w >= 300 && data.panes.rail.w <= 400,
    `w=${data.panes.rail?.w}`);
  check("main width > 500px", !!data.panes.main && data.panes.main.w > 500,
    `w=${data.panes.main?.w}`);
  check("header has view buttons", data.header);
  if (data.navProjects > 0) {
    check("surface tabs rendered", data.surfaceTabs > 0, `n=${data.surfaceTabs}`);
    check("phase steps rendered", data.phaseTabs === 4, `n=${data.phaseTabs}`);
    check("rail tabs (3) rendered", data.railTabs.length === 3, data.railTabs.join(" | "));
    check("default rail tab = next", data.activeRailTab === "next", data.activeRailTab);
  }
} else {
  check("narrow: rail stacks below main", !!data.panes.rail && data.panes.main,
    `rail.w=${data.panes.rail?.w} main.w=${data.panes.main?.w}`);
}

await browser.close();
console.log(fails ? `\n${fails} check(s) FAILED` : "all checks passed");
process.exit(fails ? 1 : 0);