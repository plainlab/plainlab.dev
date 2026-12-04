#!/usr/bin/env node
// End-to-end check of the app under `wrangler pages dev` with a throwaway local D1.
//  1. API: applies the migrations, signs in to a PlainLab account with an email code (read from the
//     local console mailer's output), starts RRA, adds a landlord and property, reads the board and
//     CSV, checks CSRF and origin rejection, signs out.
//  2. Browser: drives the real pages in headless Chrome (over the DevTools protocol, no extra
//     dependencies) at 360px wide: signed out → the PlainLab sign-in page, sign in with the fake Google
//     picker (FAKE_GOOGLE=1, localhost only), start RRA, add a landlord, add a property, set "Property
//     registered", chase list, fee, CSV import, CSV export, archive and undo, sign out and back in with an
//     email code, unsubscribe. Every page is checked for console or CSP errors and for sideways scroll.
//  3. Day 15: restarts the server on the same local D1 with "today" 14 days later, so the trial is
//     over: the free-plan note, adding up to 5 active properties, then the paywall on the 6th, while
//     existing properties stay editable and exportable.
// Also: the sign-in page at / and noindex (meta tag and X-Robots-Tag) on pages, assets and every app's API.
// Stops the server and Chrome at the end. Leaves nothing running or on disk.
// Chrome: $CHROME_PATH, else Google Chrome or Playwright's Chromium. RRA_SMOKE_BROWSER=0 skips part 2.
// SMOKE_VERBOSE=1 logs each step; SMOKE_SHOTS=<dir> saves a full-page screenshot of every checked page.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.resolve(app, "../../node_modules/.bin/wrangler");
const state = fs.mkdtempSync(path.join(os.tmpdir(), "plainlab-app-smoke-"));
let passes = 0;
let failures = 0;
const verbose = process.env.SMOKE_VERBOSE === "1";
const step = (m) => { if (verbose) console.log(`· ${m}`); };
// A hung page or server must not hang `npm run check`.
setTimeout(() => { console.error("app smoke: timed out after 5 minutes"); process.exit(1); }, 300000).unref();
const ok = (cond, msg) => { if (cond) passes++; else { failures++; console.error(`FAIL ${msg}`); } };

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const port = await freePort();
const BASE = `http://localhost:${port}`;
// "Today" for this run. GOV.UK's register opens on 15 Dec 2026, so the real date (before that) can't
// record a registration. 18 Mar 2027 has a closed window (West Midlands, closed 14 Mar 2027) and an open
// one (East of England), so the board chip and chase list can be compared. The API honours this
// RRA_TEST_TODAY binding only on localhost.
const TEST_TODAY = "2027-03-18";
// Sign-up day is day 1 of the 14-day trial; day 15 is the first day on the free plan.
const DAY_15 = "2027-04-01";

