#!/usr/bin/env node
// End-to-end smoke test: serves docs/ with the real Pages Functions and a throwaway local D1
// (`wrangler pages dev` on a free port), checks every page and every waitlist path, then shuts the
// server down. Run `npm run build` first. Leaves nothing running and nothing in .wrangler/.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(root, "node_modules/.bin/wrangler");
const state = fs.mkdtempSync(path.join(os.tmpdir(), "plainlab-smoke-"));
const RATE_LIMIT = 12;
let failures = 0;
let passes = 0;
const ok = (cond, msg) => {
  if (cond) passes++;
  else { failures++; console.error(`FAIL ${msg}`); }
};

const port = await new Promise((res) => {
  const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); });
});
const BASE = `http://localhost:${port}`;

execFileSync(wrangler, ["d1", "migrations", "apply", "plainlab_site", "--local", "--persist-to", state], { cwd: root, stdio: "ignore" });
const server = spawn(
  wrangler,
  ["pages", "dev", "docs", "--port", String(port), "--persist-to", state, "--binding", `RATE_LIMIT=${RATE_LIMIT}`],
  { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"] },
);
let log = "";
server.stdout.on("data", (d) => (log += d));
server.stderr.on("data", (d) => (log += d));
const stop = () => { try { process.kill(-server.pid, "SIGTERM"); } catch {} };
process.on("exit", () => { stop(); fs.rmSync(state, { recursive: true, force: true }); });

async function ready() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + "/")).ok) return true; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const post = (body, { origin = BASE, type = "application/json", raw } = {}) =>
  fetch(`${BASE}/api/waitlist`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": type, ...(origin ? { origin } : {}) },
    body: raw ?? (type === "application/json" ? JSON.stringify(body) : new URLSearchParams(body).toString()),
  });

