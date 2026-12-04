#!/usr/bin/env node
// End-to-end check of PlainLab Short-lets under `wrangler pages dev` with a throwaway local D1: applies
// both apps' migrations, then signs up, adds a Scottish property (Highland, a verified council), saves a
// licence and a certificate, reads the property page and dashboard, downloads the .ics and CSV, checks
// account scoping, CSRF and origin rejection, deletes the property, signs out and back in, resets a
// password by email (locally the email is printed to the server log), and checks the terms and privacy
// pages. "Today" is pinned with the localhost-only SHORTLETS_TEST_TODAY binding: day 1 of the 14-day
// trial (no limit), then the server restarts on day 15 (free plan: 1 property; adding a 2nd shows the
// paywall, while data over the line stays readable, editable and exportable). Then stops the server. Then, in headless Chrome, checks keyboard focus on first load (the skip link is the first Tab
// stop) and that a failed session check shows "We couldn't reach PlainLab" with Try again, never the
// sign-in form. Leaves nothing running or on disk. SHORTLETS_SMOKE_BROWSER=0 skips the Chrome part;
// CHROME_PATH picks the browser (default: Google Chrome, Chromium or Playwright's Chromium).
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

// Sign-up day is day 1 of the 14-day trial; day 15 is the first day on the free plan.
const DAY_1 = "2027-01-04";
const DAY_15 = "2027-01-18";