for (const db of ["plainlab_accounts", "rra_app", "shortlets_app", "cbam_app"]) execFileSync(wrangler, ["d1", "migrations", "apply", db, "--local", "--persist-to", state], { cwd: app, stdio: "ignore" });
let server = null;
let log = "";
function startServer(today) {
  server = spawn(wrangler, ["pages", "dev", "dist", "--port", String(port), "--persist-to", state, "--binding", `RRA_TEST_TODAY=${today}`, "--binding", "FAKE_GOOGLE=1"], { cwd: app, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
}
/** Stops the server and starts it again on the same local D1 with another "today". */
async function restartServer(today) {
  const old = server;
  const exited = new Promise((r) => old.on("exit", r));
  killGroup(old);
  await Promise.race([exited, sleep(5000)]);
  for (let i = 0; i < 40; i++) {
    try { await fetch(`${BASE}/rra/api/meta`); await sleep(250); } catch { break; }
  }
  startServer(today);
  if (!(await ready())) throw new Error(`wrangler pages dev did not restart:\n${log.slice(-2000)}`);
}
startServer(TEST_TODAY);
let chrome = null;
const killGroup = (p) => { if (p) try { process.kill(-p.pid, "SIGTERM"); } catch {} };
const stop = () => { killGroup(chrome); killGroup(server); };
process.on("exit", () => { stop(); fs.rmSync(state, { recursive: true, force: true }); });
process.on("SIGINT", () => process.exit(130));

async function ready() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/rra/api/meta`)).ok) return true; } catch {}
    await sleep(500);
  }
  return false;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cookie = "";
let csrf = "";
async function api(p, { method, body, csv, origin = BASE, token = csrf } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (token) headers["x-csrf-token"] = token;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (csv !== undefined) headers["content-type"] = "text/csv";
  const res = await fetch(`${BASE}/rra/api${p}`, { method: method ?? (body || csv ? "POST" : "GET"), headers, body: csv ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { res, data, text };
}

/** The newest sign-in code the local console mailer printed for `to` after log offset `from`. */
async function codeFromLog(to, from) {
  const re = new RegExp(`\\[mail:signin_code\\] to ${to.replace(/[.+]/g, "\\$&")}: (\\d{6}) is your PlainLab sign-in code`, "g");
  for (let i = 0; i < 40; i++) {
    const all = [...log.slice(from).matchAll(re)];
    if (all.length) return all[all.length - 1][1];
    await sleep(250);
  }
  return null;
}
/** Signs in to the PlainLab account by email code, as the launcher does. Sets `cookie` and `csrf`. */
async function emailSignIn(email) {
  const from = log.length;
  const post = (p, body) => fetch(BASE + p, { method: "POST", headers: { origin: BASE, "content-type": "application/json" }, body: JSON.stringify(body) });
  const sent = await post("/api/auth/email/start", { email });
  ok(sent.status === 200, `email code sent (got ${sent.status})`);
  const code = await codeFromLog(email, from);
  ok(!!code, "sign-in code is in the local mailer's output");
  const wrong = await post("/api/auth/email/verify", { email, code: code === "000000" ? "111111" : "000000" });
  ok(wrong.status === 400, `wrong code → 400 (got ${wrong.status})`);
  const res = await post("/api/auth/email/verify", { email, code, next: "/rra/" });
  const data = await res.json().catch(() => null);
  const setCookie = res.headers.get("set-cookie") ?? "";
  ok(res.status === 200 && data?.next === "/rra/", `email code signs in (got ${res.status} ${JSON.stringify(data)})`);
  cookie = setCookie.split(";")[0];
  csrf = data?.csrf ?? "";
  return setCookie;
}

async function apiChecks() {
  const page = await fetch(`${BASE}/rra/`);
  ok(page.status === 200 && (await page.text()).includes("RRA Register Tracker"), "/rra/ page is served");
  ok((page.headers.get("content-security-policy") ?? "").includes("script-src 'self'"), "CSP header on /rra/");

  const meta = await api("/meta");
  ok(meta.data?.councils?.length === 154 && meta.data?.regions?.length === 9, "meta lists 154 councils and 9 regions");

  const anon = await api("/session");
  ok(anon.res.status === 200 && anon.data?.signed_in === false, `signed out: session says signed_in false (got ${anon.text})`);
  ok((await api("/landlords")).res.status === 401, "signed out: data routes → 401");

  const setCookie = await emailSignIn("smoke@example.co.uk");
  ok(/^__Host-plainlab_sid=/.test(setCookie) && /HttpOnly/.test(setCookie) && /Secure/.test(setCookie) && /SameSite=Lax/.test(setCookie) && /Path=\//.test(setCookie) && !/Domain=/i.test(setCookie), "PlainLab session cookie is __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain");
  const notStarted = await api("/session");
  ok(notStarted.data?.signed_in === true && notStarted.data?.started === false && notStarted.data?.user?.email === "smoke@example.co.uk", `signed in, not started (got ${notStarted.text})`);
  ok((await api("/landlords")).res.status === 409, "not started: data routes → 409");
  const noTerms = await api("/start", { body: { agency_name: "Smoke Lettings" } });
  ok(noTerms.res.status === 400 && noTerms.data?.errors?.terms === "Tick the box to agree to the terms and privacy notice.", `start without agreeing to the terms → 400 (got ${noTerms.res.status} ${noTerms.text})`);
  const startNoCsrf = await api("/start", { body: { agency_name: "Smoke Lettings", terms: true }, token: "" });
  ok(startNoCsrf.res.status === 403, `start without the CSRF token → 403 (got ${startNoCsrf.res.status})`);
  const started = await api("/start", { body: { agency_name: "Smoke Lettings", terms: true } });
  ok(started.res.status === 201 && started.data?.started === true, `start returns 201 (got ${started.res.status} ${started.text})`);
  const again = await api("/start", { body: { terms: true } });
  ok(again.res.status === 200, `starting again → 200 (got ${again.res.status})`);

  const noCsrf = await api("/landlords", { body: { name: "Sam", email: "sam@example.co.uk" }, token: "" });
  ok(noCsrf.res.status === 403, `missing CSRF token → 403 (got ${noCsrf.res.status})`);
  const evil = await api("/landlords", { body: { name: "Sam", email: "sam@example.co.uk" }, origin: "https://evil.example" });
  ok(evil.res.status === 403, `foreign origin → 403 (got ${evil.res.status})`);

  const landlord = await api("/landlords", { body: { name: "Sam Patel", email: "sam@example.co.uk", landlord_number: "L-1234-5678" } });
  ok(landlord.res.status === 201, `landlord created (got ${landlord.res.status} ${landlord.text})`);
  const prop = await api("/properties", { body: { landlord_id: landlord.data?.landlord?.id, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } });
  ok(prop.res.status === 201 && prop.data?.property?.region === "West Midlands", `property created with region from council (got ${prop.res.status} ${prop.text})`);
  const id = prop.data?.property?.id;
  const early = await api(`/properties/${id}/status`, { body: { status: "property_registered", registered_on: "2026-12-01" } });
  ok(early.res.status === 400 && early.data?.errors?.registered_on === "GOV.UK's register opens on 15 December 2026. Check the date.", `registered date before 15 Dec 2026 is refused (got ${early.res.status} ${early.text})`);
  const st = await api(`/properties/${id}/status`, { body: { status: "property_registered", registered_on: "2026-12-15", property_number: "P-1111-2222" } });
  ok(st.res.status === 200 && st.data?.property?.status === "property_registered", `status change saved (got ${st.res.status} ${st.text})`);

  const imp = await api("/import", { csv: "landlord_name,landlord_email,address,postcode,council,let_status\nJo Lee,jo@example.co.uk,3 C Road,NW1 1AA,Camden,let\n" });
  ok(imp.res.status === 200 && imp.data?.imported === 1, `CSV import (got ${imp.res.status} ${imp.text})`);
  const badImp = await api("/import", { csv: "landlord_name,landlord_email,address,postcode,council,let_status\nX,bad,1 Road,ZZ,Nowhere,let\n" });
  ok(badImp.res.status === 200 && badImp.data?.imported === 0 && badImp.data?.errors?.[0]?.row === 2, `CSV import row errors (got ${badImp.res.status} ${badImp.text})`);

  const board = await api("/board?as_of=2026-12-20");
  const wm = board.data?.rows?.find((r) => r.id === id);
  ok(board.data?.rows?.length === 2, `board has 2 rows (got ${board.data?.rows?.length})`);
  // Registered 15 Dec 2026: GOV.UK's worked example, £5.34; renewal 15 Dec 2027; record due 28 days on.
  ok(wm?.fee_estimate_pence === 534 && wm?.renewal_date === "2027-12-15" && wm?.record_due === "2027-01-12", `board computes fee £5.34, renewal and 28-day date (got ${JSON.stringify(wm)})`);
  const csvRes = await api("/export.csv");
  ok(csvRes.res.headers.get("content-type")?.startsWith("text/csv") && csvRes.text.split("\r\n").filter(Boolean).length === 3, "CSV export");
  ok((await api("/chase")).res.status === 200, "chase list");

  const out = await api("/signout", { body: {} });
  ok(out.res.status === 200, "sign-out");
  ok((await api("/landlords")).res.status === 401, "signed out → 401");
  await emailSignIn("smoke@example.co.uk");
  const back = await api("/session");
  ok(back.data?.started === true && back.data?.agency?.name === "Smoke Lettings", `signed in again, same agency (got ${back.text})`);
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
  const cache = [path.join(os.homedir(), "Library/Caches/ms-playwright"), path.join(os.homedir(), ".cache/ms-playwright")];
  for (const dir of cache) {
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
    "--disable-extensions", "--disable-gpu", "--disable-background-networking", "--disable-sync", "--metrics-recording-only", "--mute-audio", "about:blank",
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
    const list = await (await fetch(`${http}/json/list`)).json();
    const target = list.find((t) => t.type === "page");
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
    this.handlers = [];
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(`${m.error.message}`)); else res(m.result);
      } else if (m.method) for (const h of this.handlers) h(m.method, m.params);
    };
  }
  open() { return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  on(h) { this.handlers.push(h); }
  close() { try { this.ws.close(); } catch {} }
}

async function browserChecks() {
  if (process.env.RRA_SMOKE_BROWSER === "0") { console.log("app smoke: browser part skipped (RRA_SMOKE_BROWSER=0)"); return; }
  const bin = findChrome();
  if (!bin) { ok(false, "Chrome not found: set CHROME_PATH, or RRA_SMOKE_BROWSER=0 to skip the browser part"); return; }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "plainlab-app-smoke-chrome-"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plainlab-app-smoke-files-"));
  const cdp = new Cdp(await startChrome(bin, profile));
  await cdp.open();
  try {
    await drive(cdp, tmp);
  } finally {
    cdp.close();
    killGroup(chrome);
    await sleep(300);
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function drive(cdp, tmp) {
  const problems = [];
  cdp.on((method, p) => {
    if (method === "Runtime.exceptionThrown") problems.push(`exception: ${p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text}`);
    if (method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "assert")) problems.push(`console.${p.type}: ${p.args?.map((a) => a.value ?? a.description).join(" ")}`);
    if (method === "Log.entryAdded" && (p.entry.level === "error" || p.entry.source === "security")) {
      // Expected API answers (400 for a form error and so on) are not page problems; anything else is.
      if (p.entry.source === "network" && /^https?:\/\/[^/]+\/(rra\/)?api\//.test(p.entry.url ?? "")) return;
      problems.push(`${p.entry.source}: ${p.entry.text} ${p.entry.url ?? ""}`);
    }
  });
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("DOM.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });

  const evaluate = async (expr) => {
    const r = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${expr.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  const waitFor = async (expr, what, ms = 10000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await evaluate(expr)) return true; } catch {}
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${what}\n  at ${await evaluate("location.href").catch(() => "?")}\n  page text: ${(await evaluate("document.body && document.body.innerText").catch(() => "")).slice(0, 600)}`);
  };
  const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.innerText ?? "")`;
  const has = (sel, s) => `${text(sel)}.includes(${JSON.stringify(s)})`;
  const ready = `document.readyState === "complete" && !document.querySelector('#root .loading[aria-busy="true"], #root .skel')`;
  const pagesChecked = new Set();
  /** After each page settles: no console or CSP errors so far, and nothing wider than 360px. */
  const checkPage = async (label) => {
    step(`check ${label}`);
    await waitFor(ready, `${label} to finish loading`);
    // Measured against 360px, not innerWidth: a mobile viewport grows to fit wide content, which would hide it.
    const wide = await evaluate("Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - 360");
    ok(wide <= 0, `${label}: no sideways scroll at 360px (overflow ${wide}px)`);
    ok(!problems.length, `${label}: no console or CSP errors (${problems.join(" | ")})`);
    // Footer, Source and chase-list address links are at least 24px tall (WCAG 2.2 SC 2.5.8).
    const small = await evaluate(`[...document.querySelectorAll(".app-foot a, a.src, .chase-item h3 a")].filter((a) => a.offsetParent && a.getBoundingClientRect().height < 24).map((a) => a.textContent.trim().slice(0, 30) + " " + a.getBoundingClientRect().height + "px")`);
    ok(!small.length, `${label}: footer and inline links are at least 24px tall (${small.join(" | ")})`);
    // The logo sits inside a landmark, and the page has exactly one h1.
    ok(await evaluate(`[...document.querySelectorAll(".logo")].every((a) => !!a.closest("header, nav, main, footer, aside, [role]"))`), `${label}: logo is inside a landmark`);
    ok(await evaluate(`document.querySelectorAll("h1").length === 1`), `${label}: exactly one h1 (got ${await evaluate('document.querySelectorAll("h1").length')})`);
    problems.length = 0;
    pagesChecked.add(label.split(" ")[0]);
    if (process.env.SMOKE_SHOTS) {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      fs.mkdirSync(process.env.SMOKE_SHOTS, { recursive: true });
      fs.writeFileSync(path.join(process.env.SMOKE_SHOTS, `${label.replace(/[^a-z0-9]+/gi, "-")}.png`), Buffer.from(shot.data, "base64"));
    }
  };
  const goto = async (p, label, until) => {
    step(label);
    await cdp.send("Page.navigate", { url: BASE + p });
    await waitFor(until ?? "true", `${label}`);
    await checkPage(label);
  };
  /** Click, then wait for the new page (or state) to show up. */
  const click = (sel) => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error("no element ${sel.replace(/"/g, "'")}"); e.click(); return true; })()`);
  const fill = (sel, v) => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error("no element ${sel.replace(/"/g, "'")}"); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  const check = (sel) => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.checked = true; e.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  const at = (p) => `location.pathname + location.search === ${JSON.stringify(p)}`;
  const flash = (s) => `${text("#flash")}.includes(${JSON.stringify(s)})`;

  const today = TEST_TODAY;
  const minus = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
  const registered = minus(today, 25); // 28-day clock has 3 days left, so it is on the chase list
  const email = "sam@example.co.uk"; // the fake Google picker's "Sam Taylor"

  await goto("/rra/terms", "terms", has("main", "Terms and privacy"));
  ok(await evaluate(`!/\\bcompliant\\b/i.test(document.body.innerText)`), "terms page makes no compliance claim");
  ok(await evaluate(`/Published \\d{1,2} [A-Z][a-z]+ \\d{4}\\./.test(document.body.innerText) && !document.body.innerText.includes("{{") && !/draft/i.test(document.body.innerText)`), "terms page has a publish date and no draft banner or placeholders");
  ok(await evaluate(`document.body.innerText.includes("not legal or tax advice") && document.body.innerText.includes("PlainLab") && !/LEGAL_ENTITY|ADDRESS|Ltd\\b|Limited\\b/.test(document.body.innerText)`), "terms page names PlainLab only and keeps the not-advice line");
  ok(await evaluate(`document.body.innerText.includes("Your PlainLab account") && document.body.innerText.includes("We never get your Google password") && !/hashed password|password reset/i.test(document.body.innerText)`), "terms page describes the shared PlainLab account, not passwords");

  // Signed out: an app page sends you to the PlainLab sign-in page, which comes back after.
  // (Not checkPage: the launcher has its own tests, and keeps a second, hidden h1 for the signed-in view.)
  step("signed out → PlainLab sign-in");
  await cdp.send("Page.navigate", { url: BASE + "/rra/board" });
  await waitFor(`location.pathname === "/" && new URLSearchParams(location.search).get("next") === "/rra/board" && (document.querySelector("#google")?.getAttribute("href") ?? "").includes("next=")`, "PlainLab sign-in with next=/rra/board");
  ok(await evaluate(`document.querySelector("#google").getAttribute("href") === "/auth/google/start?next=" + encodeURIComponent("/rra/board")`), "Continue with Google carries next");

  // 1. Sign in with (fake) Google, then start RRA.
  problems.length = 0;
  await click("#google");
  await waitFor(`location.pathname === "/auth/fake-google/authorize" && [...document.querySelectorAll("button")].some((b) => b.textContent.includes("Sam Taylor"))`, "fake Google account picker");
  await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Sam Taylor")).click()`);
  await waitFor(`location.pathname === "/rra/" && !document.querySelector("#start").hidden`, "RRA Start page after signing in");
  ok(await evaluate(`new URLSearchParams(location.search).get("next") === "/rra/board"`), "Start page keeps the page you asked for");
  ok(await evaluate(`${text("#start-who")}.includes(${JSON.stringify(email)}) && document.querySelector("#agency").placeholder === "Sam Taylor"`), "Start page shows who is signed in and the default agency name");
  await checkPage("start");
  await click("#start button[type=submit]");
  await waitFor(has(".errsum", "problem"), "start error summary");
  ok(await evaluate(`document.querySelector("#terms").getAttribute("aria-invalid") === "true"`), "start: unticked terms is flagged");
  ok(await evaluate(`document.querySelector('label[for="terms"] a')?.getAttribute("href") === "/rra/terms"`), "start: the terms box links to the terms");
  await fill("#agency", "Browser Lettings");
  await check("#terms");
  await click("#start button[type=submit]");
  await waitFor(`${at("/rra/board")} && ${has("#root", "No properties yet")}`, "empty board after starting");
  ok(await evaluate(flash("Your agency is set up")), "starting shows a confirmation");
  await goto("/rra/", "start (already started)", at("/rra/board"));
  ok(await evaluate(`${text("#plan-note")}.includes("Trial, 14 days left.") && ${text("#plan-note")}.includes("Every feature is unlocked, with no limit, until the end of 31 Mar 2027.")`), `day 1: board shows the trial note (got ${await evaluate(text("#plan-note"))})`);
  ok(await evaluate(`${text(".app-foot")}.includes("never stores your GOV.UK password")`), "footer shows the never-stores note");
  await checkPage("board (empty)");
  await cdp.send("Page.navigate", { url: BASE + "/" }); // not goto: the launcher keeps hidden h1s (see above)
  await waitFor(`!document.querySelector("#who-bar").hidden && !!document.querySelector('[data-app="rra"] [data-open]:not([hidden])')`, "launcher (signed in)");
  ok(await evaluate(`${text('[data-app="rra"] [data-status]')} === "Trial, 14 days left"`), `launcher: day 1 counts today, as the board does (got ${await evaluate(text('[data-app="rra"] [data-status]'))})`);

  // 2. Add a landlord.
  await goto("/rra/landlord", "landlord (new)", "!!document.querySelector('#llform')");
  await fill("#name", "Ava Shah");
  await fill("#email", "ava@example.co.uk");
  await fill("#number", "l-1111-2222");
  await click("#llform button[type=submit]");
  await waitFor(`location.pathname === "/rra/landlord" && /id=\\d+/.test(location.search) && ${text("h1")} === "Ava Shah"`, "landlord page");
  ok(await evaluate(flash("Landlord added")), "landlord added message");
  await checkPage("landlord");

  // 3. Add a property for that landlord (and a second one with a new landlord added inline).
  await click('a[href^="/rra/property-new?landlord="]');
  await waitFor("location.pathname === '/rra/property-new' && !!document.querySelector('#details')", "add property form");
  await checkPage("property-new");
  ok(await evaluate(`document.querySelectorAll("#councils option").length === 154`), "council list has 154 councils");
  ok(await evaluate(`document.querySelector("#landlord").selectedOptions[0].text.startsWith("Ava Shah")`), "landlord is preselected");
  await click("#details button[type=submit]");
  await waitFor(has(".errsum", "problems"), "add property errors");
  await fill("#address", "1 Smoke Street, Birmingham");
  await fill("#postcode", "b1 1aa");
  await fill("#council", "Birmingham City Council");
  ok(await evaluate(`${text("#region")} === "West Midlands"`), "region is filled in from the council");
  await check("#let-let");
  await click("#details button[type=submit]");
  await waitFor(`location.pathname === "/rra/property" && ${has("h1", "1 Smoke Street")}`, "property page");
  ok(await evaluate(flash("Property added")), "property added message");
  const propertyUrl = await evaluate("location.pathname + location.search");
  await checkPage("property");

  await goto("/rra/property-new", "property-new (inline landlord)", "!!document.querySelector('#details')");
  await fill("#address", "2 Smoke Street, Coventry");
  await fill("#postcode", "CV1 1AA");
  await fill("#council", "Coventry City Council");
  await fill("#landlord", "__new");
  ok(await evaluate(`!document.querySelector("#newll").hidden`), "choosing Add a new landlord shows its fields");
  await fill("#nl-name", "Ben Ode");
  await fill("#nl-email", "ben@example.co.uk");
  await check("#let-becoming_let");
  await click("#details button[type=submit]");
  await waitFor(`location.pathname === "/rra/property" && ${has("h1", "2 Smoke Street")} && ${has("main", "Ben Ode")}`, "property with inline landlord");
  await checkPage("property (inline landlord)");

  // 4. Set "Property registered".
  await goto(propertyUrl, "property (status)", "!!document.querySelector('#status')");
  await check("#st-property_registered");
  ok(await evaluate(`!document.querySelector("#rv-reg").hidden`), "registered date field appears");
  await fill("#reg-on", registered);
  await fill("#pnum", "P-1234-5678");
  await click("#status button[type=submit]");
  await waitFor(flash("28-day clock started"), "status saved");
  await checkPage("property (registered)");
  ok(await evaluate(`${text(".page-head .badge")}.includes("Property registered")`), "status badge shows Property registered");
  ok(await evaluate(`${text(".facts")}.includes("3 days left")`), "28-day clock shows 3 days left");
  ok(await evaluate(`[...document.querySelectorAll("a.src")].every((a) => a.href.startsWith("https://www.gov.uk/") || a.href.startsWith("https://assets.publishing.service.gov.uk/"))`), "Source links go to GOV.UK");
  ok(await evaluate(`${text("#h-hist")} !== "" && ${text(".history")}.includes("Changed from Not started to Property registered")`), "status history lists the change");

  // 5. Chase list.
  await goto("/rra/account", "account", "!!document.querySelector('#acct')");
  await fill("#msg", "lettings@example.co.uk");
  await click("#acct button[type=submit]");
  await waitFor(flash("Account saved"), "account saved");
  await checkPage("account (saved)");
  await goto("/rra/chase", "chase", "!!document.querySelector('.chase-item')");
  const clockItem = `[...document.querySelectorAll(".chase-item")].find((li) => li.innerText.includes("1 Smoke Street"))`;
  ok(await evaluate(`${text("main")}.includes("28-day property record clock (1)") && !!${clockItem}`), "chase list has the property under the 28-day clock");
  ok(await evaluate(`${text("main")}.includes("Registration window closing or closed (1)") && /Window closed \\d+ days? ago/.test(${text("main")})`), "chase list has the closed-window property in group 1");
  const msg = await evaluate(`${clockItem}.querySelector("textarea").value`);
  ok(/^Hello Ava Shah,/.test(msg) && msg.includes("Browser Lettings") && /record is due by/.test(msg) && !/compliant/i.test(msg), `chaser message names the landlord, the due date and the agency (got ${JSON.stringify(msg.slice(0, 120))})`);
  ok(await evaluate(`/\\b2\\b/.test(${text(".app-tabs .count")}) || ${text(".app-tabs")}.includes("2 to chase")`), `nav shows the chase count (got ${await evaluate(text(".app-tabs .count"))})`);
  await evaluate(`${clockItem}.querySelector(".copy").click()`);
  await waitFor(`/Copied|copy it/.test(${clockItem}.querySelector(".copied").innerText)`, "copy feedback");
  problems.length = 0; // a headless clipboard refusal is not a page error
  ok(await evaluate(`!document.querySelector("form[action], a[href^='mailto:'].send")`), "chase list sends nothing");

  // 6. Fee.
  await goto("/rra/fees", "fees", "!!document.querySelector('#fee-out')");
  ok(await evaluate(`${text("main")}.includes("Estimate, from GOV.UK's formula") && !!document.querySelector("main a.src")`), "fees page says it is an estimate, with a Source link");
  await fill("#fee-date", "2026-12-15");
  await waitFor(`${text("#fee-out")} === "£5.34 (estimate)"`, "fee £5.34 for 15 Dec 2026");
  ok(true, "fee calculator gives £5.34 for 15 Dec 2026");
  await checkPage("fees (calculated)");

  // 7. Import a CSV (two good rows, one of them with a note; one bad row).
  const csvPath = path.join(tmp, "import.csv");
  fs.writeFileSync(csvPath, [
    "landlord_name,landlord_email,landlord_phone,landlord_number,address,postcode,council,let_status",
    'Cara Diaz,cara@example.co.uk,,,"3 Import Road, Leeds",LS1 1AA,Leeds City Council,let',
    // Ava is already saved without a phone: the row imports, with a note that her saved details were kept.
    'Ava Shah,ava@example.co.uk,0121 496 0000,,"4 Import Road, Leeds",LS1 1AB,Leeds City Council,not let',
    'Dan Ray,not-an-email,,,"5 Import Road, Leeds",LS1,Leeds Town,rented',
    "",
  ].join("\n"));
  await goto("/rra/import", "import", "!!document.querySelector('#file')");
  ok(await evaluate(`document.querySelector("#tpl").getAttribute("href") === "/rra/api/import/template.csv"`), "template download link");
  ok(await evaluate(`(() => { const r = document.querySelector(".steps .scroll"); return r.tabIndex === 0 && r.getAttribute("role") === "region" && /Template columns/.test(r.getAttribute("aria-label")); })()`), "N1: template columns table is a focusable, labelled region");
  // Real keyboard: Tab from the template link lands on the table, which shows a focus outline.
  await evaluate(`document.querySelector("#tpl").focus()`);
  for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  const n1 = await evaluate(`(() => { const r = document.querySelector(".steps .scroll"), cs = getComputedStyle(r); return [document.activeElement === r, r.matches(":focus-visible"), cs.outlineStyle, cs.outlineWidth].join(" "); })()`);
  ok(/^true true solid 3px$/.test(n1), `N1: Tab reaches the table region and it shows a 3px focus outline (got ${n1})`);
  await evaluate(`document.activeElement.blur()`);
  ok((await evaluate(`fetch("/rra/api/import/template.csv").then((r) => r.text())`)).replace(/^\uFEFF/, "").startsWith("landlord_name,landlord_email"), "template CSV has the columns");
  const { root } = await cdp.send("DOM.getDocument", { depth: 1 });
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#file" });
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: [csvPath] });
  await click("#up button[type=submit]");
  await waitFor(has("#root", "Check before importing"), "import review");
  await checkPage("import (review)");
  ok(await evaluate(`${text(".tally")}.replace(/\\s+/g, "") === "3rowsread2readytoimport1withproblems"`), `import tally (got ${await evaluate(text(".tally"))})`);
  ok(await evaluate(`${text("#root table")}.includes("Did you mean Leeds City Council?")`), "import lists row problems with a suggestion");
  ok(await evaluate(`${text("#import-warnings")}.includes("Row 3") && ${text("#import-warnings")}.includes("ava@example.co.uk already has no phone")`), `import review shows the kept-details note as non-blocking (got ${await evaluate(text("#import-warnings"))})`);
  // Capture the problems CSV instead of downloading it.
  const problemsCsv = await evaluate(`new Promise((res, rej) => {
    const make = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { URL.createObjectURL = make; blob.text().then(res, rej); return "about:blank"; };
    HTMLAnchorElement.prototype.click = function () { HTMLAnchorElement.prototype.click = click; };
    document.querySelector("#errcsv").click();
    setTimeout(() => rej(new Error("no problems file")), 5000);
  })`);
  ok(/^\uFEFF?row,landlord_name/.test(problemsCsv) && problemsCsv.includes("Dan Ray") && problemsCsv.includes("not-an-email") && /problem\r\n/.test(problemsCsv.split("\n")[0] + "\n"), `problems CSV has the bad row and a problem column (got ${JSON.stringify(problemsCsv.slice(0, 160))})`);
  await click("#go");
  await waitFor(has("#root", "Imported 2 properties"), "import done");
  ok(await evaluate(`${text("#root")}.includes("1 new landlord added, 1 matched by email")`), "import added one landlord and matched Ava");
  ok(await evaluate(`${text("#import-warnings")}.includes("This row's phone was not used")`), "import result repeats the kept-details note");
  await checkPage("import (done)");

  // 8. Export a CSV.
  await goto("/rra/board", "board", "!!document.querySelector('#count')");
  ok(await evaluate(`${text("#count")} === "Showing 4 of 4 properties"`), `board shows 4 properties (got ${await evaluate(text("#count"))})`);
  const exportAll = await evaluate(`fetch(document.querySelector("#export").href).then(async (r) => [r.headers.get("content-type"), await r.text()])`);
  ok(exportAll[0].startsWith("text/csv") && exportAll[1].split("\r\n").filter(Boolean).length === 5 && exportAll[1].includes("Fee estimate (GBP)"), `export has a header and 4 rows (got ${exportAll[1].split("\r\n").length} lines)`);
  await fill("#f-status", "property_registered");
  ok(await evaluate(`location.search.includes("status=property_registered") && ${text("#count")} === "Showing 1 of 4 properties"`), "status filter narrows the board and is kept in the URL");
  const exportOne = await evaluate(`fetch(document.querySelector("#export").href).then((r) => r.text())`);
  ok(exportOne.split("\r\n").filter(Boolean).length === 2 && exportOne.includes("1 Smoke Street"), "export follows the filters");
  await click("#clear");
  await click("#c-od");
  ok(await evaluate(`${text("#count")} === "Showing 0 of 4 properties" && ${has("#results", "No properties match")}`), "overdue chip with nothing overdue shows the no-match state");
  await click("#c-od");
  await click("#c-due30");
  // QA F1: the chip shows exactly chase group 1, closed windows included (2 Smoke Street, closed 14 Mar 2027).
  const group1 = await evaluate(`fetch("/rra/api/chase").then((r) => r.json()).then((d) => d.rows.filter((x) => x.group === "window").map((x) => x.address).sort())`);
  const chipRows = await evaluate(`[...new Set([...document.querySelectorAll("#results [data-addr], #results tbody th a")].map((e) => (e.getAttribute("data-addr") || e.textContent).trim()).filter((t) => /Street|Road/.test(t)))].sort()`);
  ok(await evaluate(`${text("#count")} === "Showing ${group1.length} of 4 properties"`) && group1.length === 1 && group1[0].startsWith("2 Smoke Street"), `due30 chip count equals chase group 1 (chip ${await evaluate(text("#count"))}, group 1 ${JSON.stringify(group1)}, rows ${JSON.stringify(chipRows)})`);
  await click("#c-due30");
  await checkPage("board (filters)");

  // 9. Archive, then undo.
  await goto(propertyUrl, "property (archive)", "!!document.querySelector('#archive')");
  await click("#archive");
  await waitFor(`${at("/rra/board")} && !!document.querySelector("#undo") && ${text("#count")} === "Showing 3 of 3 properties"`, "board after archiving");
  ok(await evaluate(`${text("#flash")}.includes("Archived 1 Smoke Street")`), "archive message names the property");
  await checkPage("board (archived one)");
  await click("#undo");
  await waitFor(`${flash("Restored")} && ${text("#count")} === "Showing 4 of 4 properties"`, "board after undo");
  await checkPage("board (undone)");
  // Archived filter, chase list without it, then restore from the property page.
  await goto(propertyUrl, "property (archive again)", "!!document.querySelector('#archive')");
  await click("#archive");
  await waitFor(`${at("/rra/board")} && !!document.querySelector("#undo")`, "archived again");
  await click("#c-arch");
  await waitFor(`location.search === "?archived=1" && ${text("#count")} === "Showing 1 of 1 archived property"`, "archived filter");
  await checkPage("board (archived filter)");
  await goto("/rra/chase", "chase (after archive)", "!!document.querySelector('#root .empty, #root .chase-item')");
  ok(await evaluate(`!${text("#root")}.includes("1 Smoke Street")`), "archived property leaves the chase list");
  await goto(propertyUrl, "property (archived)", "!!document.querySelector('#restore')");
  await checkPage("property (archived, read-only)");
  ok(await evaluate(`${text("#archived-note")}.includes("archived and read-only") && ${text("#restore")} === "Restore to edit"`), "archived property says it is read-only, with Restore to edit");
  ok(await evaluate(`!document.querySelector("#status") && !document.querySelector("#details") && !document.querySelector("#archive") && !document.querySelector("#root form, #root input, #root select, #root textarea")`), "archived property has no edit, status or archive controls");
  ok(await evaluate(`${text("#root")}.includes("1 Smoke Street, Birmingham") && ${text("#root")}.includes("Property registered")`), "archived property still shows its details and status");
  const ro = await evaluate(`(async () => {
    const id = new URLSearchParams(location.search).get("id");
    const a = await RRA.api("/properties/" + id, { method: "PATCH", body: { notes: "x" } });
    const b = await RRA.api("/properties/" + id + "/status", { body: { status: "not_started" } });
    const c = await RRA.api("/properties/" + id + "/archive", { body: {} });
    return [a.status, a.data.error, b.status, b.data.error, c.status, c.data.error].join(" ");
  })()`);
  ok(ro === "409 archived 409 archived 409 already_archived", `API refuses edits to an archived property (got ${ro})`);
  await click("#restore");
  await waitFor(`${flash("Restored")} && !!document.querySelector("#archive")`, "restored from the property page");
  await checkPage("property (restored)");

  // Other pages.
  await goto("/rra/landlords", "landlords", "!!document.querySelector('#landlord-list')");
  ok(await evaluate(`document.querySelectorAll("#landlord-list > li").length === 3`), "landlords list shows 3 landlords");
  await goto("/rra/property?id=999999", "property (not found)", has("#root", "can't find that property"));
  await goto("/rra/property?id=abc", "property (bad id)", has("#root", "can't find that property"));

  // Sign out (of every PlainLab app), then sign in again with an email code on the PlainLab sign-in page.
  // Sam signed up with Google; the same verified email links to the same account.
  await click("#signout");
  await waitFor(`location.pathname === "/" && !!document.querySelector("#email-form") && !document.querySelector("#signin").hidden`, "signed out to the PlainLab sign-in page");
  ok((await evaluate(`fetch("/rra/api/session").then((r) => r.json()).then((d) => d.signed_in)`)) === false, "signing out of RRA ends the PlainLab session");
  await cdp.send("Page.navigate", { url: BASE + "/rra/chase" });
  await waitFor(`location.pathname === "/" && new URLSearchParams(location.search).get("next") === "/rra/chase" && !!document.querySelector("#email-form")`, "sign-in page with next=/rra/chase");
  const codeFrom = log.length;
  await fill("#email", email);
  await evaluate(`document.querySelector("#email-form").requestSubmit()`);
  await waitFor(`!document.querySelector("#code-form").hidden`, "code form");
  const code = await codeFromLog(email, codeFrom);
  ok(!!code, "browser sign-in code is in the local mailer's output");
  problems.length = 0;
  await fill("#code", code ?? "");
  await evaluate(`document.querySelector("#code-form").requestSubmit()`);
  await waitFor(`${at("/rra/chase")} && !!document.querySelector("#root .empty, #root .chase-item")`, "signed in again, back on the chase list");
  await checkPage("chase (signed in again)");

  // Account: the PlainLab account, with sign out and sign out on every device.
  await goto("/rra/account", "account (sign-in)", "!!document.querySelector('#acct-signout-all')");
  ok(await evaluate(`${text("#main")}.includes("You sign in with your PlainLab account (" + ${JSON.stringify(email)} + ").") && !/reset password|change your password/i.test(${text("#root")}) && !document.querySelector('#root a[href*="forgot"]')`), "account names the PlainLab account and has no password section");

  await goto("/rra/unsubscribe?t=" + "0".repeat(32), "unsubscribe", "!!document.querySelector('#unsub')");
  await click("#unsub");
  await waitFor(has("#flash", "this link isn't valid"), "unsubscribe answer (an unknown token says so)");

  // 11. Day 15: the trial is over. 4 active properties, the free plan keeps 5.
  await restartServer(DAY_15);
  await goto("/rra/board", "board (day 15)", "!!document.querySelector('#count')");
  ok(await evaluate(`${text("#plan-note")}.includes("You're on the free plan: 4 of 5 active properties used. To go past 5, choose a plan.")`), `day 15: board shows the free-plan note (got ${await evaluate(text("#plan-note"))})`);
  const addOne = async (n) => {
    await goto("/rra/property-new", `property-new (day 15, #${n})`, "!!document.querySelector('#details')");
    await fill("#address", `${n} Plan Street, Leeds`);
    await fill("#postcode", "LS1 1AA");
    await fill("#council", "Leeds City Council");
    await evaluate(`(() => { const s = document.querySelector("#landlord"); s.value = [...s.options].find((o) => /^\\d+$/.test(o.value)).value; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await check("#let-let");
    await click("#details button[type=submit]");
  };
  await addOne(5);
  await waitFor(`location.pathname === "/rra/property" && ${has("h1", "5 Plan Street")}`, "5th property added on the free plan");
  await addOne(6);
  await waitFor(has("#flash", "Choose a plan to add more"), "paywall on the 6th property");
  await checkPage("property-new (paywall)");
  ok(await evaluate(`${text("#flash")}.includes("Your free plan covers 5 active properties") && document.querySelectorAll("#flash [data-plan]").length === 2 && document.activeElement?.id === "pw-h"`), "paywall explains the limit, lists both plans and takes focus");
  ok(await evaluate(`[...document.querySelectorAll("#flash [data-plan]")].every((b) => b.disabled) && ${text("#flash")}.includes("Plans aren't available to buy yet")`), "with no Polar settings, plan buttons are off and say so");
  const after = await evaluate(`(async () => {
    const b = await RRA.api("/board"); const id = b.data.rows[0].id;
    const e = await RRA.api("/properties/" + id, { method: "PATCH", body: { notes: "still editable" } });
    const x = await fetch("/rra/api/export.csv"); const c = await RRA.api("/billing/checkout", { body: { plan: "rra_150" } });
    return [b.data.rows.length, e.status, x.status, c.status, c.data.error].join(" ");
  })()`);
  ok(after === "5 200 200 503 billing_not_configured", `day 15 over the line: 5 rows readable, edit 200, export 200, checkout 503 without Polar (got ${after})`);
  await goto("/rra/account", "account (day 15)", "!!document.querySelector('#plan-body .plans')");
  ok(await evaluate(`${text("#plan-body")}.includes("Free plan: up to 5 active properties. You have 5 active properties.")`), `account shows the free plan (got ${await evaluate(text("#plan-body"))})`);
  ok(await evaluate(`document.querySelector("#reminders").checked === true`), "reminder emails are on by default (an unknown unsubscribe token changes nothing)");
  await click("#reminders");
  await click("#rem button[type=submit]");
  await waitFor(`${text("#live")}.includes("Reminder emails are off")`, "reminders turned off");
  ok((await evaluate(`RRA.api("/account").then((r) => r.data.reminders)`)) === false, "turning reminders off is saved");

  const expected = ["start", "terms", "board", "landlord", "property-new", "property", "account", "chase", "fees", "import", "landlords", "unsubscribe"];
  ok(expected.every((p) => pagesChecked.has(p)), `every page was checked (missing ${expected.filter((p) => !pagesChecked.has(p)).join(", ")})`);
}

// The sign-in page at / and noindex everywhere: the <meta> tag on the sign-in page and on one page of each
// app, and the X-Robots-Tag header on those, on static assets and on each app's API (Functions) responses.
async function launcherAndNoindexChecks() {
  const home = await fetch(`${BASE}/`);
  const html = await home.text();
  ok(home.status === 200 && html.includes('<h1 id="signin-h" tabindex="-1">Sign in to PlainLab</h1>'), `sign-in page at / (got ${home.status})`);
  const cards = [...html.matchAll(/<li class="app" data-app="[^"]+" data-path="([^"]+)">/g)].map((m) => m[1]);
  ok(JSON.stringify(cards) === JSON.stringify(["/rra/", "/short-lets/", "/cbam/"]), `sign-in page has a card for each app (got ${cards.join(", ")})`);
  ok(html.includes('href="https://plainlab.dev/"') && html.includes('<span class="lab">Lab</span>'), "sign-in page links back to plainlab.dev and shows the wordmark");
  for (const [url, page] of [["/", true], ["/rra/", true], ["/short-lets/", true], ["/cbam/", true], ["/assets/plainlab-ui.css", false], ["/assets/launcher.css", false], ["/assets/launcher.js", false], ["/assets/google-g.png", false], ["/favicon.svg", false], ["/assets/fonts/outfit-latin-wght.woff2", false], ["/rra/api/meta", false], ["/short-lets/api/meta", false], ["/cbam/api/meta", false], ["/cbam/api/me", false], ["/api/me", false]]) {
    const res = await fetch(BASE + url);
    const body = await res.text();
    ok(res.headers.get("x-robots-tag") === "noindex", `X-Robots-Tag: noindex on ${url} (${res.status}, got ${res.headers.get("x-robots-tag")})`);
    if (page) ok(/<meta name="robots" content="noindex/.test(body), `<meta name="robots" content="noindex"> on ${url}`);
  }
}

try {
  if (!(await ready())) throw new Error(`wrangler pages dev did not start:\n${log}`);
  await launcherAndNoindexChecks();
  await apiChecks();
  await browserChecks();
} catch (e) {
  failures++;
  console.error(e.message ?? e);
} finally {
  stop();
}

if (failures) console.error(log.split("\n").filter((l) => /error|Error/.test(l)).slice(0, 20).join("\n"));
console.log(`app smoke: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
