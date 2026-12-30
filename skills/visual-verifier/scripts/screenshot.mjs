// Headless screenshot helper for the visual-verifier skill.
// Usage: node screenshot.mjs <url> <output.png> [width] [height] [waitMs]
// Requires: playwright + chromium installed (see SKILL.md prerequisite).
import { createRequire } from "node:module";
const require = createRequire("/home/julian/.pi/agent/skills/visual-verifier/tools/package.json");
const { chromium } = require("playwright");

const [url, out, width = "1280", height = "800", waitMs = "1200"] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node screenshot.mjs <url> <output.png> [width] [height] [waitMs]");
  process.exit(2);
}
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: Number(width), height: Number(height) } });
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForTimeout(Number(waitMs));
await page.screenshot({ path: out, fullPage: false });
await browser.close();
console.log(`wrote ${out} (${width}x${height})`);