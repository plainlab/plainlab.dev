#!/usr/bin/env node
// Builds docs/, the deployable static site, from src/. No dependencies.
//
//   src/pages/<path>/index.html  page bodies; each starts with <!--meta {"title": ..., "description": ...}-->
//   src/pages/404.html           the not-found page
//   src/static/                  copied as is (assets, favicon, _headers, _redirects, .nojekyll)
//   src/data/rra-regions.json    the GOV.UK region table, rendered where a page has <!--@rra-regions-->
//   src/data/products.json       every product: home page cards and rows (<!--@products {"status": ...}-->),
//                                404 links (<!--@product-links-->), hidden/retired pages and _redirects (scripts/products.mjs)
//   CNAME                        copied to docs/CNAME
//
// Optional meta "styles" and "scripts" list extra files under assets/ for that page only (scripts load
// as ES modules). The CBAM calculator's modules are built into assets/cbam/ (scripts/cbam-assets.mjs).
// Each page body is wrapped in one layout (head with canonical and Open Graph tags, header, footer).
// <!--@waitlist {"project": ..., "heading": ..., "intro": ...}--> in a page becomes the waitlist form.
// <!--@start-free {"product": ...}--> becomes that app's Start free and Sign in buttons; with "section": true,
// the band with its free plan and prices (scripts/products.mjs, startFreeHtml).
// Then sitemap.xml (every indexable page) and robots.txt are written.
// The build fails on: missing meta, duplicate titles or descriptions, not exactly one <h1>,
// inline style attributes, inline or third-party scripts, and unknown directives.
//
// {{PUBLISH_DATE}} becomes the build date in the UK ("4 December 2026"), or PUBLISH_DATE=YYYY-MM-DD
// when set (to rebuild an exact copy). Any other {{PLACEHOLDER}} left in a page fails the build.
//
// Usage: npm run build    (SITE_URL=... overrides https://plainlab.dev)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { buildCbamAssets } from "./cbam-assets.mjs";
import { hiddenPrefixes, listed, loadProducts, productLinks, productsHtml, redirectLines, retiredPrefixes, startFreeHtml, validateProducts } from "./products.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE_URL = (process.env.SITE_URL ?? "https://plainlab.dev").replace(/\/$/, "");
const out = path.join(root, "docs");
// Short content hash appended to asset URLs so browsers fetch a fresh copy after each change. It hashes
// the built file in docs/assets, so generated files (assets/cbam/) are versioned too.
const assetVersion = (name) => crypto.createHash("sha256").update(fs.readFileSync(path.join(out, "assets", name))).digest("hex").slice(0, 8);
const pagesDir = path.join(root, "src/pages");

// Must match PROJECTS in server/waitlist.ts (tests/build.test.ts checks this).
export const WAITLISTS = {
  rra: "the RRA Register Tracker",
  councils: "council licensing pages",
  "short-lets-england": "the England short-let register",
  "short-lets-scotland": "Scotland short-let licence renewals",
  cbam: "the UK CBAM threshold tracker",
  "cbam-vault": "the PlainLab CBAM records vault",
};