for (const db of ["rra_app", "shortlets_app"]) execFileSync(wrangler, ["d1", "migrations", "apply", db, "--local", "--persist-to", state], { cwd: app, stdio: "ignore" });
let server = null;
let log = "";
function startServer(today) {
  server = spawn(wrangler, ["pages", "dev", "dist", "--port", String(port), "--persist-to", state, "--binding", `SHORTLETS_TEST_TODAY=${today}`], { cwd: app, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
async function api(p, { method, body, origin = BASE, as = jar, token } = {}) {
  const headers = { origin };
  if (as.cookie) headers.cookie = as.cookie;
  const t = token ?? as.csrf;
  if (t) headers["x-csrf-token"] = t;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE}/short-lets/api${p}`, { method: method ?? (body ? "POST" : "GET"), headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { res, data, text };
}
async function signUp(email, as) {
  const r = await api("/signup", { body: { email, password: "a long password" }, as });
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

  // QA M1: on first load nothing grabs focus, so the first Tab lands on the skip link.
  await load(`${BASE}/short-lets/`);
  await waitFor(h1Is("Sign in"), "the sign-in screen");
  ok(await evaluate(`document.activeElement === document.body`), `first load leaves focus on the page (got ${await evaluate(active)})`);
  await tab();
  ok(await evaluate(`document.activeElement?.classList.contains("skip")`), `first Tab stop is the skip link (got ${await evaluate(active)})`);
  // Later route changes still move focus to the new screen's h1.
  await evaluate(`location.hash = "#/signup"`);
  await waitFor(h1Is("Create your account"), "the sign-up screen");
  ok(await evaluate(`document.activeElement === document.querySelector("#main h1")`), `route change focuses the h1 (got ${await evaluate(active)})`);

  // QA M2: only 200 or 401 from the session check is an answer. A 500 or a network failure shows the
  // "couldn't reach" state with Try again, never the sign-in form.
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
    await load(`${BASE}/short-lets/?check=${m}#/signin`);
    await waitFor(h1Is("We couldn't reach PlainLab"), `the couldn't-reach screen after ${label}`);
    ok(await evaluate(`!document.querySelector("#main input, #main form") && !!document.querySelector('#main [role="alert"] button[data-action="recheck"]')`), `${label} from the session check: couldn't-reach state with Try again, no sign-in form`);
  }
  // Try again while the session check still fails stays on the error, focused on its heading.
  mode = "500";
  await evaluate(`document.querySelector('[data-action="recheck"]').click()`);
  await waitFor(`!!document.querySelector('[data-action="recheck"]') && !document.querySelector('[data-action="recheck"]').disabled && document.activeElement === document.querySelector("#main h1")`, "the error again after a failed retry");
  ok(await evaluate(h1Is("We couldn't reach PlainLab")), "Try again with the API still failing keeps the couldn't-reach state");
  // Once the API answers, Try again shows the sign-in screen and moves focus to its h1.
  mode = "pass";
  await evaluate(`document.querySelector('[data-action="recheck"]').click()`);
  await waitFor(h1Is("Sign in"), "the sign-in screen after Try again");
  ok(await evaluate(`document.activeElement === document.querySelector("#main h1")`), `Try again then focuses the new h1 (got ${await evaluate(active)})`);
  await cdp.send("Fetch.disable");

  // Terms and privacy: published date, no draft banner or placeholders, Polar/Resend named.
  for (const [hash, h1, must] of [["#/terms", "Terms", ["It is not legal or tax advice.", "£9 a month or £79 a year", "stays readable, editable and exportable"]], ["#/privacy", "Privacy notice", ["Resend delivers our emails", "Polar takes payments", "It is not legal or tax advice."]]]) {
    await evaluate(`location.hash = ${JSON.stringify(hash)}`);
    await waitFor(h1Is(h1), `the ${h1} page`);
    const body = await evaluate(`document.body.innerText`);
    ok(/Published \d{1,2} [A-Z][a-z]+ \d{4}\./.test(body) && !/draft|not yet reviewed|\{\{/i.test(body) && must.every((m) => body.includes(m)), `${h1}: published date, no draft text or placeholders, says ${must.join(" / ")}`);
  }

  // A reset link with a bad token, and the unsubscribe page.
  await evaluate(`location.hash = "#/reset/not-a-token"`);
  await waitFor(h1Is("This link has expired or was already used"), "the bad reset link screen");
  ok(await evaluate(`location.hash === "#/reset"`), "the reset token is dropped from the address bar");
  await evaluate(`location.hash = "#/unsubscribe/${"0".repeat(32)}"`);
  await waitFor(h1Is("Reminder emails are off"), "the unsubscribe screen");
  ok(true, "unsubscribe link page answers");
  await evaluate(`location.hash = "#/signin"`);
  await waitFor(h1Is("Sign in"), "sign-in");
  ok(await evaluate(`document.querySelector('#main a[href="#/forgot"]') !== null && !document.body.innerText.includes("isn't available yet")`), "sign-in links to password reset by email");

  // Day 15 as free@ (1 property, the free plan's limit): note, paywall on the 2nd, account.
  await evaluate(`(() => { const f = document.querySelector("#auth-form"); f.email.value = "free@example.co.uk"; f.password.value = "a long password"; f.requestSubmit(); return true; })()`);
  await waitFor(h1Is("Your properties"), "the dashboard after sign-in");
  const note = await evaluate(`document.querySelector("#plan-note")?.innerText ?? ""`);
  ok(note.includes("You're on the free plan: 1 of 1 property used. Adding more needs a plan."), `day 15: dashboard shows the free-plan note (got ${note})`);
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
  for (const f of ["app.js", "app.css", "fonts/outfit-latin-wght.woff2"]) ok((await fetch(`${BASE}/short-lets/${f}`)).status === 200, `${f} is served`);
  ok((await fetch(`${BASE}/rra/`)).status === 200, "RRA app still served alongside");

  const meta = await api("/meta");
  ok(meta.data?.councils?.length === 32 && meta.data.councils.find((c) => c.name === "Highland Council")?.verified === true, "meta lists 32 councils, Highland verified");

  // 1. Sign up
  const signup = await signUp("host@example.co.uk", jar);
  const setCookie = signup.res.headers.get("set-cookie") ?? "";
  ok(signup.res.status === 201, `sign-up returns 201 (got ${signup.res.status} ${signup.text})`);
  ok(/^__Host-sl_sid=/.test(setCookie) && /HttpOnly/.test(setCookie) && /Secure/.test(setCookie) && /SameSite=Lax/.test(setCookie), "session cookie is __Host-, HttpOnly, Secure, SameSite=Lax");
  const dup = await api("/signup", { body: { email: "host@example.co.uk", password: "another password" }, as: {} });
  ok(dup.res.status === 409 && /couldn't create an account/.test(dup.data?.errors?.email ?? ""), "duplicate email gets the generic refusal");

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
  await signUp("other@example.co.uk", other);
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

  // 8. Sign out and back in
  ok((await api("/signout", { method: "POST" })).res.status === 200, "sign-out");
  ok((await api("/dashboard")).res.status === 401, "signed out → 401");
  const wrong = await api("/signin", { body: { email: "host@example.co.uk", password: "wrong password" }, as: {} });
  ok(wrong.res.status === 401, "wrong password → 401");
  const back = await api("/signin", { body: { email: "host@example.co.uk", password: "a long password" }, as: {} });
  ok(back.res.status === 200, "sign-in again");

  // 9. Day 1 of the trial: no limit. trial@ adds 2 properties; free@ adds 1.
  const PROP = (name) => ({ name, nation: "scotland", address1: "1 Shore Road", town: "Ullapool", postcode: "IV99 9ZZ", council: "Highland Council", max_guests: "4", let_type: "secondary_letting" });
  const trial = { cookie: "", csrf: "" };
  const free = { cookie: "", csrf: "" };
  await signUp("trial@example.co.uk", trial);
  await signUp("free@example.co.uk", free);
  const b1 = await api("/billing", { as: trial });
  ok(b1.data?.entitlement?.phase === "trial" && b1.data.entitlement.limit === null && b1.data.entitlement.trial_ends_on === DAY_15, `day 1: trial, no limit, ends on day 15 (got ${JSON.stringify(b1.data?.entitlement)})`);
  ok(/Every feature is unlocked, with no limit/.test(b1.data?.note ?? "") && /free plan keeps 1 property,/.test(b1.data.note), `day 1: trial note (got ${b1.data?.note})`);
  const t1 = await api("/properties", { body: PROP("Trial One"), as: trial });
  const t2 = await api("/properties", { body: PROP("Trial Two"), as: trial });
  const f1 = await api("/properties", { body: PROP("Free One"), as: free });
  ok([t1, t2, f1].every((r) => r.res.status === 201), `day 1: adding during the trial → 201 (got ${[t1, t2, f1].map((r) => r.res.status)})`);
  ok((await api("/session", { as: trial })).data?.today === DAY_1, "the API uses the pinned day on localhost");

  // 10. Password reset by email (no RESEND_API_KEY locally: printed to the server log).
  const logStart = log.length;
  const forgot = await api("/password/forgot", { body: { email: "host@example.co.uk" }, as: {} });
  const forgotNone = await api("/password/forgot", { body: { email: "nobody@example.co.uk" }, as: {} });
  ok(forgot.res.status === 200 && forgotNone.res.status === 200 && forgot.data?.message === forgotNone.data?.message, "forgot password: same answer for a known and an unknown email");
  let token = null;
  for (let i = 0; i < 40 && !token; i++) { token = /http:\/\/localhost:\d+\/short-lets\/#\/reset\/([A-Za-z0-9_-]{43})/.exec(log.slice(logStart))?.[1] ?? null; if (!token) await sleep(250); }
  ok(!!token, "reset email (local console mailer) has a /short-lets/#/reset/<token> link");
  ok(!log.slice(logStart).includes("nobody@example.co.uk"), "no email for an unknown address");
  const short = await api("/password/reset", { body: { token, password: "short" }, as: {} });
  ok(short.res.status === 400 && /at least 8/.test(short.data?.errors?.password ?? ""), "reset: a short password is refused, the token is kept");
  const reset = await api("/password/reset", { body: { token, password: "a new long password" }, as: {} });
  ok(reset.res.status === 200 && typeof reset.data?.csrf === "string" && /^__Host-sl_sid=/.test(reset.res.headers.get("set-cookie") ?? ""), `reset: new password set and signed in (got ${reset.res.status} ${reset.text})`);
  const again = await api("/password/reset", { body: { token, password: "a third long password" }, as: {} });
  ok(again.res.status === 400 && again.data?.error === "invalid_token", "reset: the link works once");
  ok((await api("/signin", { body: { email: "host@example.co.uk", password: "a new long password" }, as: {} })).res.status === 200, "sign in with the new password");
  ok((await api("/unsubscribe?t=" + "0".repeat(32), { method: "POST", origin: "https://mail.example" })).res.status === 200, "unsubscribe answers any origin (one-click from mail apps)");

  // 11. Rate limit holds under concurrency: 30 parallel wrong passwords for one email → 5×401, 25×429
  const burst = await Promise.all(
    Array.from({ length: 30 }, (_, i) => api("/signin", { body: { email: "host@example.co.uk", password: `wrong password ${i}` }, as: {} })),
  );
  const counts = {};
  for (const r of burst) counts[r.res.status] = (counts[r.res.status] ?? 0) + 1;
  ok(counts[401] === 5 && counts[429] === 25 && burst.length === 30, `30 concurrent wrong passwords → 5×401 + 25×429 (got ${JSON.stringify(counts)})`);
  const locked = await api("/signin", { body: { email: "host@example.co.uk", password: "a long password" }, as: {} });
  ok(locked.res.status === 429 && locked.res.headers.get("retry-after") === "900", "right password while locked → 429 with Retry-After");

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
