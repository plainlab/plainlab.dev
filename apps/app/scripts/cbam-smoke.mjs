#!/usr/bin/env node
// End-to-end check of PlainLab CBAM Records under `wrangler pages dev` with a throwaway local D1.
// Applies the three apps' migrations, then on day 1 of the 45-day trial: signs up, uploads a calculator
// CSV export (preview first, then add), checks that the vault's monthly result matches the calculator's
// own computeResult for the same file, records the check, adds/edits/deletes a typed row, and checks
// CSRF and origin rejection. Then the server restarts on day 46 (CBAM_TEST_TODAY, a localhost-only
// binding): the log, saved checks and exports still read, a new check and other writes are refused
// with 402 and the plan to buy, and the plan note says the free days ended. Then a password reset by
// email (locally the email is printed to the server log). Stops the server and leaves nothing on disk.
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

for (const db of ["rra_app", "shortlets_app", "cbam_app"]) execFileSync(wrangler, ["d1", "migrations", "apply", db, "--local", "--persist-to", state], { cwd: app, stdio: "ignore" });
let server = null;
let log = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const killGroup = (p) => { if (p) try { process.kill(-p.pid, "SIGTERM"); } catch {} };
process.on("exit", () => { killGroup(server); fs.rmSync(state, { recursive: true, force: true }); });
process.on("SIGINT", () => process.exit(130));

function startServer(today) {
  server = spawn(wrangler, ["pages", "dev", "dist", "--port", String(port), "--persist-to", state, "--binding", `CBAM_TEST_TODAY=${today}`], { cwd: app, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
function keep(r, as) {
  as.cookie = (r.res.headers.get("set-cookie") ?? "").split(";")[0];
  as.csrf = r.data?.csrf ?? "";
  return r;
}
const EMAIL = "smoke@example.com";
let PASSWORD = "a long password";
const signIn = async (as = jar) => keep(await api("/signin", { body: { email: EMAIL, password: PASSWORD }, as }), as);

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
  for (const a of ["app.js", "app.css", "favicon.svg"]) ok((await fetch(`${BASE}/cbam/${a}`)).ok, `/cbam/${a} is served`);

  // 2. Meta with the pinned day; sign up.
  const meta = await api("/meta");
  ok(meta.data?.today === DAY_1, `meta: today is pinned to ${DAY_1} on localhost (got ${meta.data?.today})`);
  ok(meta.data?.not_advice === "General information, not tax advice." && /tax_point_date/.test(meta.data?.template_csv ?? ""), "meta: not-advice line and the CSV template");
  const up = keep(await api("/signup", { body: { email: EMAIL, password: PASSWORD } }), jar);
  ok(up.res.status === 201 && /^__Host-cbam_sid=/.test(jar.cookie) && jar.csrf, `sign up (got ${up.res.status} ${up.text})`);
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

  // 8. Day 46: read and export only.
  await restartServer(DAY_46);
  ok((await api("/meta")).data?.today === DAY_46, `restarted on ${DAY_46}`);
  ok((await signIn()).res.status === 200, "sign in on day 46");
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

  // 9. Password reset by email (no RESEND_API_KEY locally: printed to the server log).
  const logStart = log.length;
  const forgot = await api("/password/forgot", { body: { email: EMAIL }, as: {} });
  ok(forgot.res.status === 200, "forgot password");
  let token = null;
  for (let i = 0; i < 40 && !token; i++) { token = /http:\/\/localhost:\d+\/cbam\/#\/reset\/([A-Za-z0-9_-]{43})/.exec(log.slice(logStart))?.[1] ?? null; if (!token) await sleep(250); }
  ok(!!token, "reset email (local console mailer) has a /cbam/#/reset/<token> link");
  ok(/Reset your PlainLab CBAM Records password/.test(log.slice(logStart)), "reset email subject names PlainLab CBAM Records");
  const reset = await api("/password/reset", { body: { token, password: "a new long password" }, as: {} });
  ok(reset.res.status === 200 && /^__Host-cbam_sid=/.test(reset.res.headers.get("set-cookie") ?? ""), `reset: new password set and signed in (got ${reset.res.status} ${reset.text})`);
  ok((await api("/password/reset", { body: { token, password: "a third long password" }, as: {} })).data?.error === "invalid_token", "reset: the link works once");
  PASSWORD = "a new long password";
  ok((await signIn({ cookie: "", csrf: "" })).res.status === 200, "sign in with the new password");
} catch (e) {
  failures++;
  console.error(`FAIL ${e?.stack ?? e}`);
}

console.log(`cbam smoke: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