try {
  if (!(await ready())) throw new Error(`wrangler pages dev did not start:\n${log}`);

  // Pages
  const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
  const routes = [...sitemap.matchAll(/<loc>https:\/\/plainlab\.dev([^<]+)<\/loc>/g)].map((m) => m[1]);
  ok(routes.length === 10, `sitemap lists 10 pages (got ${routes.length})`);
  for (const r of [...routes, "/thanks/"]) {
    const res = await fetch(BASE + r);
    const html = await res.text();
    ok(res.status === 200, `${r} returns 200 (got ${res.status})`);
    ok(html.includes(`<link rel="canonical" href="https://plainlab.dev${r}">`), `${r} canonical`);
    ok((html.match(/<h1[\s>]/g) ?? []).length === 1, `${r} has one h1`);
    ok(/<meta property="og:title"/.test(html) && /<meta name="description"/.test(html), `${r} has description and OG tags`);
  }
  const home = await fetch(`${BASE}/`);
  ok((home.headers.get("content-security-policy") ?? "").includes("script-src 'self'"), "CSP header on /");
  const homeHtml = await home.text();
  const live = homeHtml.slice(homeHtml.indexOf('id="products"'), homeHtml.indexOf('id="experiments"'));
  const expStart = homeHtml.indexOf('id="experiments"');
  const experiments = homeHtml.slice(expStart, homeHtml.indexOf("</section>", expStart));
  ok((live.match(/<article class="feature"/g) ?? []).length === 2 && (live.match(/badge-live/g) ?? []).length === 2 && live.indexOf('href="https://mergram.com"') > 0 && live.indexOf('href="https://mergram.com"') < live.indexOf('href="https://glowingfables.com"') && live.includes(">Visit glowingfables.com</a>"), "home features Mergram then GlowingFables as Live, above Experiments");
  ok(['"/rra/"', '"/short-lets/"', '"/cbam/"'].every((u) => experiments.includes(u)) && !/glowingfables|mergram/i.test(experiments) && !experiments.includes("badge-live"), "home lists only the 3 UK tools under Experiments");
  ok((experiments.match(/<li class="row">/g) ?? []).length === 3 && (experiments.match(/class="row-for"/g) ?? []).length === 3 && !experiments.includes("Source:") && !experiments.includes('class="card'), "home Experiments is a compact list: 3 rows with market tags, no sources");
  ok(homeHtml.includes("Mergram and GlowingFables are our live products") && !homeHtml.includes("Mergram is our live product"), "home intro names both live products");
  ok(!/deadlines you can't afford|Two products that are live|UK tools<\/a>/.test(homeHtml) && homeHtml.includes("independent studio building small, focused software tools"), "home uses the neutral studio framing");
  const footLinks = [...homeHtml.slice(homeHtml.indexOf('<footer class="foot">')).matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => m[2]);
  ok(JSON.stringify(footLinks) === JSON.stringify(["Products", "Experiments", "Privacy", "Terms", "Contact"]), `footer has the 5 studio links (got ${footLinks.join(", ")})`);
  const rraHtml = await (await fetch(`${BASE}/rra/councils/`)).text();
  ok(/<nav class="nav"[^]*?<a href="\/#experiments" aria-current="true">Experiments<\/a>/.test(rraHtml) && !/<nav class="nav"[^]*?aria-current[^]*?<\/nav>/.test(homeHtml.slice(0, homeHtml.indexOf("</nav>") + 6)), "nav marks Experiments as current inside a tool's pages, and nothing on the home page");
  ok(/<nav class="nav"[\s\S]*?href="https:\/\/app\.plainlab\.dev\/"[^>]*>Sign in<\/a>/.test(homeHtml), "header has a Sign in link to app.plainlab.dev");
  ok(["/rra/", "/rra/councils/", "/rra/register-deadlines-by-region/", "/short-lets/", "/short-lets/scotland/", "/cbam/", "/cbam/calculator/"].every((r) => routes.includes(r)), "sitemap still lists every tool page");
  ok((await (await fetch(`${BASE}/assets/logos/mergram.svg`)).text()).includes("<svg"), "Mergram logo is served");
  const missing = await fetch(`${BASE}/no-such-page/`);
  ok(missing.status === 404 && (await missing.text()).includes("Page not found"), `unknown path gives the 404 page (got ${missing.status})`);
  ok((await (await fetch(`${BASE}/robots.txt`)).text()).includes("Sitemap: https://plainlab.dev/sitemap.xml"), "robots.txt points to the sitemap");
  ok((experiments.match(/Free to try/g) ?? []).length === 3 && !/waitlist/i.test(experiments), "home Experiments rows read Free to try");
  // Tool pages open their app: Start free to its sign-up page, Sign in to its sign-in page, the plan and prices,
  // and no waitlist form or wording. The councils page keeps its "alert me when my council's page is live" form.
  const APPS = {
    rra: ["https://app.plainlab.dev/?next=/rra/", "https://app.plainlab.dev/?next=/rra/", "£29/month for up to 150 properties"],
    "short-lets": ["https://app.plainlab.dev/?next=/short-lets/", "https://app.plainlab.dev/?next=/short-lets/", "£9/month or £79/year for up to 5 properties"],
    cbam: ["https://app.plainlab.dev/?next=/cbam/", "https://app.plainlab.dev/?next=/cbam/", "CBAM Records: £19/month"],
  };
  for (const [page, app] of [["/rra/", "rra"], ["/rra/register-deadlines-by-region/", "rra"], ["/short-lets/", "short-lets"], ["/short-lets/scotland/", "short-lets"], ["/cbam/", "cbam"]]) {
    const html = await (await fetch(BASE + page)).text();
    const main = html.slice(html.indexOf('<main id="main">'), html.indexOf("</main>"));
    const [signup, signin, price] = APPS[app];
    ok(main.includes(`<a class="btn" href="${signup}">Start free</a>`) && main.includes(`<a class="btn btn-line" href="${signin}">Sign in</a>`), `${page} has Start free (${signup}) and Sign in (${signin})`);
    ok(main.includes('id="start"') && main.includes(price) && main.includes("No card to start."), `${page} shows the free plan and prices`);
    ok(!/waitlist/i.test(main.replace(/\/privacy\/#waitlist/g, "")) && !main.includes('action="/api/waitlist"'), `${page} has no waitlist form or wording`);
  }
  {
    const html = await (await fetch(`${BASE}/rra/councils/`)).text();
    ok(html.includes('name="project" value="councils"') && html.includes('action="/api/waitlist"'), "/rra/councils/ keeps its council page alert form");
    ok(html.includes('id="waitlist-invalid"') && html.includes('id="waitlist-rate"') && !/<form[^>]*novalidate/.test(html), "/rra/councils/ shows no-JS errors and keeps browser validation");
  }

  // CBAM calculator: the page, its CSS, every module it imports (with the hashed ?v= the build wrote),
  // the full goods list, the CSV template and both sign-up forms with their detail tags.
  {
    const calc = await fetch(`${BASE}/cbam/calculator/`);
    const html = await calc.text();
    ok((calc.headers.get("content-security-policy") ?? "").includes("script-src 'self'"), "CSP header on the calculator");
    ok(!/<script(?![^>]*\ssrc="\/)/.test(html) && !/\sstyle=/.test(html), "calculator has no inline script or style");
    ok(/(href|action)="\/cbam\/calculator\/"/.test(await (await fetch(`${BASE}/cbam/`)).text()), "/cbam/ links to the calculator");
    const css = html.match(/href="(\/assets\/cbam\/calculator\.css\?v=[0-9a-f]+)"/);
    ok(css && (await fetch(BASE + css[1])).status === 200, "calculator CSS is served");
    const entry = html.match(/<script type="module" src="(\/assets\/cbam\/calculator\.js\?v=[0-9a-f]+)"/);
    ok(Boolean(entry), "calculator loads its module");
    const seen = new Set();
    const load = async (url) => {
      if (seen.has(url)) return;
      seen.add(url);
      const r = await fetch(BASE + url);
      ok(r.status === 200 && /javascript/.test(r.headers.get("content-type") ?? ""), `${url} is served as JavaScript (got ${r.status} ${r.headers.get("content-type")})`);
      const src = await r.text();
      for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*)"\.\/([\w-]+\.js\?v=[0-9a-f]{8})"/g)) await load("/assets/cbam/" + m[1]);
      ok(!/(?:\bfrom\s*|\bimport\s*)"\.\/[\w-]+\.js"/.test(src), `${url} has no unversioned imports`);
    };
    if (entry) await load(entry[1]);
    ok(seen.size === 8, `calculator loads 8 modules (got ${seen.size})`);
    const goodsUrl = [...seen].find((u) => u.includes("goods-data.js"));
    const goodsSrc = goodsUrl ? await (await fetch(BASE + goodsUrl)).text() : "";
    const goods = goodsSrc ? JSON.parse(goodsSrc.slice(goodsSrc.indexOf("export default ") + 15).trim().replace(/;$/, "")) : null;
    ok(goods?.goods?.length === 41, `goods data has 41 goods (got ${goods?.goods?.length})`);
    const tpl = await fetch(`${BASE}/cbam/calculator/import-template.csv`);
    ok(tpl.status === 200 && (await tpl.text()).startsWith("tax_point_date,commodity_code,"), "CSV template is served");
    ok(html.includes('name="detail" value="calculator: vault offer 19 GBP per month"') && !html.includes("calculator: monthly reminder") && !html.includes('id="reminder"'), "only the vault form is left: the reminder waitlist is gone");
    ok(!html.includes('name="project" value="cbam"') && (html.match(/name="project" value="cbam-vault"/g) ?? []).length === 1 && !/Reminders aren't sent yet|collecting sign-ups/.test(html), "the vault form posts to cbam-vault, with no reminder waitlist wording");
    const vault = html.slice(html.indexOf('id="vault"') - 40, html.indexOf('id="vault-form"'));
    ok(/<div class="card vault" id="vault"[^>]*\shidden>/.test(vault), "the vault offer is hidden until a check is recorded");
    ok(vault.includes('href="https://app.plainlab.dev/?next=/cbam/">Start the vault free</a>') && vault.includes(">Email me instead</button>") && vault.includes("£19 a month. The first 45 days are free."), "the vault offer has its price, trial and both buttons");
    ok(!/Not built yet|Reserve the vault/.test(html), "the old reservation card is gone");
    ok(html.includes("General information, not tax advice.") && !/you are liable/i.test(html), "calculator disclaimer, and no liability claim");
  }

  // Legal pages: PlainLab only, publish date filled in at build time, no draft banner
  for (const page of ["/privacy/", "/terms/"]) {
    const html = await (await fetch(BASE + page)).text();
    ok(/Last updated: \d{1,2} [A-Z][a-z]+ 20\d\d</.test(html), `${page} shows the publish date`);
    ok(!/\{\{|Draft|trading name|LEGAL_ENTITY/.test(html), `${page} has no placeholder, draft banner or company line`);
  }

  // One JSON sign-up per project, as forms.js sends it
  const projects = ["rra", "councils", "short-lets-england", "short-lets-scotland", "cbam", "cbam-vault"];
  for (const project of projects) {
    const res = await post({
      project, email: `smoke+${project}@example.co.uk`, consent: "yes", name: "Smoke Test", company: "Example Ltd",
      ...(project === "councils" ? { detail: "Medway" } : {}),
      referrer: "https://www.linkedin.com/feed/", utm_source: "smoke", utm_medium: "test", utm_campaign: project,
    });
    ok(res.status === 200 && (await res.json()).ok === true, `JSON sign-up for ${project} (got ${res.status})`);
  }
  // Repeat sign-up: same answer, no second row
  let res = await post({ project: "cbam", email: "SMOKE+cbam@example.co.uk", consent: "yes" });
  ok(res.status === 200, `repeat sign-up answers 200 (got ${res.status})`);
  // A vault reservation from an email already on the cbam list is kept as its own row
  res = await post({ project: "cbam-vault", email: "smoke+cbam@example.co.uk", consent: "yes", detail: "calculator: vault offer 19 GBP per month" });
  ok(res.status === 200, `cbam-vault sign-up from a cbam email answers 200 (got ${res.status})`);

  // No-JS form post: 303 to the thanks page
  res = await post({ project: "rra", email: "nojs@example.co.uk", consent: "yes", website: "" }, { type: "application/x-www-form-urlencoded" });
  ok(res.status === 303 && res.headers.get("location") === "/thanks/?project=rra", `no-JS sign-up redirects to /thanks/ (got ${res.status} ${res.headers.get("location")})`);

  // Rejections
  res = await post({ project: "cbam", email: "nope", consent: "" });
  const bad = await res.json();
  ok(res.status === 400 && bad.errors?.email && bad.errors?.consent, `invalid JSON sign-up gives 400 with field errors (got ${res.status})`);
  res = await post({ project: "cbam", email: "x@example.co.uk" }, { type: "application/x-www-form-urlencoded" });
  ok(res.status === 303 && res.headers.get("location") === "/cbam/#waitlist-invalid", `invalid no-JS sign-up returns to the form (got ${res.headers.get("location")})`);
  for (const email of ["x@y.co<script>", "a@x..co", "a@-x.co", "a@x.c0m"]) {
    res = await post({ project: "cbam", email, consent: "yes" });
    ok(res.status === 400, `email ${email} is rejected (got ${res.status})`);
  }
  ok(res.headers.get("x-content-type-options") === "nosniff" && res.headers.get("cache-control") === "no-store", "API responses carry nosniff and no-store");
  res = await fetch(`${BASE}/api/waitlist`);
  ok(res.status === 405 && res.headers.get("allow") === "POST", `GET /api/waitlist gives 405 (got ${res.status})`);
  res = await post({ project: "mergram", email: "x@example.co.uk", consent: "yes" });
  ok(res.status === 400, `unknown project gives 400 (got ${res.status})`);
  res = await post({ project: "rra", email: "x@example.co.uk", consent: "yes" }, { origin: "https://evil.example" });
  ok(res.status === 403, `foreign origin gives 403 (got ${res.status})`);
  res = await post({ project: "rra", email: "x@example.co.uk", consent: "yes" }, { origin: null });
  ok(res.status === 403, `missing origin gives 403 (got ${res.status})`);
  res = await post({ project: "rra", email: "bot@example.co.uk", consent: "yes", website: "http://spam.example" });
  ok(res.status === 200, `honeypot gets a quiet 200 (got ${res.status})`);
  res = await post(null, { raw: JSON.stringify({ project: "rra", email: "big@example.co.uk", consent: "yes", name: "x".repeat(9000) }) });
  ok(res.status === 413, `oversized body gives 413 (got ${res.status})`);
  res = await post(null, { type: "text/plain", raw: "project=rra" });
  ok(res.status === 415, `text/plain gives 415 (got ${res.status})`);

  // Rate limit: 9 accepted posts so far (6 + repeat + vault + no-JS) count against this IP.
  let used = 9;
  while (used < RATE_LIMIT) {
    res = await post({ project: "cbam", email: "smoke+cbam@example.co.uk", consent: "yes" });
    ok(res.status === 200, `post ${used + 1} within the limit (got ${res.status})`);
    used++;
  }
  res = await post({ project: "cbam", email: "smoke+cbam@example.co.uk", consent: "yes" });
  ok(res.status === 429, `post ${used + 1} is rate limited (got ${res.status})`);
  res = await post({ project: "cbam", email: "late@example.co.uk", consent: "yes" }, { type: "application/x-www-form-urlencoded" });
  ok(res.status === 303 && res.headers.get("location") === "/cbam/#waitlist-rate", `rate-limited no-JS post returns to the form (got ${res.headers.get("location")})`);

  // Stored rows and per-project counts
  const stats = JSON.parse(execFileSync(process.execPath, [path.join(root, "scripts/stats.mjs"), "--persist-to", state, "--json"], { cwd: root, encoding: "utf8" }));
  const count = Object.fromEntries(stats.projects.map((p) => [p.project, p.signups]));
  ok(JSON.stringify(count) === JSON.stringify({ rra: 2, councils: 1, "short-lets-england": 1, "short-lets-scotland": 1, cbam: 1, "cbam-vault": 2 }), `npm run stats per-project counts (got ${JSON.stringify(count)})`);
  ok(stats.total === 8, `total is 8 (got ${stats.total})`);
  const both = JSON.parse(execFileSync(wrangler, ["d1", "execute", "plainlab_site", "--local", "--persist-to", state, "--json", "--command",
    "SELECT project, detail FROM waitlist WHERE email = 'smoke+cbam@example.co.uk' ORDER BY project"], { cwd: root, encoding: "utf8" }))[0].results;
  ok(JSON.stringify(both) === JSON.stringify([{ project: "cbam", detail: null }, { project: "cbam-vault", detail: "calculator: vault offer 19 GBP per month" }]),
    `one email on both cbam and cbam-vault keeps both rows (got ${JSON.stringify(both)})`);
  const row = JSON.parse(execFileSync(wrangler, ["d1", "execute", "plainlab_site", "--local", "--persist-to", state, "--json", "--command",
    "SELECT detail, consent_at, referrer_host, utm_source, utm_campaign FROM waitlist WHERE project = 'councils'"], { cwd: root, encoding: "utf8" }))[0].results[0];
  ok(row?.detail === "Medway" && row?.referrer_host === "www.linkedin.com" && row?.utm_campaign === "councils" && /^\d{4}-\d\d-\d\dT/.test(row?.consent_at ?? ""), `stored row has detail, consent time, referrer host and UTM (got ${JSON.stringify(row)})`);
  const bots = JSON.parse(execFileSync(wrangler, ["d1", "execute", "plainlab_site", "--local", "--persist-to", state, "--json", "--command",
    "SELECT COUNT(*) AS n FROM waitlist WHERE email IN ('bot@example.co.uk', 'x@example.co.uk', 'big@example.co.uk', 'late@example.co.uk')"], { cwd: root, encoding: "utf8" }))[0].results[0].n;
  ok(bots === 0, `rejected and honeypot posts stored nothing (got ${bots})`);
} catch (e) {
  failures++;
  console.error(e.stack ?? e);
} finally {
  stop();
}

await new Promise((r) => setTimeout(r, 500));
let stillUp = false;
try { await fetch(BASE + "/", { signal: AbortSignal.timeout(1500) }); stillUp = true; } catch {}
ok(!stillUp, "dev server stopped");
console.log(`Smoke: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
