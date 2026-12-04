#!/usr/bin/env node
// End-to-end check of PlainLab Short-lets under `wrangler pages dev` with a throwaway local D1: applies
// both apps' migrations, then signs up, adds a Scottish property (Highland, a verified council), saves a
// licence and a certificate, reads the property page and dashboard, downloads the .ics and CSV, checks
// account scoping, CSRF and origin rejection, deletes the property, signs out and back in, then stops
// the server. Leaves nothing running or on disk.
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

for (const db of ["rra_app", "shortlets_app"]) execFileSync(wrangler, ["d1", "migrations", "apply", db, "--local", "--persist-to", state], { cwd: app, stdio: "ignore" });
const server = spawn(wrangler, ["pages", "dev", "public", "--port", String(port), "--persist-to", state], { cwd: app, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
server.stdout.on("data", (d) => (log += d));
server.stderr.on("data", (d) => (log += d));
const stop = () => { try { process.kill(-server.pid, "SIGTERM"); } catch {} };
process.on("exit", () => { stop(); fs.rmSync(state, { recursive: true, force: true }); });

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

  // 9. Rate limit holds under concurrency: 30 parallel wrong passwords for one email → 5×401, 25×429
  const burst = await Promise.all(
    Array.from({ length: 30 }, (_, i) => api("/signin", { body: { email: "host@example.co.uk", password: `wrong password ${i}` }, as: {} })),
  );
  const counts = {};
  for (const r of burst) counts[r.res.status] = (counts[r.res.status] ?? 0) + 1;
  ok(counts[401] === 5 && counts[429] === 25 && burst.length === 30, `30 concurrent wrong passwords → 5×401 + 25×429 (got ${JSON.stringify(counts)})`);
  const locked = await api("/signin", { body: { email: "host@example.co.uk", password: "a long password" }, as: {} });
  ok(locked.res.status === 429 && locked.res.headers.get("retry-after") === "900", "right password while locked → 429 with Retry-After");
} catch (e) {
  failures++;
  console.error(e.message ?? e);
} finally {
  stop();
}

if (failures) console.error(log.split("\n").filter((l) => /error|Error/.test(l)).slice(0, 20).join("\n"));
console.log(`short-lets smoke: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
