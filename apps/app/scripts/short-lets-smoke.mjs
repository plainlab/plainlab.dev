#!/usr/bin/env node
// End-to-end check of PlainLab Short-lets under `wrangler pages dev` with a throwaway local D1: applies
// the accounts' and both apps' migrations, then signs in to the shared PlainLab account with an email
// code (locally the email is printed to the server log), starts Short-lets, adds a Scottish property
// (Highland, a verified council), saves a licence and a certificate, reads the property page and
// dashboard, downloads the .ics and CSV, checks account scoping (a second account signed in through the
// localhost-only fake Google, FAKE_GOOGLE=1), CSRF and origin rejection, deletes the property, signs out
// and back in with Google (same email, same data). "Today" is pinned with the localhost-only
// SHORTLETS_TEST_TODAY binding: day 1 of the 14-day trial (no limit), then the server restarts on day 15
// (free plan: 1 property; adding a 2nd shows the paywall, while data over the line stays readable,
// editable and exportable). Then, in headless Chrome: signed out, the app sends the browser to the
// launcher with ?next=; terms, privacy and unsubscribe work signed out; a failed session check shows
// "We couldn't reach PlainLab" with Try again, never the launcher; sign-in by email code on the launcher
// comes back to #/start, then the dashboard; keyboard focus on first load (the skip link is the first Tab
// stop); sign-in again through the fake Google picker; the free plan's note, paywall and account; sign
// out on every device. Stops the server and leaves nothing running or on disk. SHORTLETS_SMOKE_BROWSER=0
// skips the Chrome part; CHROME_PATH picks the browser (default: Google Chrome, Chromium or
// Playwright's Chromium). Sign-in codes are limited to 5 per network address per 15 minutes, so this
// asks for 4 (3 here, 1 in Chrome) and signs the other accounts in with the fake Google.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.resolve(app, "../../node_modules/.bin/wrangler");
const state = fs.mkdtempSync(path.join(os.tmpdir(), "plainlab-shortlets-smoke-"));
let passes = 0;
let failures = 0;
const ok = (cond, msg) => { if (cond) passes++; else { failures++; console.error(`FAIL ${msg}`); } };

const port = await new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const BASE = `http://localhost:${port}`;

// Start day is day 1 of the 14-day trial; day 15 is the first day on the free plan.
const DAY_1 = "2027-01-04";
const DAY_15 = "2027-01-18";

for (const db of ["plainlab_accounts", "rra_app", "shortlets_app"]) execFileSync(wrangler, ["d1", "migrations", "apply", db, "--local", "--persist-to", state], { cwd: app, stdio: "ignore" });
let server = null;
let log = "";
function startServer(today) {
  server = spawn(wrangler, ["pages", "dev", "dist", "--port", String(port), "--persist-to", state, "--binding", `SHORTLETS_TEST_TODAY=${today}`, "--binding", "FAKE_GOOGLE=1"], { cwd: app, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
    try { await fetch(`${BASE}/short-lets/api/meta`); await sleep(250); } catch { break; }
  }
  startServer(today);
  if (!(await ready())) throw new Error(`wrangler pages dev did not restart:\n${log.slice(-2000)}`);
}
startServer(DAY_1);
let chrome = null;
const killGroup = (p) => { if (p) try { process.kill(-p.pid, "SIGTERM"); } catch {} };
const stop = () => { killGroup(chrome); killGroup(server); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.on("exit", () => { stop(); fs.rmSync(state, { recursive: true, force: true }); });
process.on("SIGINT", () => process.exit(130));

async function ready() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/short-lets/api/meta`)).ok) return true; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const jar = { cookie: "", csrf: "" };
// free@ is signed in by the API part and used again by the Chrome part (sign out on every device).
const free = { cookie: "", csrf: "" };
/** Any same-origin request: `p` is a path from the site root. */
async function req(p, { method, body, origin = BASE, as = jar, token } = {}) {
  const headers = { origin };
  if (as.cookie) headers.cookie = as.cookie;
  const t = token ?? as.csrf;
  if (t) headers["x-csrf-token"] = t;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE}${p}`, { method: method ?? (body ? "POST" : "GET"), headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { res, data, text };
}
const api = (p, opts) => req(`/short-lets/api${p}`, opts);
const sidFrom = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("__Host-plainlab_sid=")) ?? "";
const escRe = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The latest sign-in code the local console mailer printed for `email` after log offset `from`. */
async function codeFor(email, from) {
  const re = new RegExp(`\\[mail:signin_code\\] to ${escRe(email)}: (\\d{6}) is your PlainLab sign-in code`, "g");
  for (let i = 0; i < 40; i++) {
    const all = [...log.slice(from).matchAll(re)];
    if (all.length) return all.at(-1)[1];
    await sleep(250);
  }
  return null;
}
/** Signs `as` in to the PlainLab account with an email code (one of the 5 codes per 15 minutes). */
async function emailSignIn(email, as) {
  const from = log.length;
  const start = await req("/api/auth/email/start", { body: { email }, as: {} });
  if (start.res.status !== 200) throw new Error(`email/start for ${email}: ${start.res.status} ${start.text}`);
  const code = await codeFor(email, from);
  if (!code) throw new Error(`no sign-in code for ${email} in the server log`);
  const r = await req("/api/auth/email/verify", { body: { email, code }, as: {} });
  as.cookie = sidFrom(r.res);
  as.csrf = r.data?.csrf ?? "";
  return r;
}
/** Signs `as` in through the fake Google: Sam Taylor, or "Use another account" with `email`. */
async function googleSignIn(as, { email, name = "", verified = true } = {}) {
  const startRes = await fetch(`${BASE}/auth/google/start?next=${encodeURIComponent("/short-lets/")}`, { redirect: "manual" });
  const flow = startRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const authorize = new URL(startRes.headers.get("location") ?? "", BASE);
  if (authorize.pathname !== "/auth/fake-google/authorize") throw new Error(`Google start went to ${authorize}`);
  const page = await (await fetch(authorize)).text();
  const form = new URLSearchParams();
  const unesc = (v) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const seen = new Set();
  for (const m of page.matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)">/g)) if (m[1] !== "account" && !seen.has(m[1])) { seen.add(m[1]); form.set(m[1], unesc(m[2])); }
  if (email) { form.set("account", "custom"); form.set("name", name); form.set("email", email); if (verified) form.set("verified", "1"); }
  else form.set("account", "sam");
  const picked = await fetch(authorize, { method: "POST", headers: { origin: BASE, "content-type": "application/x-www-form-urlencoded" }, body: form.toString(), redirect: "manual" });
  const callback = new URL(picked.headers.get("location") ?? "", BASE);
  const back = await fetch(callback, { headers: { cookie: flow }, redirect: "manual" });
  as.cookie = sidFrom(back);
  const me = await req("/api/me", { as });
  as.csrf = me.data?.csrf ?? "";
  return { res: back, location: back.headers.get("location") ?? "", me: me.data };
}
/** Starts Short-lets for a signed-in account (agrees to the terms). */
const startApp = (as) => api("/start", { body: { terms: true }, as });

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
    this.handlers = [];
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message)); else res(m.result);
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
  if (process.env.SHORTLETS_SMOKE_BROWSER === "0") { console.log("short-lets smoke: browser part skipped (SHORTLETS_SMOKE_BROWSER=0)"); return; }
  const bin = findChrome();
  if (!bin) { ok(false, "Chrome not found: set CHROME_PATH, or SHORTLETS_SMOKE_BROWSER=0 to skip the browser part"); return; }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "plainlab-shortlets-smoke-chrome-"));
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

