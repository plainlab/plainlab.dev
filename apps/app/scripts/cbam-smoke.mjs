#!/usr/bin/env node
// End-to-end check of PlainLab CBAM Records under `wrangler pages dev` with a throwaway local D1.
// Applies the accounts database's and the three apps' migrations, then on day 1 of the 45-day trial:
// signs in to the shared PlainLab account with an email code (locally the code is printed to the server
// log), presses Start (terms ticked), uploads a calculator CSV export (preview first, then add), checks
// that the vault's monthly result matches the calculator's own computeResult for the same file, records
// the check, adds/edits/deletes a typed row, and checks CSRF and origin rejection. In headless Chrome:
// signed out, /cbam/ sends you to the launcher, which signs in with the fake Google picker
// (FAKE_GOOGLE=1, localhost only) and comes back to #/start; then sign out, and sign in again with the
// launcher's email code for the same address, which is the same account. Then the server restarts on
// day 46 (CBAM_TEST_TODAY, a localhost-only binding): the log, saved checks and exports still read, a
// new check and other writes are refused with 402 and the plan to buy, and the plan note says the free
// days ended. Last, "sign out on every device" ends the day-1 session too. Stops the server and Chrome
// and leaves nothing on disk. CBAM_SMOKE_BROWSER=0 skips the Chrome part.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(app, "../..");
const wrangler = path.resolve(root, "node_modules/.bin/wrangler");
const state = fs.mkdtempSync(path.join(os.tmpdir(), "plainlab-cbam-smoke-"));

// The calculator's own modules, as the static page uses them.
const { buildGoodsIndex } = await import(path.join(root, "src/cbam/calc.js"));
const { buildCountries } = await import(path.join(root, "src/cbam/countries.js"));
const { readCsv, toCsv } = await import(path.join(root, "src/cbam/csv.js"));
const { computeResult, describeRow, sampleRows, SAMPLE_AS_OF } = await import(path.join(root, "src/cbam/logic.js"));
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"));
const index = buildGoodsIndex(readJson("src/cbam/data/cbam-goods.json"));
const C = buildCountries(readJson("src/cbam/data/countries.json"));

let passes = 0;
let failures = 0;
const ok = (cond, msg) => { if (cond) passes++; else { failures++; console.error(`FAIL ${msg}`); } };

const port = await new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const BASE = `http://localhost:${port}`;

// Sign-up day is day 1 of the 45-day trial; day 46 is the first day after it.
const DAY_1 = "2027-01-04";
const DAY_46 = "2027-02-18";

for (const db of ["plainlab_accounts", "rra_app", "shortlets_app", "cbam_app"]) execFileSync(wrangler, ["d1", "migrations", "apply", db, "--local", "--persist-to", state], { cwd: app, stdio: "ignore" });
let server = null;
let chrome = null;
let log = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const killGroup = (p) => { if (p) try { process.kill(-p.pid, "SIGTERM"); } catch {} };
process.on("exit", () => { killGroup(chrome); killGroup(server); fs.rmSync(state, { recursive: true, force: true }); });
process.on("SIGINT", () => process.exit(130));