/** The publish date for {{PUBLISH_DATE}}: PUBLISH_DATE (YYYY-MM-DD) if set, else today in London. */
export function publishDate(env = process.env, now = new Date()) {
  const set = env.PUBLISH_DATE?.trim();
  if (set) {
    const d = new Date(`${set}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(set) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== set)
      throw new Error(`PUBLISH_DATE must be YYYY-MM-DD, got "${set}"`);
    return longDate(set);
  }
  return now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
}
let PUBLISH = "";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const longDate = (iso) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function regionsHtml() {
  const data = JSON.parse(fs.readFileSync(path.join(root, "src/data/rra-regions.json"), "utf8"));
  if (data.regions.length !== 9) throw new Error(`rra-regions.json: expected 9 regions, found ${data.regions.length}`);
  const s = data.source;
  const rows = data.regions
    .map(([region, start, end]) => `<tr><th scope="row">${esc(region)}</th><td>${esc(start)}</td><td>${esc(end)}</td></tr>`)
    .join("\n");
  return `<div class="scroll" role="region" aria-labelledby="regions-caption" tabindex="0">
<table>
<caption id="regions-caption">Registration periods by region, England</caption>
<thead><tr><th scope="col">Region</th><th scope="col">Opens</th><th scope="col">Closes (before midnight)</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</div>
<p class="src">Source: ${esc(s.publisher)}, <a href="${esc(s.url)}" rel="noopener">${esc(s.title)}</a> (${esc(s.pageDate[0].toLowerCase() + s.pageDate.slice(1))}), “Table: region registration periods”. Checked ${longDate(s.checked)}. Dates can change, so confirm on GOV.UK.</p>`;
}

function waitlistHtml(o) {
  const what = WAITLISTS[o.project];
  if (!what) throw new Error(`Unknown waitlist project: ${o.project}`);
  const detail = o.detail
    ? `
      <div class="field">
        <label for="wl-detail">${esc(o.detail)} <span class="opt">(optional)</span></label>
        <input type="text" id="wl-detail" name="detail" maxlength="200" autocomplete="off">
      </div>`
    : "";
  return `<section class="band${o.plain ? "" : " band-alt"}" id="waitlist" aria-labelledby="waitlist-title">
  <div class="wrap signup">
    <div>
      <p class="kicker">${esc(o.kicker ?? "Early access waitlist")}</p>
      <h2 id="waitlist-title">${esc(o.heading)}</h2>
      <p class="lede">${esc(o.intro)}</p>
      <p class="small">We only use your details to email you about ${esc(what)}. Unsubscribe at any time. See the <a href="/privacy/#waitlist">privacy notice</a>.</p>
    </div>
    <form class="form js-waitlist" method="post" action="/api/waitlist" aria-labelledby="waitlist-title">
      <input type="hidden" name="project" value="${esc(o.project)}">
      <p class="status bad nojs-msg" id="waitlist-invalid" tabindex="-1">Your details weren't sent. Please enter a valid email address and tick the consent box, then try again.</p>
      <p class="status bad nojs-msg" id="waitlist-rate" tabindex="-1">Too many sign-ups from your connection. Please wait 10 minutes and try again.</p>
      <div class="field">
        <label for="wl-email">Email</label>
        <input type="email" id="wl-email" name="email" autocomplete="email" required maxlength="254">
      </div>
      <div class="field">
        <label for="wl-name">Name <span class="opt">(optional)</span></label>
        <input type="text" id="wl-name" name="name" autocomplete="name" maxlength="100">
      </div>
      <div class="field">
        <label for="wl-company">${esc(o.company ?? "Company")} <span class="opt">(optional)</span></label>
        <input type="text" id="wl-company" name="company" autocomplete="organization" maxlength="150">
      </div>${detail}
      <div class="hp" aria-hidden="true"><label for="wl-website">Leave this empty</label><input type="text" id="wl-website" name="website" tabindex="-1" autocomplete="off"></div>
      <div class="check">
        <input type="checkbox" id="wl-consent" name="consent" value="yes" required>
        <label for="wl-consent">Email me about ${esc(what)}: launch news and early access. I can unsubscribe at any time, and I've read the <a href="/privacy/#waitlist">privacy notice</a>.</label>
      </div>
      <button type="submit" class="btn">${esc(o.button ?? "Join the waitlist")}</button>
      <div class="status" role="status" aria-live="polite" hidden></div>
    </form>
  </div>
</section>`;
}

// Studio-level navigation: the product list itself lives on the home page, so the header stays the same
// however many products there are.
const NAV = [
  ["/#products", "Products"],
  ["/#experiments", "Experiments"],
  ["https://app.plainlab.dev/", "Sign in"],
];

// The footer stays at five links; each tool's page is reached from the home page's lists (and the sitemap).
export const FOOTER = [
  ["/#products", "Products"],
  ["/#experiments", "Experiments"],
  ["/privacy/", "Privacy"],
  ["/terms/", "Terms"],
  ["mailto:hi@plainlab.dev", "Contact"],
];

let PRODUCTS = [];

// The nav links are sections of the home page, so no nav item is ever the current page. Inside an
// experiment's pages, "Experiments" is the current section: aria-current="true" (not "page") says so.
export function navCurrent(href, route) {
  if (href !== "/#experiments") return "";
  const inExperiment = listed(PRODUCTS, "experiment").some((p) => p.url.startsWith("/") && route.startsWith(p.url));
  return inExperiment ? ' aria-current="true"' : "";
}

function layout(meta, body, route) {
  const url = SITE_URL + route;
  const nav = NAV.map(([href, label]) => `<li><a href="${href}"${navCurrent(href, route)}${href.startsWith("https://") ? ' class="nav-signin"' : ""}>${label}</a></li>`).join("");
  const crumbs = meta.crumbs
    ? `<nav class="crumbs wrap" aria-label="Breadcrumb"><ol>${meta.crumbs
        .map(([label, href], i, all) => (i === all.length - 1 ? `<li><span aria-current="page">${esc(label)}</span></li>` : `<li><a href="${href}">${esc(label)}</a></li>`))
        .join("")}</ol></nav>\n`
    : "";
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#ffffff">
<title>${esc(meta.title)}</title>
<meta name="description" content="${esc(meta.description)}">
${meta.noindex ? '<meta name="robots" content="noindex">\n' : ""}<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="PlainLab">
<meta property="og:locale" content="en_GB">
<meta property="og:title" content="${esc(meta.title)}">
<meta property="og:description" content="${esc(meta.description)}">
<meta property="og:url" content="${url}">
<meta name="twitter:card" content="summary">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/assets/fonts/outfit-latin-wght.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/plainlab-ui.css?v=${assetVersion("plainlab-ui.css")}">
<link rel="stylesheet" href="/assets/site.css?v=${assetVersion("site.css")}">
${(meta.styles ?? []).map((f) => `<link rel="stylesheet" href="/assets/${f}?v=${assetVersion(f)}">\n`).join("")}<script src="/assets/forms.js?v=${assetVersion("forms.js")}" defer></script>
${(meta.scripts ?? []).map((f) => `<script type="module" src="/assets/${f}?v=${assetVersion(f)}"></script>\n`).join("")}</head>
<body>
<a class="skip" href="#main">Skip to main content</a>
<header class="top">
  <div class="wrap">
    <a class="logo" href="/"><img class="logo-mark" src="/favicon.svg" width="24" height="24" alt=""><span class="wordmark" translate="no">Plain<span class="wordmark-lab">Lab</span></span></a>
    <nav class="nav" aria-label="Main"><ul>${nav}</ul></nav>
  </div>
</header>
${crumbs}<main id="main">
${body.trim()}
</main>
<footer class="foot">
  <div class="wrap">
    <p><span class="wordmark" translate="no">Plain<span class="wordmark-lab">Lab</span></span> is an independent studio building small, focused software tools.</p>
    <ul>
      ${FOOTER.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join("\n      ")}
    </ul>
    <p>Our UK tools give general information, not legal or tax advice, and are not affiliated with GOV.UK, HMRC or any council. This site uses no cookies or trackers.</p>
  </div>
</footer>
</body>
</html>
`;
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".html") ? [path.join(dir, e.name)] : []);
}

