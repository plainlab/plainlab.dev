#!/usr/bin/env node
// End-to-end check of the app under `wrangler pages dev` with a throwaway local D1: applies the
// migrations, signs up, adds a landlord and property through the API, reads the board and CSV, checks
// CSRF and origin rejection, signs out, then stops the server. Leaves nothing running or on disk.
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
const ok = (cond, msg) => { if (cond) passes++; else { failures++; console.error(`FAIL ${msg}`); } };

const port = await new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const BASE = `http://localhost:${port}`;

execFileSync(wrangler, ["d1", "migrations", "apply", "rra_app", "--local", "--persist-to", state], { cwd: app, stdio: "ignore" });
const server = spawn(wrangler, ["pages", "dev", "public", "--port", String(port), "--persist-to", state], { cwd: app, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
server.stdout.on("data", (d) => (log += d));
server.stderr.on("data", (d) => (log += d));
const stop = () => { try { process.kill(-server.pid, "SIGTERM"); } catch {} };
process.on("exit", () => { stop(); fs.rmSync(state, { recursive: true, force: true }); });

async function ready() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/rra/api/meta`)).ok) return true; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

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

try {
  if (!(await ready())) throw new Error(`wrangler pages dev did not start:\n${log}`);
  const page = await fetch(`${BASE}/rra/`);
  ok(page.status === 200 && (await page.text()).includes("RRA Register Tracker"), "/rra/ page is served");
  ok((page.headers.get("content-security-policy") ?? "").includes("script-src 'self'"), "CSP header on /rra/");

  const meta = await api("/meta");
  ok(meta.data?.councils?.length === 154 && meta.data?.regions?.length === 9, "meta lists 154 councils and 9 regions");

  const signup = await api("/signup", { body: { agency_name: "Smoke Lettings", email: "smoke@example.co.uk", password: "a long password", terms: true } });
  const setCookie = signup.res.headers.get("set-cookie") ?? "";
  ok(signup.res.status === 201, `sign-up returns 201 (got ${signup.res.status} ${signup.text})`);
  ok(/HttpOnly/.test(setCookie) && /Secure/.test(setCookie) && /SameSite=Lax/.test(setCookie), "session cookie is HttpOnly, Secure, SameSite=Lax");
  cookie = setCookie.split(";")[0];
  csrf = signup.data?.csrf ?? "";

  const noCsrf = await api("/landlords", { body: { name: "Sam", email: "sam@example.co.uk" }, token: "" });
  ok(noCsrf.res.status === 403, `missing CSRF token → 403 (got ${noCsrf.res.status})`);
  const evil = await api("/landlords", { body: { name: "Sam", email: "sam@example.co.uk" }, origin: "https://evil.example" });
  ok(evil.res.status === 403, `foreign origin → 403 (got ${evil.res.status})`);

  const landlord = await api("/landlords", { body: { name: "Sam Patel", email: "sam@example.co.uk", landlord_number: "L-1234-5678" } });
  ok(landlord.res.status === 201, `landlord created (got ${landlord.res.status} ${landlord.text})`);
  const prop = await api("/properties", { body: { landlord_id: landlord.data?.landlord?.id, address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let" } });
  ok(prop.res.status === 201 && prop.data?.property?.region === "West Midlands", `property created with region from council (got ${prop.res.status} ${prop.text})`);
  const id = prop.data?.property?.id;
  const st = await api(`/properties/${id}/status`, { body: { status: "property_registered", registered_on: "2026-12-01", property_number: "P-1111-2222" } });
  ok(st.res.status === 200 && st.data?.property?.status === "property_registered", `status change saved (got ${st.res.status} ${st.text})`);

  const imp = await api("/import", { csv: "landlord_name,landlord_email,address,postcode,council,let_status\nJo Lee,jo@example.co.uk,3 C Road,NW1 1AA,Camden,let\n" });
  ok(imp.res.status === 200 && imp.data?.imported === 1, `CSV import (got ${imp.res.status} ${imp.text})`);
  const badImp = await api("/import", { csv: "landlord_name,landlord_email,address,postcode,council,let_status\nX,bad,1 Road,ZZ,Nowhere,let\n" });
  ok(badImp.res.status === 200 && badImp.data?.imported === 0 && badImp.data?.errors?.[0]?.row === 2, `CSV import row errors (got ${badImp.res.status} ${badImp.text})`);

  const board = await api("/board?as_of=2026-12-20");
  const wm = board.data?.rows?.find((r) => r.id === id);
  ok(board.data?.rows?.length === 2, `board has 2 rows (got ${board.data?.rows?.length})`);
  // Registered 1 Dec 2026: renewal 1 Dec 2027, 16 chargeable days of 365 → floor(6500 × 16 / 365) = 284p.
  ok(wm?.fee_estimate_pence === 284 && wm?.renewal_date === "2027-12-01" && wm?.record_due === "2026-12-29", `board computes fee £2.84, renewal and 28-day date (got ${JSON.stringify(wm)})`);
  const csvRes = await api("/export.csv");
  ok(csvRes.res.headers.get("content-type")?.startsWith("text/csv") && csvRes.text.split("\r\n").filter(Boolean).length === 3, "CSV export");
  ok((await api("/chase")).res.status === 200, "chase list");

  const out = await api("/signout", { method: "POST" });
  ok(out.res.status === 200, "sign-out");
  ok((await api("/landlords")).res.status === 401, "signed out → 401");
  const back = await api("/signin", { body: { email: "smoke@example.co.uk", password: "a long password" } });
  ok(back.res.status === 200, "sign-in again");
} catch (e) {
  failures++;
  console.error(e.message ?? e);
} finally {
  stop();
}

if (failures) console.error(log.split("\n").filter((l) => /error|Error/.test(l)).slice(0, 20).join("\n"));
console.log(`app smoke: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