function startServer(today) {
  server = spawn(wrangler, ["pages", "dev", "dist", "--port", String(port), "--persist-to", state, "--binding", `CBAM_TEST_TODAY=${today}`, "--binding", "FAKE_GOOGLE=1"], { cwd: app, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
}
async function ready() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/cbam/api/meta`)).ok) return true; } catch {}
    await sleep(500);
  }
  return false;
}
async function restartServer(today) {
  const old = server;
  const exited = new Promise((r) => old.on("exit", r));
  killGroup(old);
  await Promise.race([exited, sleep(5000)]);
  for (let i = 0; i < 40; i++) {
    try { await fetch(`${BASE}/cbam/api/meta`); await sleep(250); } catch { break; }
  }
  startServer(today);
  if (!(await ready())) throw new Error(`wrangler pages dev did not restart:\n${log.slice(-2000)}`);
}

const jar = { cookie: "", csrf: "" };
async function api(p, { method, body, raw, origin = BASE, as = jar, token } = {}) {
  const headers = { origin };
  if (as.cookie) headers.cookie = as.cookie;
  const t = token ?? as.csrf;
  if (t) headers["x-csrf-token"] = t;
  if (raw !== undefined) headers["content-type"] = "text/csv";
  else if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE}/cbam/api${p}`, { method: method ?? (body !== undefined || raw !== undefined ? "POST" : "GET"), headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { res, data, text };
}
const EMAIL = "smoke@example.com";

/** A request to the launcher's API (/api/...), which signs in and out of the shared PlainLab account. */
async function rootApi(p, { body, as = jar, origin = BASE } = {}) {
  const headers = { origin, "content-type": "application/json" };
  if (as.cookie) headers.cookie = as.cookie;
  if (as.csrf) headers["x-csrf-token"] = as.csrf;
  const res = await fetch(`${BASE}${p}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { res, data, text };
}
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The sign-in code emailed to `email` since log offset `from` (no RESEND_API_KEY locally: the console mailer prints it). */
async function codeFromLog(email, from) {
  const re = new RegExp(`\\[mail:signin_code\\] to ${escRe(email)}: (\\d{6}) is your PlainLab sign-in code`);
  for (let i = 0; i < 40; i++) {
    const m = re.exec(log.slice(from));
    if (m) return m[1];
    await sleep(250);
  }
  return null;
}
/** Signs in to the PlainLab account by email code: the session cookie, and the CSRF token from the verify body. */
async function signIn(as = jar, email = EMAIL) {
  const from = log.length;
  const start = await rootApi("/api/auth/email/start", { body: { email }, as: {} });
  if (start.res.status !== 200) return start;
  const code = await codeFromLog(email, from);
  const r = await rootApi("/api/auth/email/verify", { body: { email, code, next: "/cbam/" }, as: {} });
  as.cookie = (r.res.headers.get("set-cookie") ?? "").split(";")[0];
  as.csrf = r.data?.csrf ?? "";
  return r;
}

// ---------------------------------------------------------------- browser (Chrome DevTools protocol)

function findChrome() {
  const env = process.env.CHROME_PATH;
  if (env) return fs.existsSync(env) ? env : null;
  const fixed = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  ];
  for (const p of fixed) if (fs.existsSync(p)) return p;
  for (const dir of [path.join(os.homedir(), "Library/Caches/ms-playwright"), path.join(os.homedir(), ".cache/ms-playwright")]) {
    if (!fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
      for (const rel of ["chrome-mac/Chromium.app/Contents/MacOS/Chromium", "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium", "chrome-linux/chrome", "chrome-linux64/chrome"]) {
        const p = path.join(dir, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

async function startChrome(bin, profile) {
  chrome = spawn(bin, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-gpu", "--disable-background-networking", "--disable-sync", "--mute-audio", "about:blank",
  ], { detached: true, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  const wsUrl = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`Chrome did not start:\n${err}`)), 30000);
    chrome.stderr.on("data", (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) { clearTimeout(t); res(m[1]); }
    });
    chrome.on("exit", () => rej(new Error(`Chrome exited:\n${err}`)));
  });
  const http = wsUrl.replace(/^ws:\/\/([^/]+).*/, "http://$1");
  for (let i = 0; i < 50; i++) {
    const target = (await (await fetch(`${http}/json/list`)).json()).find((t) => t.type === "page");
    if (target) return target.webSocketDebuggerUrl;
    await sleep(100);
  }
  throw new Error("No Chrome page target");
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message)); else res(m.result);
      }
    };
  }
  open() { return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  close() { try { this.ws.close(); } catch {} }
}

async function browserChecks() {
  if (process.env.CBAM_SMOKE_BROWSER === "0") { console.log("cbam smoke: browser part skipped (CBAM_SMOKE_BROWSER=0)"); return; }
  const bin = findChrome();
  if (!bin) { ok(false, "Chrome not found: set CHROME_PATH, or CBAM_SMOKE_BROWSER=0 to skip the browser part"); return; }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "plainlab-cbam-smoke-chrome-"));
  const cdp = new Cdp(await startChrome(bin, profile));
  await cdp.open();
  try {
    await drive(cdp);
  } finally {
    cdp.close();
    killGroup(chrome);
    chrome = null;
    await sleep(300);
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

const SAM = "sam@example.co.uk"; // the fake Google picker's "Sam Taylor"

async function drive(cdp) {
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  const evaluate = async (expr) => {
    const r = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${expr.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  const waitFor = async (expr, what, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await evaluate(expr)) return true; } catch {}
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${what}; at ${await evaluate("location.href").catch(() => "?")}; page text: ${(await evaluate("document.body && document.body.innerText").catch(() => "")).slice(0, 400)}`);
  };
  const h1Is = (t) => `(document.querySelector("#main h1")?.textContent ?? "") === ${JSON.stringify(t)}`;
  const load = async (url) => { await cdp.send("Page.navigate", { url }); await sleep(200); };
  const atLauncher = (next) => `location.pathname === "/" && new URLSearchParams(location.search).get("next") === ${JSON.stringify(next)} && !document.getElementById("signin").hidden`;
  const signedOutAtLauncher = `location.pathname === "/" && !!document.getElementById("signin") && !document.getElementById("signin").hidden`;
  const text = () => evaluate("document.body.innerText");

  // Signed out, a CBAM screen sends you to the launcher, which will come back to that screen.
  await load(`${BASE}/cbam/#/checks`);
  await waitFor(atLauncher("/cbam/#/checks"), "the launcher with ?next=/cbam/#/checks");
  ok(await evaluate(`document.getElementById("google").getAttribute("href") === "/auth/google/start?next=" + encodeURIComponent("/cbam/#/checks")`), "the launcher's Google link carries ?next=");
  // A retired sign-up link goes to the launcher too (back to /cbam/).
  await load(`${BASE}/cbam/#/signup`);
  await waitFor(atLauncher("/cbam/"), "the launcher from the old #/signup");
  ok(true, "the old #/signup goes to the launcher");
  // Terms and privacy still open signed out, with the shared-account wording.
  for (const [hash, h1, must] of [
    ["#/terms", "Terms", ["It is general information, not legal or tax advice", "sign-in codes you ask for", "the reminder on the 1st of each month"]],
    ["#/privacy", "Privacy notice", ["Your PlainLab account: your email address and name", "Google account ID", "We never see your Google password", "don't store your Google picture", "one-time code by email", "one PlainLab account across PlainLab apps", "Each app keeps its own data", "It is general information, not legal or tax advice."]],
  ]) {
    await load(`${BASE}/cbam/${hash}`);
    await waitFor(h1Is(h1), `the ${h1} page signed out`);
    const body = await text();
    const missing = must.filter((m) => !body.includes(m));
    ok(!missing.length && /Published \d{1,2} [A-Z][a-z]+ \d{4}\./.test(body) && !/hashed password|password reset|\{\{/i.test(body), `${h1} opens signed out, with the shared-account wording and no password wording (missing: ${missing.join(" / ") || "none"})`);
  }

  // Continue with Google (the fake picker) → Sam Taylor → back to CBAM, which shows Start.
  await load(`${BASE}/cbam/#/checks`);
  await waitFor(atLauncher("/cbam/#/checks"), "the launcher");
  await evaluate(`document.getElementById("google").click()`);
  await waitFor(`location.pathname === "/auth/fake-google/authorize" && [...document.querySelectorAll("button")].some((b) => b.textContent.includes("Sam Taylor"))`, "the fake Google account picker");
  await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Sam Taylor")).click()`);
  await waitFor(`location.pathname === "/cbam/" && location.hash === "#/start" && ${h1Is("Start CBAM Records")}`, "#/start after Google sign-in");
  const startText = await text();
  ok(startText.includes("I agree to the terms and privacy notice") && startText.includes("Free for the first 45 days.") && await evaluate(`!!document.querySelector('#start-form a[href="#/terms"]') && !!document.querySelector('#start-form a[href="#/privacy"]') && document.querySelector("#terms").type === "checkbox" && document.querySelector('#start-form button[type="submit"]').textContent === "Start CBAM Records"`), "Start screen: the terms checkbox with links, the button and \"Free for the first 45 days.\"");
  ok(await evaluate(`document.getElementById("nav").hidden && !document.getElementById("who").hidden && document.getElementById("who-email").textContent === ${JSON.stringify(SAM)}`), "Start screen: no app nav yet, signed in as Sam");
  // Auth screens wait for Start.
  await evaluate(`location.hash = "#/log"`);
  await waitFor(`location.hash === "#/start" && ${h1Is("Start CBAM Records")}`, "#/log sends a not-started account to #/start");
  ok(true, "#/log goes to #/start before Start");
  // Not ticked: the error. Ticked: the log, with the flash.
  await evaluate(`document.querySelector("#start-form").requestSubmit()`);
  await waitFor(`!!document.querySelector("#errsum") && document.querySelector("#errsum").innerText.includes("Tick the box to agree to the terms and privacy notice.")`, "the terms error");
  ok(await evaluate(`document.activeElement?.id === "errsum" && document.querySelector("#terms").getAttribute("aria-invalid") === "true"`), "Start unticked: error summary takes focus, checkbox marked invalid");
  await evaluate(`document.querySelector("#terms").click(); document.querySelector("#start-form").requestSubmit()`);
  await waitFor(`location.hash === "#/log" && ${h1Is("Import log")}`, "the import log after Start");
  ok(await evaluate(`(document.querySelector(".flash")?.innerText ?? "").includes("Upload the calculator's CSV or add your imports to start your log.") && !document.getElementById("nav").hidden`), "after Start: the log with the welcome flash and the app nav");
  ok(await evaluate(`document.querySelector('#nav a[data-nav="log"]').getAttribute("aria-current") === "page" && !document.querySelector('#nav a[data-nav="checks"]').hasAttribute("aria-current") && document.querySelector("#res-h")?.textContent === "No imports yet" && document.querySelectorAll("#main .empty .btn:not(.btn-line):not(.btn-quiet)").length === 1`), "empty log: the Import log tab is current, \"No imports yet\" with one primary action");
  // The key figure: the fake sample data has reached £50,000. The bar is labelled with its share of the threshold (marked over only when the check itself is over), and the badge says it in words.
  await evaluate(`document.querySelector('[data-action="sample"]').click()`);
  await waitFor(`!!document.querySelector("#main .key progress.key-bar")`, "the key figure after the sample data");
  ok(await evaluate(`(() => { const bar = document.querySelector(".key-bar"), label = document.getElementById(bar.getAttribute("aria-labelledby")); const pct = Number((label.textContent.match(/^(\\d+)% of the £50,000 threshold\\. /) || [])[1]), badge = document.querySelector(".key .badge"); return Number(bar.max) === 50000 && bar.classList.contains("is-over") === (pct >= 100) && (pct >= 100 ? Number(bar.value) === 50000 : Math.floor(Number(bar.value) / 500) === pct) && badge.classList.contains("badge-bad") && /^(Threshold reached|Reached on \\d{1,2} [A-Z][a-z]+ \\d{4})$/.test(badge.textContent) && document.activeElement?.id === "res-h" && !!document.querySelector('.scroll[role="region"][tabindex="0"] table td.num'); })()`), "sample data: the key figure leads, a labelled bar that matches its words, a reached badge, and the records table in a scroll region");

  // Account: no password; the PlainLab account line; sign out.
  await evaluate(`location.hash = "#/account"`);
  await waitFor(h1Is("Account"), "the account screen");
  ok(await evaluate(`document.getElementById("nav-account").getAttribute("aria-current") === "page" && ![...document.querySelectorAll("#nav a")].some((a) => a.hasAttribute("aria-current")) && document.activeElement === document.querySelector("#main h1")`), "Account: marked current in the app bar, no tab current, focus on the h1");
  const acct = await text();
  ok(acct.includes(`You sign in with your PlainLab account (${SAM}).`) && !/password/i.test(acct) && await evaluate(`!!document.querySelector('#main [data-action="signout"]') && !!document.querySelector('#main [data-action="signout-all"]')`), "Account: PlainLab account line, Sign out and Sign out on every device, no password panel");
  await evaluate(`document.querySelector('#main [data-action="signout"]').click()`);
  await waitFor(signedOutAtLauncher, "the launcher after Sign out");
  ok(await evaluate(`fetch("/api/me").then((r) => r.json()).then((d) => d.signed_in === false)`), "Sign out ends the PlainLab session");

  // Sign in again with the launcher's email code: same address, same account (already started).
  await load(`${BASE}/cbam/#/account`);
  await waitFor(atLauncher("/cbam/#/account"), "the launcher with ?next=/cbam/#/account");
  const from = log.length;
  await evaluate(`(() => { document.getElementById("email").value = ${JSON.stringify(SAM)}; document.getElementById("email-form").requestSubmit(); return true; })()`);
  await waitFor(`!document.getElementById("code-form").hidden`, "the code form");
  const code = await codeFromLog(SAM, from);
  ok(!!code, "the sign-in code is in the server log ([mail:signin_code])");
  await evaluate(`(() => { document.getElementById("code").value = ${JSON.stringify(code ?? "")}; document.getElementById("code-form").requestSubmit(); return true; })()`);
  await waitFor(`location.pathname === "/cbam/" && location.hash === "#/account" && ${h1Is("Account")}`, "back on #/account after the email code");
  ok((await text()).includes(`You sign in with your PlainLab account (${SAM}).`), "the email code for Sam's address is the same account as Google (already started, no Start screen)");
  // Retired screens, signed in and started, go to the log.
  for (const old of ["#/signin", "#/forgot", "#/reset/x"]) {
    await evaluate(`location.hash = ${JSON.stringify(old)}`);
    await waitFor(`location.hash === "#/log" && ${h1Is("Import log")}`, `${old} → #/log`);
  }
  ok(true, "the old #/signin, #/forgot and #/reset links go to the log when signed in");

  // Sign out on every device, from Account.
  await evaluate(`location.hash = "#/account"`);
  await waitFor(h1Is("Account"), "the account screen");
  await evaluate(`document.querySelector('#main [data-action="signout-all"]').click()`);
  await waitFor(signedOutAtLauncher, "the launcher after Sign out on every device");
  ok(await evaluate(`fetch("/api/me").then((r) => r.json()).then((d) => d.signed_in === false)`), "Sign out on every device ends the session");
}

/** The parts of a result the page and a saved check show. */
const core = (r) => ({
  rowCount: r.rowCount, countingCount: r.countingCount, asOf: r.asOf, beforeStart: r.beforeStart, check: r.check, checks: r.checks,
  first: r.first, sentence: r.sentence, shortfallPence: r.shortfallPence, needsFullCode: r.needsFullCode,
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  // The built app has no unfilled placeholders.
  const dist = path.join(app, "dist/cbam");
  for (const f of fs.readdirSync(dist).filter((n) => /\.(html|js|css)$/.test(n))) {
    ok(!/\{\{[A-Z_]+\}\}/.test(fs.readFileSync(path.join(dist, f), "utf8")), `dist/cbam/${f} has no {{PLACEHOLDER}}`);
  }

  startServer(DAY_1);
  if (!(await ready())) throw new Error(`wrangler pages dev did not start:\n${log.slice(-2000)}`);

  // 1. The page and its assets.
  const page = await fetch(`${BASE}/cbam/`);
  const html = await page.text();
  ok(page.ok && html.includes('src="app.js"') && html.includes("CBAM Records"), "/cbam/ serves the app page");
  const csp = page.headers.get("content-security-policy") ?? "";
  ok(/default-src 'self'/.test(csp) && !/unsafe-inline/.test(csp), `/cbam/ has a self-only CSP (got ${csp})`);
  for (const a of ["app.js", "app.css"]) ok((await fetch(`${BASE}/cbam/${a}`)).ok, `/cbam/${a} is served`);
  // The favicon, the Outfit font and the design system are the shared ones, linked from /assets/ (shared CSS before the app's).
  for (const a of ["/favicon.svg", "/assets/plainlab-ui.css", "/assets/fonts/outfit-latin-wght.woff2"]) ok(html.includes(`"${a}"`) && (await fetch(`${BASE}${a}`)).ok, `/cbam/ links ${a} and it is served`);
  ok(html.indexOf("/assets/plainlab-ui.css") < html.indexOf('href="app.css"'), "/cbam/ loads plainlab-ui.css before app.css");
  ok(!/<style|\sstyle=|\son[a-z]+=|<script>/.test(html), "/cbam/ has no inline style, script or handler");

  // 2. Meta with the pinned day; signed out; sign in to the PlainLab account by email code; Start.
  const meta = await api("/meta");
  ok(meta.data?.today === DAY_1, `meta: today is pinned to ${DAY_1} on localhost (got ${meta.data?.today})`);
  ok(meta.data?.not_advice === "General information, not tax advice." && /tax_point_date/.test(meta.data?.template_csv ?? ""), "meta: not-advice line and the CSV template");
  ok((await api("/session")).data?.signed_in === false, "signed out: session says signed_in false");
  ok((await api("/log")).res.status === 401, "signed out: the log is 401");
  for (const old of ["/signup", "/signin", "/password/forgot"]) ok((await api(old, { body: { email: EMAIL, password: "a long password" } })).res.status >= 400, `the old ${old} route no longer signs anyone in`);
  const verify = await signIn();
  ok(verify.res.status === 200 && /^__Host-plainlab_sid=/.test(jar.cookie) && jar.csrf && verify.data?.next === "/cbam/", `sign in by email code (got ${verify.res.status} ${verify.text})`);
  const s0 = await api("/session");
  ok(s0.data?.signed_in === true && s0.data.started === false && s0.data.csrf === jar.csrf && s0.data.user?.email === EMAIL && s0.data.today === DAY_1, `signed in, not started (got ${s0.text})`);
  const ns = await api("/log");
  ok(ns.res.status === 409 && ns.data?.error === "not_started", `not started: the log is 409 not_started (got ${ns.res.status})`);
  const noTerms = await api("/start", { body: {} });
  ok(noTerms.res.status === 400 && noTerms.data?.errors?.terms === "Tick the box to agree to the terms and privacy notice.", `Start without the terms ticked is refused (got ${noTerms.res.status} ${noTerms.text})`);
  ok((await api("/start", { body: { terms: true }, token: "wrong" })).res.status === 403, "Start without the CSRF token is refused");
  const up = await api("/start", { body: { terms: true } }); // the session cookie stays the same
  ok(up.res.status === 201 && up.data?.started === true && jar.csrf, `Start CBAM Records (got ${up.res.status} ${up.text})`);
  ok((await api("/start", { body: { terms: true } })).res.status === 200, "Start again is a 200 (already started)");
  ok((await api("/session")).data?.started === true, "the session now says started");
  const b1 = await api("/billing");
  ok(b1.data?.can_write === true && /You're on the free plan: 45 days left/.test(b1.data?.note ?? ""), `day 1: free plan, 45 days left (got ${b1.data?.note})`);

  // 3. Upload a calculator export: preview, then add.
  const extra = [
    { id: "e1", date: "2027-04-02", code: "73182200", desc: "Washers (fake)", valuePence: 500000, kg: null, origin: "CN", procedure: "normal", notes: "" },
    { id: "e2", date: "2027-05-10", code: "72104900", desc: "From Norway (fake)", valuePence: 2500000, kg: 4000, origin: "NO", procedure: "normal", notes: "" },
    { id: "e3", date: "2027-05-11", code: "76042100", desc: "Special procedure (fake)", valuePence: 1200000, kg: 900, origin: "VN", procedure: "temporary_or_special", notes: "" },
  ];
  const csv = toCsv([...sampleRows(() => "s"), ...extra], (r) => describeRow(r, index, C));
  const parsed = readCsv(csv, C);
  const preview = await api("/log/import?preview=1", { raw: csv });
  ok(preview.res.status === 200 && preview.data?.ready === parsed.rows.length && preview.data?.current === 0, `CSV preview: ${parsed.rows.length} rows ready (got ${preview.text.slice(0, 200)})`);
  ok(((await api("/log")).data?.rows ?? []).length === 0, "the preview stores nothing");
  const added = await api("/log/import?mode=add", { raw: csv });
  ok(added.res.status === 200 && added.data?.added === parsed.rows.length, `CSV upload adds ${parsed.rows.length} rows (got ${added.text.slice(0, 200)})`);

  // 4. The vault and the calculator agree on the same file.
  for (const asOf of ["2027-01-01", "2027-06-30", SAMPLE_AS_OF]) {
    const server = (await api(`/log?as_of=${asOf}`)).data?.result;
    ok(server && same(core(server), core(computeResult(parsed.rows, index, asOf, null))), `as of ${asOf}: the vault's result matches the calculator's`);
  }
  const atSample = (await api(`/log?as_of=${SAMPLE_AS_OF}`)).data;
  ok(atSample?.result?.first && /^Based on what you entered/.test(atSample.result.sentence), "the sample reaches the threshold, worded \"Based on what you entered…\"");
  ok(atSample?.rows?.find((r) => r.origin === "NO")?.counts === false && atSample?.rows?.find((r) => r.procedure === "temporary_or_special")?.counts === false, "rows from Norway and under a special procedure don't count");

  // 5. Record the check; it's read-only and listed.
  const rec = await api("/checks", { body: { as_of: SAMPLE_AS_OF } });
  ok(rec.res.status === 201 && rec.data?.check?.as_of === SAMPLE_AS_OF && rec.data.check.first_reached === atSample.result.first.reachedOn && rec.data.check.total_pence === atSample.result.check.totalPence, `record this check (same result as the log) (got ${rec.res.status} ${rec.text.slice(0, 200)})`);
  const checkId = rec.data?.check?.id;
  const list = await api("/checks");
  ok(list.data?.checks?.length === 1 && list.data.checks[0].saved_at, "saved checks lists the check with its time");
  ok((await api(`/checks/${checkId}`, { method: "PUT", body: {} })).res.status >= 400, "a saved check can't be changed");

  // 6. A typed row: add, edit, delete.
  const row = await api("/log/rows", { body: { date: "2027-02-01", code: "7208 51 20", desc: "Plate (fake)", value: "30,000.50", kg: "12000", country: "Turkey", procedure: "special", notes: "" } });
  ok(row.res.status === 201 && row.data?.row?.procedure === "temporary_or_special" && row.data.row.counts === false, `add a row with procedure "special" (got ${row.text.slice(0, 200)})`);
  const bad = await api("/log/rows", { body: { date: "2027-02-30", code: "12", value: "", country: "", procedure: "normal" } });
  ok(bad.res.status === 400 && bad.data?.errors?.date && bad.data.errors.code && bad.data.errors.value && bad.data.errors.country, "a bad row is refused with an error per field");
  const rid = row.data?.row?.id;
  const ed = await api(`/log/rows/${rid}`, { method: "PUT", body: { date: "2027-02-01", code: "72085120", desc: "Plate (fake)", value: "30000", kg: "", country: "TR", procedure: "normal", notes: "edited" } });
  ok(ed.res.status === 200 && ed.data?.row?.counts === true && ed.data.row.notes === "edited", "edit the row");
  ok((await api(`/log/rows/${rid}`, { method: "DELETE" })).res.status === 200, "delete the row");

  // 7. CSRF and origin.
  ok((await api("/checks", { body: {}, token: "wrong" })).res.status === 403, "a write without the CSRF token is refused");
  ok((await api("/checks", { body: {}, origin: "https://evil.example" })).res.status === 403, "a write from another origin is refused");

  // 8. In the browser: the launcher, fake Google, Start, sign out, and the email code.
  await browserChecks();

  // 9. Day 46: read and export only. The day-1 session (day1) is kept for "every device" below.
  const day1 = { ...jar };
  await restartServer(DAY_46);
  ok((await api("/meta")).data?.today === DAY_46, `restarted on ${DAY_46}`);
  ok((await signIn()).res.status === 200 && jar.cookie !== day1.cookie, "sign in on day 46 (a second session)");
  ok((await api("/session")).data?.started === true, "day 46: already started, no Start screen");
  const b46 = await api("/billing");
  ok(b46.data?.can_write === false && /Your 45 free days ended on 17 Feb 2027/.test(b46.data?.note ?? ""), `day 46: the free days ended (got ${b46.data?.note})`);
  const log46 = await api("/log");
  ok(log46.res.status === 200 && log46.data?.rows?.length === parsed.rows.length && log46.data.billing?.can_write === false, "day 46: the log still reads");
  const exp = await fetch(`${BASE}/cbam/api/export.csv`, { headers: { cookie: jar.cookie } });
  const expText = await exp.text();
  ok(exp.ok && /text\/csv/.test(exp.headers.get("content-type") ?? "") && expText.split("\n").filter(Boolean).length >= parsed.rows.length + 1, "day 46: the log exports as CSV");
  const chk = await fetch(`${BASE}/cbam/api/checks.csv`, { headers: { cookie: jar.cookie } });
  ok(chk.ok && (await chk.text()).includes("General information, not tax advice."), "day 46: saved checks export, with the not-advice line");
  ok((await fetch(`${BASE}/cbam/api/checks/${checkId}/rows.csv`, { headers: { cookie: jar.cookie } })).ok, "day 46: a saved check's rows export");
  ok((await api("/checks")).data?.checks?.length === 1, "day 46: saved checks still read");
  const refused = await api("/checks", { body: {} });
  const plan = refused.data?.billing?.plans?.[0];
  ok(refused.res.status === 402 && refused.data?.error === "plan_required" && plan?.id === "cbam_month" && /19/.test(plan?.price ?? ""), `day 46: a new check is refused with the £19/month plan (got ${refused.res.status} ${refused.text.slice(0, 300)})`);
  ok((await api("/log/rows", { body: { date: "2027-02-01", code: "72085120", value: "1", country: "TR", procedure: "normal" } })).res.status === 402, "day 46: adding a row is refused");
  ok((await api("/log/import?mode=add", { raw: csv })).res.status === 402, "day 46: uploading is refused");
  ok((await api("/log/import?preview=1", { raw: csv })).res.status === 200, "day 46: a preview still works");
  ok((await api("/log", { method: "DELETE" })).res.status === 200 && (await api("/log")).data?.rows?.length === 0, "day 46: clearing the log still works (deleting your data needs no plan)");
  ok((await api("/checks")).data?.checks?.length === 1, "day 46: saved checks survive clearing the log");
  const co = await api("/billing/checkout", { body: { plan: "cbam_month" } });
  ok(co.res.status >= 400 && co.res.status < 600 && co.data?.ok === false && typeof co.data?.message === "string", `day 46: checkout without Polar configured fails cleanly (got ${co.res.status} ${co.text.slice(0, 200)})`);

  // 10. Sign out on every device (the launcher's API, with this session's CSRF token) ends the day-1 session too.
  ok((await api("/session", { as: day1 })).data?.signed_in === true, "the day-1 session is still signed in");
  const all = await rootApi("/api/auth/signout", { body: { everywhere: true } });
  ok(all.res.status === 200 && /^__Host-plainlab_sid=;/.test(all.res.headers.get("set-cookie") ?? ""), `sign out on every device (got ${all.res.status} ${all.text})`);
  ok((await api("/session")).data?.signed_in === false && (await api("/session", { as: day1 })).data?.signed_in === false, "both sessions are signed out");
  ok((await api("/log", { as: day1 })).res.status === 401, "the day-1 session's cookie no longer reads the log");
} catch (e) {
  failures++;
  console.error(`FAIL ${e?.stack ?? e}`);
}

console.log(`cbam smoke: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