function routeFor(file) {
  const rel = path.relative(pagesDir, file).split(path.sep).join("/");
  if (rel === "404.html") return "/404.html";
  if (!rel.endsWith("index.html")) throw new Error(`${rel}: pages must be <folder>/index.html or 404.html`);
  return "/" + rel.slice(0, -"index.html".length);
}

function render(file, hidden = []) {
  const name = path.relative(root, file);
  const src = fs.readFileSync(file, "utf8");
  const m = src.match(/^\s*<!--meta\s+([\s\S]*?)-->/);
  if (!m) throw new Error(`${name}: missing <!--meta {...}--> header`);
  const meta = JSON.parse(m[1]);
  const route = routeFor(file);
  if (hidden.some((prefix) => route.startsWith(prefix))) meta.noindex = true;
  for (const k of ["title", "description"]) if (!meta[k]) throw new Error(`${name}: meta.${k} is required`);
  let body = src
    .slice(m[0].length)
    .replace(/<!--@waitlist\s+([\s\S]*?)-->/g, (_, j) => waitlistHtml(JSON.parse(j)))
    .replace(/<!--@rra-regions-->/g, () => regionsHtml())
    .replace(/<!--@products\s+([\s\S]*?)-->/g, (_, j) => productsHtml(PRODUCTS, JSON.parse(j)))
    .replace(/<!--@start-free\s+([\s\S]*?)-->/g, (_, j) => startFreeHtml(PRODUCTS, JSON.parse(j)))
    .replace(/<!--@product-links-->/g, () => productLinks(PRODUCTS).join("\n      "))
    .replaceAll("{{PUBLISH_DATE}}", PUBLISH);
  const left = [...new Set(body.match(/\{\{[A-Z_]+\}\}/g) ?? [])];
  if (left.length) throw new Error(`${name}: placeholder ${left.join(", ")} left in the page`);
  const unknown = body.match(/<!--@[\w-]+/);
  if (unknown) throw new Error(`${name}: unknown directive ${unknown[0]}`);
  const html = layout(meta, body, route);
  if (/\sstyle=/.test(html)) throw new Error(`${name}: inline style attribute (blocked by the CSP); use a class`);
  if (/<script(?![^>]*\ssrc="\/)/.test(html)) throw new Error(`${name}: inline or third-party <script>`);
  const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1 !== 1) throw new Error(`${name}: ${h1} <h1> elements, expected 1`);
  return { route, meta, html };
}

export function build() {
  PUBLISH = publishDate();
  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(path.join(root, "src/static"), out, { recursive: true });
  fs.copyFileSync(path.join(root, "CNAME"), path.join(out, "CNAME"));
  buildCbamAssets(root, out);

  PRODUCTS = validateProducts(loadProducts(root), { staticDir: path.join(root, "src/static") });
  const retired = retiredPrefixes(PRODUCTS);
  const hidden = hiddenPrefixes(PRODUCTS);
  const pages = walk(pagesDir)
    .filter((f) => !retired.some((prefix) => routeFor(f).startsWith(prefix)))
    .map((f) => render(f, hidden))
    .sort((a, b) => a.route.localeCompare(b.route));
  validateProducts(PRODUCTS, { routes: pages.map((p) => p.route) });
  for (const key of ["title", "description"]) {
    const seen = new Map();
    for (const p of pages) {
      if (seen.has(p.meta[key])) throw new Error(`Duplicate ${key} on ${p.route} and ${seen.get(p.meta[key])}`);
      seen.set(p.meta[key], p.route);
    }
  }
  for (const p of pages) {
    const dest = p.route === "/404.html" ? path.join(out, "404.html") : path.join(out, p.route, "index.html");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, p.html);
  }

  const redirects = redirectLines(PRODUCTS);
  if (redirects.length) fs.appendFileSync(path.join(out, "_redirects"), `\n# Retired products (src/data/products.json)\n${redirects.join("\n")}\n`);

  const indexable = pages.filter((p) => !p.meta.noindex);
  fs.writeFileSync(
    path.join(out, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${indexable
      .map((p) => `  <url><loc>${SITE_URL}${p.route}</loc></url>`)
      .join("\n")}\n</urlset>\n`,
  );
  fs.writeFileSync(path.join(out, "robots.txt"), `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  return { pages, indexable };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { pages, indexable } = build();
  console.log(`Built docs/ for ${SITE_URL}: ${pages.length} pages, ${indexable.length} in sitemap.xml, publish date ${PUBLISH}`);
}