async function drive(cdp) {
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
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
    throw new Error(`timed out waiting for ${what}; page text: ${(await evaluate("document.body && document.body.innerText").catch(() => "")).slice(0, 400)}`);
  };
  const h1Is = (t) => `(document.querySelector("#main h1")?.textContent ?? "") === ${JSON.stringify(t)}`;
  const active = `(() => { const a = document.activeElement; return a ? a.tagName + (a.className ? "." + a.className : "") + " " + (a.textContent || "").trim().slice(0, 30) : "none"; })()`;
  const load = async (url) => { await cdp.send("Page.navigate", { url }); await sleep(200); };
  const tab = async () => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  };

  const onLauncher = (hash) => `location.pathname === "/" && new URLSearchParams(location.search).get("next") === ${JSON.stringify("/short-lets/" + hash)}`;
  const clickText = (sel, text) => evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.includes(${JSON.stringify(text)})); if (!b) return false; b.click(); return true; })()`);

  // Signed out, the app sends the browser to the launcher, which will bring it back to the same screen.
  await load(`${BASE}/short-lets/#/property/1`);
  await waitFor(onLauncher("#/property/1"), "the launcher with ?next=/short-lets/#/property/1");
  ok(true, "signed out: /short-lets/#/property/1 → /?next=/short-lets/#/property/1");
  for (const old of ["#/signin", "#/signup", "#/forgot", "#/reset/abc"]) {
    await load(`${BASE}/short-lets/${old}`);
    await waitFor(onLauncher(old), `the launcher for the old ${old}`);
  }
  ok(true, "signed out: the old sign-in, sign-up, forgot and reset screens go to the launcher");

  // Terms and privacy work signed out: published date, no draft banner or placeholders, the right text.
  await load(`${BASE}/short-lets/#/terms`);
  for (const [hash, h1, must] of [
    ["#/terms", "Terms", ["It is not legal or tax advice.", "£9 a month or £79 a year", "stays readable, editable and exportable", "sign-in codes you ask for"]],
    ["#/privacy", "Privacy notice", ["Resend delivers our emails", "Polar takes payments", "It is not legal or tax advice.", "Your PlainLab account: your email address and name", "Google account ID", "We never get your Google password", "each app keeps its own data"]],
  ]) {
    await evaluate(`location.hash = ${JSON.stringify(hash)}`);
    await waitFor(h1Is(h1), `the ${h1} page`);
    const body = await evaluate(`document.body.innerText`);
    ok(/Published \d{1,2} [A-Z][a-z]+ \d{4}\./.test(body) && !/draft|not yet reviewed|\{\{|password reset|hashed password/i.test(body) && must.every((m) => body.includes(m)), `${h1} (signed out): published date, no draft text, placeholders or passwords, says ${must.join(" / ")}`);
    ok(await evaluate(`location.pathname === "/short-lets/" && !!document.querySelector('#main .crumbs a[href^="/?next="]')`), `${h1} (signed out): stays put, with a sign-in link to the launcher`);
  }
  await evaluate(`location.hash = "#/unsubscribe/${"0".repeat(32)}"`);
  await waitFor(h1Is("This unsubscribe link isn't valid"), "the unsubscribe screen (a token that matches no account says so)");
  ok(await evaluate(`location.pathname === "/short-lets/"`), "unsubscribe link page answers signed out");

  // QA M2: only a 200 from the session check is an answer. A 500 or a network failure shows the
  // "couldn't reach" state with Try again, and never sends the browser off to the launcher.
  let mode = "pass";
  cdp.on((method, p) => {
    if (method !== "Fetch.requestPaused") return;
    const id = p.requestId;
    if (mode === "500") cdp.send("Fetch.fulfillRequest", { requestId: id, responseCode: 500, responseHeaders: [{ name: "content-type", value: "application/json" }], body: Buffer.from('{"error":"server_error"}').toString("base64") });
    else if (mode === "fail") cdp.send("Fetch.failRequest", { requestId: id, errorReason: "ConnectionRefused" });
    else cdp.send("Fetch.continueRequest", { requestId: id });
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*/short-lets/api/session*", requestStage: "Request" }] });
  for (const [m, label] of [["500", "a 500"], ["fail", "a network failure"]]) {
    mode = m;
    await load(`${BASE}/short-lets/?check=${m}#/account`);
    await waitFor(h1Is("We couldn't reach PlainLab"), `the couldn't-reach screen after ${label}`);
    ok(await evaluate(`location.pathname === "/short-lets/" && !document.querySelector("#main input, #main form") && !!document.querySelector('#main [role="alert"] button[data-action="recheck"]')`), `${label} from the session check: couldn't-reach state with Try again, still on /short-lets/`);
  }
  // Try again while the session check still fails stays on the error, focused on its heading.
  mode = "500";
  await evaluate(`document.querySelector('[data-action="recheck"]').click()`);
  await waitFor(`!!document.querySelector('[data-action="recheck"]') && !document.querySelector('[data-action="recheck"]').disabled && document.activeElement === document.querySelector("#main h1")`, "the error again after a failed retry");
  ok(await evaluate(h1Is("We couldn't reach PlainLab")), "Try again with the API still failing keeps the couldn't-reach state");
  // Once the API answers (signed out), Try again goes to the launcher.
  mode = "pass";
  await evaluate(`document.querySelector('[data-action="recheck"]').click()`);
  await waitFor(onLauncher("#/account"), "the launcher after Try again");
  ok(true, "Try again with the API back and signed out → the launcher with ?next=/short-lets/#/account");
  await cdp.send("Fetch.disable");

  // Sign in on the launcher with an email code: back to /short-lets/, which asks to start the app.
  const newEmail = "new@example.co.uk";
  await waitFor(`!!document.querySelector("#email-form") && !document.querySelector("#signin").hidden`, "the launcher's email form");
  const from = log.length;
  await evaluate(`(() => { document.querySelector("#email").value = ${JSON.stringify(newEmail)}; document.querySelector("#email-form").requestSubmit(); return true; })()`);
  await waitFor(`!document.querySelector("#code-form").hidden`, "the code form");
  const code = await codeFor(newEmail, from);
  ok(!!code, "the launcher's code email is in the server log");
  await evaluate(`(() => { document.querySelector("#code").value = ${JSON.stringify(code ?? "")}; document.querySelector("#code-form").requestSubmit(); return true; })()`);
  await waitFor(`location.pathname === "/short-lets/" && location.hash === "#/start" && ${h1Is("Start Short-lets")}`, "#/start after the email code");
  ok(true, "email code on the launcher → back to /short-lets/ → #/start (not started yet)");
  // QA M1: on first load nothing grabs focus, so the first Tab lands on the skip link.
  ok(await evaluate(`document.activeElement === document.body`), `first load leaves focus on the page (got ${await evaluate(active)})`);
  await tab();
  ok(await evaluate(`document.activeElement?.classList.contains("skip")`), `first Tab stop is the skip link (got ${await evaluate(active)})`);
  ok(await evaluate(`document.querySelector('#main a[href="#/terms"]') !== null && document.querySelector('#main a[href="#/privacy"]') !== null && document.querySelector("#nav").hidden && document.querySelector("#who-email").textContent === ${JSON.stringify(newEmail)}`), "#/start links the terms and privacy notice, hides the app nav and shows who is signed in");
  // A data screen while not started goes back to #/start.
  await evaluate(`location.hash = "#/export"`);
  await waitFor(`location.hash === "#/start" && ${h1Is("Start Short-lets")}`, "#/start again");
  ok(true, "not started: #/export → #/start");
  // Without the box ticked: the error summary takes focus.
  await evaluate(`document.querySelector("#start-form").requestSubmit()`);
  await waitFor(`!!document.querySelector("#errsum")`, "the terms error");
  ok(await evaluate(`document.activeElement?.id === "errsum" && document.querySelector("#terms-err")?.innerText.includes("Tick the box to agree to the terms and privacy notice.") && document.querySelector("#terms").getAttribute("aria-invalid") === "true"`), "start without the box: error summary focused, field error on the checkbox");
  await evaluate(`(() => { document.querySelector("#terms").click(); document.querySelector("#start-form").requestSubmit(); return true; })()`);
  await waitFor(h1Is("Your properties"), "the dashboard after Start");
  ok(await evaluate(`location.hash === "#/dashboard" && document.querySelector(".flash")?.innerText.includes("Add your first property.") && !document.querySelector("#nav").hidden`), "Start Short-lets → dashboard with \"Add your first property.\" and the nav");
  ok(await evaluate(`document.activeElement === document.querySelector("#main h1")`), `route change focuses the h1 (got ${await evaluate(active)})`);
  ok(await evaluate(`(() => { const e = document.querySelector("#main .empty"); return !!e && e.querySelector("h2")?.textContent === "Add your first property" && document.querySelectorAll('#main a.btn[href="#/add"]').length === 1 && !document.querySelector("#main .rows-dated"); })()`), "no properties: an empty state with one Add a property action");
  // Started: the old screens and #/start go to the dashboard.
  await evaluate(`location.hash = "#/signin"`);
  await waitFor(`location.hash === "#/dashboard" && ${h1Is("Your properties")}`, "the dashboard for the old #/signin");
  await evaluate(`location.hash = "#/start"`);
  await waitFor(`location.hash === "#/dashboard" && ${h1Is("Your properties")}`, "the dashboard for #/start once started");
  ok(true, "started: #/signin and #/start → #/dashboard");

  // Account: signed in with the PlainLab account, no password panel. Sign out → the launcher.
  await evaluate(`location.hash = "#/account"`);
  await waitFor(h1Is("Account"), "the account screen");
  const acct = await evaluate(`document.querySelector("#main").innerText`);
  ok(acct.includes(`You sign in with your PlainLab account (${newEmail}).`) && !/password/i.test(acct) && !(await evaluate(`!!document.querySelector('a[href="#/forgot"]')`)), "account: says which PlainLab account, no password panel");
  ok(await evaluate(`!!document.querySelector('#main [data-action="signout"]') && !!document.querySelector('#main [data-action="signout-all"]')`), "account: Sign out and Sign out on every device");
  await evaluate(`document.querySelector('#main [data-action="signout"]').click()`);
  await waitFor(`location.pathname === "/" && !document.querySelector("#signin").hidden`, "the launcher's sign-in after Sign out");
  ok(await evaluate(`fetch("/short-lets/api/session").then((r) => r.json()).then((d) => d.signed_in === false)`), "Sign out ends the PlainLab session");

  // Sign in again through the fake Google picker. Sam Taylor is another account, not started yet.
  await load(`${BASE}/short-lets/#/dashboard`);
  await waitFor(onLauncher("#/dashboard"), "the launcher");
  await waitFor(`!!document.querySelector("#google") && document.querySelector("#google").getAttribute("href").includes("next=")`, "Continue with Google");
  await evaluate(`document.querySelector("#google").click()`);
  await waitFor(`location.pathname === "/auth/fake-google/authorize"`, "the fake Google picker");
  ok(await clickText("button", "Sam Taylor"), "the fake Google picker offers Sam Taylor");
  await waitFor(`location.pathname === "/short-lets/" && location.hash === "#/start" && ${h1Is("Start Short-lets")}`, "#/start for Sam");
  ok(await evaluate(`document.querySelector("#who-email").textContent === "sam@example.co.uk"`), "Google as Sam Taylor → back to /short-lets/ → #/start (a new account)");
  await evaluate(`document.querySelector('#who [data-action="signout"]').click()`);
  await waitFor(`location.pathname === "/" && !document.querySelector("#signin").hidden`, "the launcher after Sam signs out");

  // Day 15 as free@ (1 property, the free plan's limit), signed in through "Use another account" with the
  // same email: the same account and data. Then the note, the paywall on the 2nd property, and account.
  await load(`${BASE}/short-lets/#/dashboard`);
  await waitFor(onLauncher("#/dashboard"), "the launcher");
  await waitFor(`!!document.querySelector("#google") && document.querySelector("#google").getAttribute("href").includes("next=")`, "Continue with Google");
  await evaluate(`document.querySelector("#google").click()`);
  await waitFor(`location.pathname === "/auth/fake-google/authorize" && !!document.querySelector("#email")`, "the fake Google picker");
  ok(await evaluate(`document.querySelector('input[name="verified"]').checked`), "fake Google: verified is ticked by default");
  await evaluate(`(() => { document.querySelector("#name").value = "Free Host"; document.querySelector("#email").value = "free@example.co.uk"; document.querySelector("#email").form.requestSubmit(); return true; })()`);
  await waitFor(h1Is("Your properties"), "the dashboard after Google sign-in as free@");
  ok(await evaluate(`location.hash === "#/dashboard" && document.querySelector("#who-email").textContent === "free@example.co.uk"`), "Google with the same email → straight to the dashboard of the started account");
  const note = await evaluate(`document.querySelector("#plan-note")?.innerText ?? ""`);
  ok(note.includes("You're on the free plan: 1 of 1 property used. Adding more needs a plan."), `day 15: dashboard shows the free-plan note (got ${note})`);
  const dashRow = await evaluate(`JSON.stringify((() => {
    const rows = [...document.querySelectorAll("#main ul.rows-dated > li")];
    const li = rows[0], tile = li?.querySelector(".date-tile"), badge = li?.querySelector(".badge");
    return { n: rows.length, hidden: tile?.getAttribute("aria-hidden"), tile: tile?.className, badge: badge?.className, words: badge?.textContent, link: li?.querySelector("a.row-link")?.getAttribute("href"), text: li?.innerText ?? "" };
  })())`);
  const dr = JSON.parse(dashRow);
  const tileFits = { "date-tile is-bad": ["badge badge-bad", "Overdue"], "date-tile": ["badge badge-warn", "Due soon"], "date-tile is-ok": ["badge badge-ok badge-done", "In date"], "date-tile is-none": ["badge badge-neutral", "No date entered"] }[dr.tile];
  ok(dr.n === 1 && dr.hidden === "true" && !!tileFits && dr.badge === tileFits[0] && dr.words === tileFits[1] && /^#\/property\/\d+$/.test(dr.link ?? "") && !dr.text.includes(" · ") && (dr.tile === "date-tile is-none" || /Due (today, )?\d{1,2} [A-Z][a-z]+ \d{4}/.test(dr.text)), `dashboard: one dated row with an aria-hidden tile, a matching badge with words and a link (got ${dashRow})`);
  await evaluate(`location.hash = "#/add"`);
  await waitFor(`!!document.querySelector("#prop-form")`, "the add form");
  await evaluate(`(() => {
    const f = document.querySelector("#prop-form");
    document.querySelector("#n-scotland").click();
    f.name.value = "Second Cottage"; f.address1.value = "2 Shore Road"; f.postcode.value = "IV99 9ZZ"; f.max_guests.value = "4";
    const c = document.querySelector("#council-sc"); c.value = "Highland Council"; c.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector("#lt-secondary_letting").click();
    f.requestSubmit(); return true;
  })()`);
  await waitFor(`!!document.querySelector("#pw-h")`, "the paywall on the 2nd property");
  ok(await evaluate(`document.activeElement?.id === "pw-h" && document.querySelectorAll(".paywall [data-plan]").length === 3 && [...document.querySelectorAll(".paywall [data-plan]")].every((b) => b.disabled) && document.querySelector(".paywall").innerText.includes("Plans aren't available to buy yet")`), "paywall takes focus, lists 3 plans, and says plans aren't on sale without Polar settings");
  ok(await evaluate(`document.querySelector("#name").value === "Second Cottage"`), "the form keeps what was typed behind the paywall");
  await evaluate(`location.hash = "#/account"`);
  await waitFor(h1Is("Account"), "the account screen");
  const plan = await evaluate(`document.querySelector("#plan-body")?.innerText ?? ""`);
  ok(plan.includes("Free plan: 1 property with reminder emails. You have 1 property."), `account shows the free plan (got ${plan.slice(0, 120)})`);
  await evaluate(`document.querySelector("#reminders").click()`);
  await waitFor(`document.querySelector("#live").textContent.includes("Reminder emails are off")`, "reminders turned off");
  ok(true, "reminders can be turned off from Account");

  // Sign out on every device: ends this browser's session and the one the API part made for free@.
  ok((await api("/session", { as: free })).data?.signed_in === true, "free@'s other session is signed in before");
  await evaluate(`document.querySelector('#main [data-action="signout-all"]').click()`);
  await waitFor(`location.pathname === "/" && !document.querySelector("#signin").hidden`, "the launcher after Sign out on every device");
  ok((await api("/session", { as: free })).data?.signed_in === false, "Sign out on every device ends free@'s other sessions too");
}

try {
  if (!(await ready())) throw new Error(`wrangler pages dev did not start:\n${log}`);

  // Static app shell
  const page = await fetch(`${BASE}/short-lets/`);
  const html = await page.text();
  ok(page.status === 200 && html.includes("PlainLab Short-lets") && html.includes('src="app.js"'), "/short-lets/ page is served");
  const csp = page.headers.get("content-security-policy") ?? "";
  ok(csp.includes("script-src 'self'") && csp.includes("style-src 'self'") && !/unsafe-inline|https?:/.test(csp), "same-origin CSP on /short-lets/");
  ok(!/<script>|style="|<style/.test(html), "no inline script or style in the page");
  for (const f of ["/short-lets/app.js", "/short-lets/app.css", "/assets/plainlab-ui.css", "/assets/fonts/outfit-latin-wght.woff2", "/favicon.svg"]) ok((await fetch(`${BASE}${f}`)).status === 200, `${f} is served`);
  const uiAt = html.indexOf('href="/assets/plainlab-ui.css"'), appAt = html.indexOf('href="app.css"');
  ok(uiAt > 0 && appAt > uiAt, "the page loads the shared plainlab-ui.css before its own app.css");
  ok(html.includes('href="/favicon.svg"') && /<link rel="preload" href="\/assets\/fonts\/outfit-latin-wght\.woff2" as="font" type="font\/woff2" crossorigin>/.test(html), "the page uses the shared favicon and preloads the shared font");
  ok(!html.includes("/design/") && !/[\u2190\u2192]/.test(html), "the page doesn't link the design folder or use arrows");
  ok((await fetch(`${BASE}/rra/`)).status === 200, "RRA app still served alongside");

  const meta = await api("/meta");
  ok(meta.data?.councils?.length === 32 && meta.data.councils.find((c) => c.name === "Highland Council")?.verified === true, "meta lists 32 councils, Highland verified");

  // 1. Sign in to the PlainLab account with an email code, then start Short-lets
  ok((await api("/session", { as: {} })).data?.signed_in === false, "signed out: /session says signed_in false");
  ok((await api("/dashboard", { as: {} })).res.status === 401, "signed out: data routes → 401");
  const wrongCode = await req("/api/auth/email/verify", { body: { email: "host@example.co.uk", code: "000000" }, as: {} });
  ok(wrongCode.res.status === 400 && wrongCode.data?.error === "code_invalid", `a code that was never sent is refused (got ${wrongCode.res.status} ${wrongCode.text})`);
  const signin = await emailSignIn("host@example.co.uk", jar);
  const setCookie = signin.res.headers.getSetCookie().find((c) => c.startsWith("__Host-plainlab_sid=")) ?? "";
  ok(signin.res.status === 200 && !!jar.cookie && !!jar.csrf, `email code signs in (got ${signin.res.status} ${signin.text})`);
  ok(/HttpOnly/.test(setCookie) && /Secure/.test(setCookie) && /SameSite=Lax/.test(setCookie) && /Path=\//.test(setCookie) && !/Domain=/i.test(setCookie), "session cookie is __Host-plainlab_sid, HttpOnly, Secure, SameSite=Lax, host-only");
  const before = await api("/session");
  ok(before.data?.signed_in === true && before.data.started === false && before.data.user?.email === "host@example.co.uk" && before.data.csrf === jar.csrf, `signed in, not started (got ${before.text})`);
  const notStarted = await api("/dashboard");
  ok(notStarted.res.status === 409 && notStarted.data?.error === "not_started", `not started: data routes → 409 not_started (got ${notStarted.res.status})`);
  const noTerms = await api("/start", { body: { terms: false } });
  ok(noTerms.res.status === 400 && noTerms.data?.errors?.terms === "Tick the box to agree to the terms and privacy notice.", `start without the terms box → 400 (got ${noTerms.res.status} ${noTerms.text})`);
  ok((await api("/start", { body: { terms: true }, token: "-" })).res.status === 403, "start with a wrong CSRF token → 403");
  const started = await startApp(jar);
  ok(started.res.status === 201 && started.data?.started === true, `start → 201 the first time (got ${started.res.status} ${started.text})`);
  ok((await startApp(jar)).res.status === 200, "start again → 200");
  ok((await api("/session")).data?.started === true, "/session says started");

  const empty = await api("/dashboard");
  ok(empty.data?.counts?.total === 0, "new account has no properties");

  // 2. Add a Scottish property
  const noCsrf = await api("/properties", { body: { name: "X" }, token: "-" });
  ok(noCsrf.res.status === 403, `wrong CSRF token → 403 (got ${noCsrf.res.status})`);
  const evil = await api("/properties", { body: { name: "X" }, origin: "https://evil.example" });
  ok(evil.res.status === 403, `foreign origin → 403 (got ${evil.res.status})`);
  const bad = await api("/properties", { body: { name: "", nation: "scotland", address1: "", postcode: "nope", council: "Atlantis", max_guests: "0" } });
  ok(bad.res.status === 400 && ["name", "address1", "postcode", "council", "max_guests", "let_type"].every((k) => bad.data?.errors?.[k]), `invalid property → 400 with field errors (got ${bad.text})`);
  const prop = await api("/properties", { body: { name: "Loch View", nation: "scotland", address1: "1 Shore Road", town: "Ullapool", postcode: "iv999zz", council: "Highland Council", max_guests: "4", let_type: "secondary_letting" } });
  ok(prop.res.status === 201 && prop.data?.property?.postcode === "IV99 9ZZ", `property created, postcode tidied (got ${prop.res.status} ${prop.text})`);
  const id = prop.data?.property?.id;
  ok(prop.data?.council_card?.state === "verified" && prop.data.council_card.submit_before !== null, "Highland shows the verified card with the submit-before quote");

  // 3. Licence and certificate
  const lic = await api(`/properties/${id}/licence`, { method: "PUT", body: { status: "licensed", licence_number: "HI-12345-F", issue_date: "2024-01-18", expiry_date: "2027-01-18" } });
  ok(lic.res.status === 200 && lic.data?.licence?.expiry_label === "18 Jan 2027", `licence saved (got ${lic.res.status} ${lic.text})`);
  const gas = await api(`/properties/${id}/certificates/gas`, { method: "PUT", body: { date: "2027-06-30", note: "Boiler service with it" } });
  ok(gas.res.status === 200 && gas.data?.message === "Gas safety certificate date saved.", `certificate saved (got ${gas.res.status} ${gas.text})`);

  // 4. Dashboard
  const dash = await api("/dashboard");
  const row = dash.data?.properties?.[0];
  ok(dash.data?.counts?.total === 1 && dash.data.counts.dates === 2, `dashboard counts (got ${JSON.stringify(dash.data?.counts)})`);
  ok(row?.next?.what === "Licence" && row.next.date === "2027-01-18" && typeof row.next.status?.badge === "string", `dashboard shows the licence as next date (got ${JSON.stringify(row?.next)})`);

  // Another account can't see it
  const other = { cookie: "", csrf: "" };
  const otherIn = await googleSignIn(other, { email: "other@example.co.uk", name: "Other Host" });
  ok(otherIn.res.status === 302 && otherIn.location === "/short-lets/" && !!other.cookie && otherIn.me?.user?.email === "other@example.co.uk", `fake Google "another account" signs in and goes back to next (got ${otherIn.res.status} ${otherIn.location})`);
  await startApp(other);
  ok((await api(`/properties/${id}`, { as: other })).res.status === 404, "another account gets 404 for the property");
  ok((await api(`/properties/${id}`, { method: "DELETE", as: other })).res.status === 404, "another account can't delete it");

  // 5. Exports
  const ics = await api("/export.ics");
  ok(ics.res.status === 200 && ics.res.headers.get("content-type")?.startsWith("text/calendar") && /attachment; filename="plainlab-short-lets-\d{4}-\d{2}-\d{2}\.ics"/.test(ics.res.headers.get("content-disposition") ?? ""), ".ics download headers");
  ok((ics.text.match(/BEGIN:VEVENT/g) ?? []).length === 2 && ics.text.includes("DTSTART;VALUE=DATE:20270118"), ".ics has both dates");
  const csv = await api("/export.csv");
  ok(csv.res.status === 200 && csv.res.headers.get("content-type")?.startsWith("text/csv") && csv.text.split("\r\n").filter(Boolean).length === 3 && csv.text.includes("Loch View"), "CSV has a header and two rows");

  // 6. Register flag
  const alerts = await api("/register/alerts", { method: "PUT", body: { on: true } });
  ok(alerts.data?.alerts === true && (await api("/register")).data?.alerts === true, "register alert flag saved");

  // 7. Delete
  const del = await api(`/properties/${id}`, { method: "DELETE" });
  ok(del.res.status === 200 && del.data?.deleted?.name === "Loch View", `property deleted (got ${del.res.status} ${del.text})`);
  ok((await api(`/properties/${id}`)).res.status === 404, "deleted property → 404");
  ok((await api("/dashboard")).data?.counts?.total === 0, "dashboard empty after delete");

  // 8. Sign out (every app), then back in with Google for the same email: same account, same data
  const oldCookie = jar.cookie;
  ok((await api("/signout", { method: "POST" })).res.status === 200, "sign-out");
  ok((await api("/dashboard")).res.status === 401 && (await req("/api/me")).data?.signed_in === false, "signed out → 401 here and signed out on the launcher too");
  const googleBack = await googleSignIn(jar, { email: "host@example.co.uk", name: "Host" });
  ok(googleBack.res.status === 302 && !!jar.cookie && jar.cookie !== oldCookie, "signed in again with Google");
  const backSession = await api("/session");
  ok(backSession.data?.started === true && backSession.data.user?.email === "host@example.co.uk", `same email through Google → the same started account (got ${backSession.text})`);
  ok((await api("/register")).data?.alerts === true, "the account's data is still there (register alert flag)");

  // 9. Day 1 of the trial: no limit. trial@ adds 2 properties; free@ adds 1.
  const PROP = (name) => ({ name, nation: "scotland", address1: "1 Shore Road", town: "Ullapool", postcode: "IV99 9ZZ", council: "Highland Council", max_guests: "4", let_type: "secondary_letting" });
  const trial = { cookie: "", csrf: "" };
  await emailSignIn("trial@example.co.uk", trial);
  await emailSignIn("free@example.co.uk", free);
  await startApp(trial);
  await startApp(free);
  const b1 = await api("/billing", { as: trial });
  ok(b1.data?.entitlement?.phase === "trial" && b1.data.entitlement.limit === null && b1.data.entitlement.trial_ends_on === DAY_15, `day 1: trial, no limit, ends on day 15 (got ${JSON.stringify(b1.data?.entitlement)})`);
  ok(/Every feature is unlocked, with no limit/.test(b1.data?.note ?? "") && /free plan keeps 1 property,/.test(b1.data.note), `day 1: trial note (got ${b1.data?.note})`);
  const t1 = await api("/properties", { body: PROP("Trial One"), as: trial });
  const t2 = await api("/properties", { body: PROP("Trial Two"), as: trial });
  const f1 = await api("/properties", { body: PROP("Free One"), as: free });
  ok([t1, t2, f1].every((r) => r.res.status === 201), `day 1: adding during the trial → 201 (got ${[t1, t2, f1].map((r) => r.res.status)})`);
  ok((await api("/session", { as: trial })).data?.today === DAY_1, "the API uses the pinned day on localhost");

  // 10. One-click unsubscribe from a reminder email works from any origin.
  ok((await api("/unsubscribe?t=" + "0".repeat(32), { method: "POST", origin: "https://mail.example" })).res.status === 404, "unsubscribe answers any origin (one-click from mail apps), and says an unknown link isn't valid");
  ok((await req("/api/auth/email/start", { body: { email: "x@example.co.uk" }, origin: "https://evil.example", as: {} })).res.status === 403, "launcher: email code from a foreign origin → 403");

  // 12. Day 15: the trial is over; the free plan keeps 1 property.
  await restartServer(DAY_15);
  const b15 = await api("/billing", { as: free });
  ok(b15.data?.entitlement?.phase === "free" && b15.data.entitlement.limit === 1, `day 15: free plan, limit 1 (got ${JSON.stringify(b15.data?.entitlement)})`);
  ok(b15.data?.note === "You're on the free plan: 1 of 1 property used. Adding more needs a plan.", `day 15: note at the line (got ${b15.data?.note})`);
  const pw = await api("/properties", { body: PROP("Free Two"), as: free });
  ok(pw.res.status === 402 && pw.data?.error === "plan_required" && pw.data.billing?.plans?.length === 3 && pw.data.billing.plans.every((p) => p.available === false), `day 15: 2nd property → 402 plan_required with 3 plans, none on sale without Polar (got ${pw.res.status} ${pw.text.slice(0, 200)})`);
  ok(JSON.stringify(pw.data?.billing?.plans?.map((p) => [p.id, p.price, p.limit])) === JSON.stringify([["sl_5_month", "£9/month", 5], ["sl_5_year", "£79/year", 5], ["sl_20_month", "£19/month", 20]]), `plans and prices (got ${JSON.stringify(pw.data?.billing?.plans)})`);
  // trial@ has 2: over the line, everything stays readable, editable and exportable.
  const d15 = await api("/dashboard", { as: trial });
  ok(d15.data?.properties?.length === 2 && d15.data.billing?.note === "You're on the free plan: 1 of 1 property used (2 saved; all stay readable, editable and exportable). Adding more needs a plan.", `day 15 over the line: both properties listed, note (got ${d15.data?.billing?.note})`);
  ok(d15.data?.properties?.length === 2 && d15.data.properties.filter((p) => p.reminders_covered === false).length === 1, "day 15: reminder emails cover 1 property, the other is marked not covered");
  const tid = t1.data?.property?.id;
  const edit = await api(`/properties/${tid}`, { method: "PUT", body: { ...PROP("Trial One renamed") }, as: trial });
  const cert = await api(`/properties/${tid}/certificates/gas`, { method: "PUT", body: { date: "2027-06-30" }, as: trial });
  const x1 = await api("/export.csv", { as: trial });
  const x2 = await api("/export.ics", { as: trial });
  const more = await api("/properties", { body: PROP("Trial Three"), as: trial });
  const co = await api("/billing/checkout", { body: { plan: "sl_5_month" }, as: trial });
  ok([edit.res.status, cert.res.status, x1.res.status, x2.res.status, more.res.status, co.res.status].join(" ") === "200 200 200 200 402 503" && co.data?.error === "billing_not_configured",
    `day 15 over the line: edit 200, certificate 200, CSV 200, .ics 200, add 402, checkout 503 without Polar (got ${[edit, cert, x1, x2, more, co].map((r) => r.res.status).join(" ")} ${co.data?.error})`);
  const off = await api("/account", { method: "PATCH", body: { reminders: false }, as: trial });
  const badPatch = await api("/account", { method: "PATCH", body: { reminders: "no" }, as: trial });
  ok(off.data?.reminders === false && badPatch.res.status === 400, "account: reminders off is saved; a non-boolean is refused");

  await browserChecks();
} catch (e) {
  failures++;
  console.error(e.message ?? e);
} finally {
  stop();
}

if (failures) console.error(log.split("\n").filter((l) => /error|Error/.test(l)).slice(0, 20).join("\n"));
console.log(`short-lets smoke: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
