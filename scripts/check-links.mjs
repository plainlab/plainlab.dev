#!/usr/bin/env node
// Checks docs/ (run `npm run build` first):
//  - every internal href/src/action resolves to a file in docs/ (or to a Pages Function for /api/...),
//  - every #fragment exists on the target page,
//  - sitemap.xml lists exactly the indexable pages, and each URL exists,
//  - robots.txt points to the sitemap,
//  - every https://app.plainlab.dev/ link (Start free, Sign in) is a page in apps/app/public, and a
//    #/route on it is one that app's app.js handles. For the launcher's /?next=<path>, <path> is checked
//    the same way.
// `--external` also requests every external link once (GET, follows redirects) and reports failures.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docs = path.join(root, "docs");
const SITE = "https://plainlab.dev";
const problems = [];

const files = (function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
})(docs);
const pages = files.filter((f) => f.endsWith(".html"));
const routeOf = (f) => "/" + path.relative(docs, f).split(path.sep).join("/").replace(/index\.html$/, "");
const html = new Map(pages.map((f) => [routeOf(f), fs.readFileSync(f, "utf8")]));
const ids = new Map([...html].map(([r, h]) => [r, new Set([...h.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]));

function resolve(p) {
  const clean = decodeURIComponent(p);
  const f = path.join(docs, clean);
  if (clean.endsWith("/")) return fs.existsSync(path.join(f, "index.html")) ? clean : null;
  if (fs.existsSync(f) && fs.statSync(f).isFile()) return clean;
  return null;
}

const APP = "https://app.plainlab.dev";
const appPublic = path.join(root, "apps/app/public");
let appLinks = 0;
function checkAppLink(route, url) {
  appLinks++;
  const [beforeFrag, frag] = url.slice(APP.length).split("#");
  const [pathPart, query] = beforeFrag.split("?");
  const p = pathPart || "/";
  if (query) {
    // The launcher's ?next= (sign in, then go there): the launcher must exist, and next must be an app link too.
    const next = new URLSearchParams(query).get("next");
    if (p !== "/" || !next) return problems.push(`${route}: ${url}: only the launcher (/) takes a query, and only ?next=`);
    if (!next.startsWith("/") || next.startsWith("//")) return problems.push(`${route}: ${url}: next must be a path on app.plainlab.dev`);
    if (!fs.existsSync(path.join(appPublic, "index.html"))) return problems.push(`${route}: ${url} has no launcher (apps/app/public/index.html)`);
    appLinks--;
    return checkAppLink(route, APP + next + (frag ? `#${frag}` : ""));
  }
  const file = p.endsWith("/") ? path.join(appPublic, p, "index.html") : path.join(appPublic, p + ".html");
  if (!fs.existsSync(file)) return problems.push(`${route}: ${url} has no app page (${path.relative(root, file)})`);
  if (!frag) return;
  if (!frag.startsWith("/")) return problems.push(`${route}: ${url}: app links use #/route`);
  const js = path.join(path.dirname(file), "app.js");
  if (!fs.existsSync(js) || !fs.readFileSync(js, "utf8").includes(`"#${frag}"`)) problems.push(`${route}: ${url}: route #${frag} not found in ${path.relative(root, js)}`);
}

const external = new Set();
let internal = 0;
for (const [route, h] of html) {
  for (const m of h.matchAll(/\s(href|src|action)="([^"]*)"/g)) {
    const url = m[2].replace(/&amp;/g, "&");
    if (/^mailto:/.test(url)) continue;
    if (/^https?:\/\//.test(url)) {
      if (url.startsWith(SITE)) continue; // canonical and og:url, checked via the sitemap
      if (url === APP || url.startsWith(APP + "/")) checkAppLink(route, url);
      external.add(url);
      continue;
    }
    internal++;
    const [pathPart, frag] = url.split("#");
    const target = pathPart === "" ? route : pathPart.split("?")[0];
    if (!target.startsWith("/")) { problems.push(`${route}: relative link ${url}`); continue; }
    if (target.startsWith("/api/")) {
      const fn = path.join(root, "functions", target.replace(/\/$/, "") + ".ts");
      if (!fs.existsSync(fn)) problems.push(`${route}: ${url} has no function at ${path.relative(root, fn)}`);
      continue;
    }
    const found = resolve(target);
    if (!found) { problems.push(`${route}: broken link ${url}`); continue; }
    if (frag && !(ids.get(found) ?? new Set()).has(frag)) problems.push(`${route}: missing anchor ${url}`);
  }
}

// Sitemap and robots
const sitemap = fs.readFileSync(path.join(docs, "sitemap.xml"), "utf8");
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const indexable = [...html].filter(([r, h]) => r !== "/404.html" && !/<meta name="robots" content="noindex">/.test(h)).map(([r]) => r).sort();
const listed = locs.map((l) => l.replace(SITE, "")).sort();
for (const r of indexable) if (!listed.includes(r)) problems.push(`sitemap.xml: missing ${r}`);
for (const r of listed) if (!html.has(r)) problems.push(`sitemap.xml: ${r} does not exist`);
for (const r of listed) if (!indexable.includes(r)) problems.push(`sitemap.xml: ${r} is noindex`);
for (const [r, h] of html) {
  const canon = h.match(/<link rel="canonical" href="([^"]+)">/)?.[1];
  if (canon !== SITE + r) problems.push(`${r}: canonical is ${canon}`);
}
if (!fs.readFileSync(path.join(docs, "robots.txt"), "utf8").includes(`Sitemap: ${SITE}/sitemap.xml`)) problems.push("robots.txt: no Sitemap line");

let externalReport = `${external.size} external links (not requested; run with --external)`;
if (process.argv.includes("--external")) {
  const bad = [];
  for (const url of [...external].sort()) {
    try {
      const r = await fetch(url, { redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (link check)" }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) bad.push(`${r.status} ${url}`);
    } catch (e) {
      bad.push(`ERR ${url} (${e.cause?.code ?? e.name})`);
    }
  }
  externalReport = `${external.size} external links requested, ${bad.length} failed${bad.length ? ":\n  " + bad.join("\n  ") : ""}`;
}

console.log(`Checked ${pages.length} pages, ${internal} internal links and anchors, ${appLinks} app.plainlab.dev links; sitemap lists ${locs.length} of ${indexable.length} indexable pages.`);
console.log(externalReport);
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log("No broken internal links or anchors.");
