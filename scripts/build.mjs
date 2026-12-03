#!/usr/bin/env node
// Builds docs/, the deployable static site, from src/. No dependencies.
//
//   src/pages/<path>/index.html  page bodies; each starts with <!--meta {"title": ..., "description": ...}-->
//   src/pages/404.html           the not-found page
//   src/static/                  copied as is (assets, favicon, _headers, _redirects, .nojekyll)
//   src/data/rra-regions.json    the GOV.UK region table, rendered where a page has <!--@rra-regions-->
//   CNAME                        copied to docs/CNAME
//
// Each page body is wrapped in one layout (head with canonical and Open Graph tags, header, footer).
// <!--@waitlist {"project": ..., "heading": ..., "intro": ...}--> in a page becomes the waitlist form.
// Then sitemap.xml (every indexable page) and robots.txt are written.
// The build fails on: missing meta, duplicate titles or descriptions, not exactly one <h1>,
// inline style attributes, inline or third-party scripts, and unknown directives.
//
// Usage: npm run build    (SITE_URL=... overrides https://plainlab.dev)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE_URL = (process.env.SITE_URL ?? "https://plainlab.dev").replace(/\/$/, "");
const out = path.join(root, "docs");
const pagesDir = path.join(root, "src/pages");

// Must match PROJECTS in server/waitlist.ts (tests/build.test.ts checks this).
export const WAITLISTS = {
  rra: "the RRA Register Tracker",
  councils: "council licensing pages",
  "short-lets-england": "the England short-let register",
  "short-lets-scotland": "Scotland short-let licence renewals",
  cbam: "the UK CBAM threshold tracker",
};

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
        <input type="text" id="wl-detail" name="detail" maxlength="200">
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

const NAV = [
  ["rra", "/rra/", "Renters' Rights Act"],
  ["short-lets", "/short-lets/", "Short lets"],
  ["cbam", "/cbam/", "CBAM"],
];

function layout(meta, body, route) {
  const url = SITE_URL + route;
  const nav = NAV.map(([key, href, label]) => `<li><a href="${href}"${meta.nav === key ? ' aria-current="page"' : ""}>${label}</a></li>`).join("");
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
<link rel="stylesheet" href="/assets/site.css">
<script src="/assets/forms.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to main content</a>
<header class="top">
  <div class="wrap">
    <a class="logo" href="/"><span class="logo-dot" aria-hidden="true"></span>PlainLab</a>
    <nav class="nav" aria-label="Main"><ul>${nav}</ul></nav>
  </div>
</header>
${crumbs}<main id="main">
${body.trim()}
</main>
<footer class="foot">
  <div class="wrap">
    <p><strong>PlainLab</strong> is a small studio that builds plain tools for UK compliance deadlines.</p>
    <ul>
      <li><a href="/">Home</a></li>
      <li><a href="/rra/">RRA Register Tracker</a></li>
      <li><a href="/short-lets/">Short-let tracker</a></li>
      <li><a href="/cbam/">UK CBAM tracker</a></li>
      <li><a href="/privacy/">Privacy</a></li>
      <li><a href="/terms/">Terms</a></li>
      <li><a href="mailto:hi@plainlab.dev">hi@plainlab.dev</a></li>
    </ul>
    <p>General information, not legal or tax advice. Not affiliated with GOV.UK, HMRC or any council. No cookies, no trackers.</p>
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

function render(file) {
  const name = path.relative(root, file);
  const src = fs.readFileSync(file, "utf8");
  const m = src.match(/^\s*<!--meta\s+([\s\S]*?)-->/);
  if (!m) throw new Error(`${name}: missing <!--meta {...}--> header`);
  const meta = JSON.parse(m[1]);
  for (const k of ["title", "description"]) if (!meta[k]) throw new Error(`${name}: meta.${k} is required`);
  let body = src
    .slice(m[0].length)
    .replace(/<!--@waitlist\s+([\s\S]*?)-->/g, (_, j) => waitlistHtml(JSON.parse(j)))
    .replace(/<!--@rra-regions-->/g, () => regionsHtml());
  const unknown = body.match(/<!--@[\w-]+/);
  if (unknown) throw new Error(`${name}: unknown directive ${unknown[0]}`);
  const route = routeFor(file);
  const html = layout(meta, body, route);
  if (/\sstyle=/.test(html)) throw new Error(`${name}: inline style attribute (blocked by the CSP); use a class`);
  if (/<script(?![^>]*\ssrc="\/)/.test(html)) throw new Error(`${name}: inline or third-party <script>`);
  const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1 !== 1) throw new Error(`${name}: ${h1} <h1> elements, expected 1`);
  return { route, meta, html };
}

export function build() {
  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(path.join(root, "src/static"), out, { recursive: true });
  fs.copyFileSync(path.join(root, "CNAME"), path.join(out, "CNAME"));

  const pages = walk(pagesDir).map(render).sort((a, b) => a.route.localeCompare(b.route));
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
  for (const p of pages) {
    const left = [...new Set(p.html.match(/\{\{[A-Z_]+\}\}/g) ?? [])];
    if (left.length) console.log(`Placeholders on ${p.route}: ${left.join(", ")}`);
  }
  console.log(`Built docs/ for ${SITE_URL}: ${pages.length} pages, ${indexable.length} in sitemap.xml`);
}
