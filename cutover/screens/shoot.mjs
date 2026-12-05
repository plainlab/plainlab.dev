// Usage: node shoot.mjs <outDir> <name>=<url> ...   Full-page screenshots at 360px and 1280px; reports sideways scrolling.
import { createRequire } from "node:module";
const require = createRequire("/Users/manhtai/Projects/plaintake/studio/dist/stage/app/package.json");
const { chromium } = require("playwright-core");
const [outDir, ...targets] = process.argv.slice(2);
const browser = await chromium.launch();
let bad = 0;
for (const t of targets) {
  const [name, url] = t.split(/=(.*)/s);
  for (const width of [360, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const res = await page.goto(url, { waitUntil: "networkidle" });
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    const file = `${outDir}/${name}-${width}.png`;
    await page.screenshot({ path: file, fullPage: true });
    const over = sw > width;
    if (over) bad++;
    console.log(`${name} @${width}: HTTP ${res.status()} scrollWidth ${sw} ${over ? "SIDEWAYS SCROLL" : "ok"} -> ${file}`);
    await page.close();
  }
}
await browser.close();
process.exit(bad ? 1 : 0);
