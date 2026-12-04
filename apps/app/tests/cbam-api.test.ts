// CBAM Records (the vault) through its API: accounts and password reset, the import log (add, edit,
// delete, CSV upload with preview), saved checks (insert only), exports, the 45-day free period and
// the £19/month plan after it (enforced here, not just on the page), Polar checkout and webhooks
// (signed fixtures, stubbed fetch), and the monthly reminder on the 1st. No network.
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMPLATE_CSV } from "../../../src/cbam/csv.js";
import { handleApi } from "../src/cbam/api";
import { cbamDigests, monthLine, runCbamReminders } from "../src/cbam/reminders";
import { vaultPlan } from "../src/cbam/plan";
import { runAll } from "../workers/reminders/index";
import { BASE, DAY, DAY46, harness, NOW } from "./cbam-harness";

const SECRET_BYTES = Buffer.from("cbam webhook secret for tests only");
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;
const POLAR = { POLAR_ACCESS_TOKEN: "polar_test_token", POLAR_WEBHOOK_SECRET_CBAM: SECRET, POLAR_PRODUCT_CBAM_MONTHLY: "prod_cbam_m" };
const ROW = { date: "2027-02-09", code: "73181590", desc: "Hex bolts (fake)", value: "9800", kg: "1900", country: "IN", procedure: "normal", notes: "" };

afterEach(() => vi.unstubAllGlobals());

function sign(body: string, id: string, at: number) {
  const ts = String(Math.floor(at / 1000));
  const sig = createHmac("sha256", SECRET_BYTES).update(`${id}.${ts}.${body}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}`, "content-type": "application/json" };
}
const subEvent = (o: { status?: string; app?: string; account?: string; modified?: string } = {}) =>
  JSON.stringify({
    type: "subscription.active",
    data: {
      id: "sub_1", status: o.status ?? "active", customer_id: "cus_1", product_id: "prod_cbam_m", current_period_end: "2027-03-18T10:00:00Z",
      cancel_at_period_end: false, modified_at: o.modified ?? "2027-02-18T10:00:00Z", metadata: { app: o.app ?? "cbam", account_id: o.account ?? "1" },
    },
  });

describe("accounts", () => {
  it("signs up with a 45-day free plan note, refuses a duplicate, signs in and out", async () => {
    const h = harness();
    const a = await h.signup();
    expect(h.db.raw.prepare("SELECT trial_started_on, reminders FROM users").get()).toEqual({ trial_started_on: "2027-01-04", reminders: 1 });
    const s = await h.call("/session", { cookie: a.cookie });
    expect(s.data).toMatchObject({ signed_in: true, user: { email: "importer@example.com" }, today: "2027-01-04" });
    const b = (await h.call("/billing", { cookie: a.cookie })).data;
    expect(b).toMatchObject({ can_write: true, entitlement: { phase: "trial", trial_days_left: 45, trial_ends_on: "2027-02-18" }, portal: false });
    expect(b.note).toMatch(/^You're on the free plan: 45 days left\. Every feature is unlocked until the end of 17 Feb 2027\./);
    expect(b.plans).toEqual([expect.objectContaining({ id: "cbam_month", price: "£19/month", available: false })]);
    expect((await h.call("/signup", { body: { email: "IMPORTER@example.com", password: "another password" } })).status).toBe(409);
    expect((await h.call("/signup", { body: { email: "x@example.com", password: "short" } })).status).toBe(400);
    expect((await h.call("/signin", { body: { email: "importer@example.com", password: "wrong password" } })).status).toBe(401);
    expect((await h.call("/signin", { body: { email: "importer@example.com", password: "a good password" } })).status).toBe(200);
    expect((await h.call("/signout", h.as(a, { method: "POST" }))).status).toBe(200);
    expect((await h.call("/log", { cookie: a.cookie })).status).toBe(401);
  });

  it("checks origin and CSRF on every change", async () => {
    const h = harness();
    const a = await h.signup();
    expect((await h.call("/log/rows", { cookie: a.cookie, body: ROW })).data.error).toBe("csrf");
    expect((await h.call("/log/rows", h.as(a, { body: ROW, origin: "https://evil.example" }))).data.error).toBe("origin");
    expect((await h.call("/log/rows", h.as(a, { body: ROW }))).status).toBe(201);
  });

  it("emails a reset link to real accounts only and resets once", async () => {
    const h = harness();
    const old = await h.signup();
    const known = await h.call("/password/forgot", { body: { email: "importer@example.com" } });
    const unknown = await h.call("/password/forgot", { body: { email: "nobody@example.com" } });
    expect([known.status, known.data]).toEqual([unknown.status, unknown.data]);
    expect(h.mailer.sent).toHaveLength(1);
    expect(h.mailer.sent[0]).toMatchObject({ to: "importer@example.com", subject: "Reset your PlainLab CBAM Records password" });
    const token = /#\/reset\/([A-Za-z0-9_-]{43})/.exec(h.mailer.sent[0].text)![1];
    expect(h.mailer.sent[0].text).toContain(`${BASE}/cbam/#/reset/${token}`);
    const r = await h.call("/password/reset", { body: { token, password: "a new password" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toMatch(/^__Host-cbam_sid=/);
    expect((await h.call("/session", { cookie: old.cookie })).data.signed_in).toBe(false);
    expect((await h.call("/password/reset", { body: { token, password: "another new one" } })).data.error).toBe("invalid_token");
  });
});

describe("the import log", () => {
  it("adds, edits and deletes rows with the calculator's form rules, and keeps accounts apart", async () => {
    const h = harness();
    const a = await h.signup();
    const bad = await h.call("/log/rows", h.as(a, { body: { ...ROW, code: "12", value: "-3", country: "Atlantis", procedure: "weird", desc: "x".repeat(201) } }));
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.data.errors).sort()).toEqual(["code", "country", "desc", "procedure", "value"]);
    const added = await h.call("/log/rows", h.as(a, { body: ROW }));
    expect(added.status).toBe(201);
    expect(added.data.row).toMatchObject({ date: "2027-02-09", code: "73181590", valuePence: 980000, origin: "IN", country: "India", counts: true });
    const id = added.data.row.id;
    const edited = await h.call(`/log/rows/${id}`, h.as(a, { method: "PUT", body: { ...ROW, country: "NO" } }));
    expect(edited.data.row).toMatchObject({ origin: "NO", counts: false });
    expect(edited.data.row.reasons.length).toBeGreaterThan(0);
    const special = await h.call(`/log/rows/${id}`, h.as(a, { method: "PUT", body: { ...ROW, procedure: "special" } }));
    expect(special.data.row).toMatchObject({ procedure: "temporary_or_special", counts: false });

    const b = await h.signup("other@example.com");
    expect((await h.call(`/log/rows/${id}`, h.as(b, { method: "PUT", body: ROW }))).status).toBe(404);
    expect((await h.call(`/log/rows/${id}`, h.as(b, { method: "DELETE" }))).status).toBe(404);
    expect((await h.call("/log", { cookie: b.cookie })).data.rows).toEqual([]);

    expect((await h.call(`/log/rows/${id}`, h.as(a, { method: "DELETE" }))).status).toBe(200);
    expect((await h.call("/log", { cookie: a.cookie })).data.rows).toEqual([]);
  });

  it("previews a CSV, then adds the good rows and skips the bad ones; replace swaps the log", async () => {
    const h = harness();
    const a = await h.signup();
    const csv = TEMPLATE_CSV + "2027-04-01,12,Bad code (fake),100,,CN,normal,\r\n";
    const p = await h.call("/log/import?mode=add&preview=1", h.as(a, { raw: csv }));
    expect(p.data).toMatchObject({ preview: true, total: 3, ready: 2, skipped: 1, current: 0 });
    expect(p.data.errors[0]).toMatch(/^Row 4/);
    expect((await h.call("/log", { cookie: a.cookie })).data.rows).toHaveLength(0);
    expect((await h.call("/log/import?mode=add", h.as(a, { raw: csv }))).data).toMatchObject({ added: 2, skipped: 1 });
    expect((await h.call("/log/import?mode=add", h.as(a, { raw: csv }))).data).toMatchObject({ added: 2 });
    expect((await h.call("/log", { cookie: a.cookie })).data.rows).toHaveLength(4);
    expect((await h.call("/log/import?mode=replace", h.as(a, { raw: csv }))).data).toMatchObject({ added: 2, replaced: 4 });
    expect((await h.call("/log", { cookie: a.cookie })).data.rows).toHaveLength(2);

    expect((await h.call("/log/import?mode=add", h.as(a, { raw: "nothing,useful\r\n1,2\r\n" }))).status).toBe(400);
    expect((await h.call("/log/import?mode=merge", h.as(a, { raw: csv }))).status).toBe(400);
    expect((await h.call("/log/import", h.as(a, { raw: csv, type: "application/pdf" }))).status).toBe(415);
    expect((await h.call("/log/import", h.as(a, { raw: "a".repeat(1024 * 1024 + 10) }))).status).toBe(413);
  });

  it("adds the fake sample only to an empty log, exports the log as CSV, and clears it", async () => {
    const h = harness();
    const a = await h.signup();
    expect((await h.call("/log/sample", h.as(a, { method: "POST" }))).data.added).toBeGreaterThan(3);
    expect((await h.call("/log/sample", h.as(a, { method: "POST" }))).status).toBe(409);
    const csv = await h.call("/export.csv", { cookie: a.cookie });
    expect(csv.headers.get("content-type")).toMatch(/^text\/csv/);
    expect(csv.headers.get("content-disposition")).toMatch(/cbam-import-log-2027-01-04\.csv/);
    expect(csv.text.split("\r\n")[0]).toMatch(/counts_toward_threshold,reason_if_not$/);
    expect(csv.text).toContain("(fake sample)");
    expect((await h.call("/log", h.as(a, { method: "DELETE" }))).data.deleted).toBeGreaterThan(3);
    expect((await h.call("/log?as_of=1999-01-01", { cookie: a.cookie })).status).toBe(400);
  });
});

describe("saved checks", () => {
  it("records the result with the server's time and the rows used; the trail can't be changed", async () => {
    const h = harness();
    const a = await h.signup();
    expect((await h.call("/checks", h.as(a, { body: {} }))).data.error).toBe("empty_log");
    await h.call("/log/sample", h.as(a, { method: "POST" }));
    const log = (await h.call("/log?as_of=2028-03-01", { cookie: a.cookie })).data;
    const r = await h.call("/checks", h.as(a, { body: { as_of: "2028-03-01" } }));
    expect(r.status).toBe(201);
    expect(r.data.check).toMatchObject({
      saved_at: new Date(NOW).toISOString(), as_of: "2028-03-01", check_date: log.result.check.checkDate, total_pence: log.result.check.totalPence,
      reached: log.result.check.reached, first_reached: log.result.first?.reachedOn ?? null, row_count: log.rows.length, sentence: log.result.sentence,
    });
    expect(r.data.check.sentence).toMatch(/^Based on what you entered/);
    await h.call("/checks", h.as(a, { body: {} }));
    const list = (await h.call("/checks", { cookie: a.cookie })).data.checks;
    expect(list.map((c: any) => c.as_of)).toEqual(["2027-01-04", "2028-03-01"]);

    // No route changes or deletes a saved check, and the table refuses updates.
    expect((await h.call(`/checks/${r.data.check.id}`, h.as(a, { method: "DELETE" }))).status).toBe(404);
    expect(() => h.db.raw.prepare("UPDATE check_records SET total_pence = 1").run()).toThrow(/read-only/);
    // Changing the log afterwards leaves the saved rows as they were.
    await h.call("/log", h.as(a, { method: "DELETE" }));
    const rows = await h.call(`/checks/${r.data.check.id}/rows.csv`, { cookie: a.cookie });
    expect(rows.text.split("\r\n").filter(Boolean)).toHaveLength(log.rows.length + 1);
    const all = await h.call("/checks.csv", { cookie: a.cookie });
    expect(all.text.split("\r\n")[0]).toMatch(/^saved_at,as_of,monthly_check/);
    expect(all.text).toContain("General information, not tax advice.");

    const b = await h.signup("other@example.com");
    expect((await h.call(`/checks/${r.data.check.id}/rows.csv`, { cookie: b.cookie })).status).toBe(404);
  });
});

describe("paywall: 45 days free, then £19/month to change anything", () => {
  async function dayOneVault(h: ReturnType<typeof harness>) {
    const a = await h.signup();
    await h.call("/log/sample", h.as(a, { method: "POST" }));
    await h.call("/checks", h.as(a, { body: { as_of: "2028-03-01" } }));
    return a;
  }
  /** Sessions last 14 days, so sign in again on the later day. */
  async function signinOn(h: ReturnType<typeof harness>, now: number) {
    const r = await h.call("/signin", { body: { email: "importer@example.com", password: "a good password" }, now });
    expect(r.status).toBe(200);
    return { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: r.data.csrf as string };
  }

  it("on day 45 everything still works; on day 46 reads and exports work and every write is a 402 with checkout", async () => {
    const h = harness(POLAR);
    await dayOneVault(h);
    const day45 = DAY46 - DAY;
    const a = await signinOn(h, day45);
    expect((await h.call("/billing", { cookie: a.cookie, now: day45 })).data).toMatchObject({ can_write: true, entitlement: { phase: "trial", trial_days_left: 1 } });
    expect((await h.call("/billing", { cookie: a.cookie, now: day45 })).data.note).toMatch(/^You're on the free plan: 1 day left\./);
    expect((await h.call("/log/rows", h.as(a, { body: ROW, now: day45 }))).status).toBe(201);

    const now = DAY46;
    const b = (await h.call("/billing", { cookie: a.cookie, now })).data;
    expect(b).toMatchObject({ can_write: false, entitlement: { phase: "free" } });
    expect(b.note).toBe("Your 45 free days ended on 17 Feb 2027. Your log and saved checks stay readable and exportable. To change the log, save new checks or get the monthly reminder, choose the £19/month plan.");
    const log = await h.call("/log", { cookie: a.cookie, now });
    expect(log.status).toBe(200);
    expect(log.data.billing.can_write).toBe(false);
    expect((await h.call("/export.csv", { cookie: a.cookie, now })).status).toBe(200);
    expect((await h.call("/checks", { cookie: a.cookie, now })).data.checks).toHaveLength(1);
    expect((await h.call("/checks.csv", { cookie: a.cookie, now })).status).toBe(200);
    expect((await h.call("/checks/1/rows.csv", { cookie: a.cookie, now })).status).toBe(200);
    expect((await h.call("/log/import?preview=1", h.as(a, { raw: TEMPLATE_CSV, now }))).status).toBe(200);

    const id = log.data.rows[0].id;
    const writes = [
      h.call("/checks", h.as(a, { body: {}, now })),
      h.call("/log/rows", h.as(a, { body: ROW, now })),
      h.call(`/log/rows/${id}`, h.as(a, { method: "PUT", body: ROW, now })),
      h.call("/log/import?mode=add", h.as(a, { raw: TEMPLATE_CSV, now })),
      h.call("/log/sample", h.as(a, { method: "POST", now })),
    ];
    for (const w of await Promise.all(writes)) {
      expect(w.status).toBe(402);
      expect(w.data).toMatchObject({ error: "plan_required", billing: { can_write: false, plans: [{ id: "cbam_month", price: "£19/month", available: true }] } });
      expect(w.data.message).toMatch(/needs the £19\/month plan\. Your log and saved checks stay readable and exportable\.$/);
    }
    expect((await h.call("/checks", { cookie: a.cookie, now })).data.checks).toHaveLength(1);
    expect((await h.call("/log", { cookie: a.cookie, now })).data.rows).toHaveLength(log.data.rows.length);
    // The account's reminder switch is not a paid feature.
    expect((await h.call("/account", h.as(a, { method: "PATCH", body: { reminders: false }, now }))).status).toBe(200);
    // Deleting your own data needs no plan: a row, then the whole log. Saved checks stay.
    const del = await h.call(`/log/rows/${id}`, h.as(a, { method: "DELETE", now }));
    expect(del.status).toBe(200);
    expect((await h.call("/log", { cookie: a.cookie, now })).data.rows).toHaveLength(log.data.rows.length - 1);
    const clear = await h.call("/log", h.as(a, { method: "DELETE", now }));
    expect(clear.status).toBe(200);
    expect(clear.data.deleted).toBe(log.data.rows.length - 1);
    expect((await h.call("/log", { cookie: a.cookie, now })).data.rows).toHaveLength(0);
    expect((await h.call("/checks", { cookie: a.cookie, now })).data.checks).toHaveLength(1);
  });

  it("says the plan isn't available to buy yet when Polar isn't configured, in the plan card's words", async () => {
    const h = harness();
    await dayOneVault(h);
    const a = await signinOn(h, DAY46);
    const r = await h.call("/billing/checkout", h.as(a, { body: { plan: "cbam_month" }, now: DAY46 }));
    expect(r.status).toBe(503);
    expect(r.data).toMatchObject({ error: "billing_not_configured", message: "The plan isn't available to buy yet." });
  });

  it("opens a Polar sandbox checkout for the plan, and a live subscription unlocks writing again", async () => {
    const h = harness(POLAR);
    await dayOneVault(h);
    const a = await signinOn(h, DAY46);
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const out = url.endsWith("/v1/checkouts/") ? { url: "https://sandbox.polar.sh/checkout/abc" } : { customer_portal_url: "https://sandbox.polar.sh/portal/xyz" };
      return new Response(JSON.stringify(out), { status: 201 });
    });
    const r = await h.call("/billing/checkout", h.as(a, { body: { plan: "cbam_month" }, now: DAY46 }));
    expect(r.data).toEqual({ ok: true, url: "https://sandbox.polar.sh/checkout/abc" });
    expect(calls[0].url).toBe("https://sandbox-api.polar.sh/v1/checkouts/");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      products: ["prod_cbam_m"], customer_email: "importer@example.com", metadata: { app: "cbam", account_id: "1" }, success_url: `${BASE}/cbam/#/account?checkout=done`,
    });
    expect((await h.call("/billing/checkout", h.as(a, { body: { plan: "sl_5_month" }, now: DAY46 }))).status).toBe(400);

    const webhook = (body: string, id: string) => h.call("/billing/webhook", { method: "POST", raw: body, headers: sign(body, id, DAY46), origin: "https://polar.sh", now: DAY46 });
    expect((await webhook(subEvent({ app: "short-lets" }), "msg_0")).data.ignored).toBe("not for this app"); // another app's event is ignored
    expect((await h.call("/billing", { cookie: a.cookie, now: DAY46 })).data.can_write).toBe(false);
    const bad = subEvent();
    expect((await h.call("/billing/webhook", { method: "POST", raw: bad, headers: { ...sign(bad, "msg_x", DAY46), "webhook-signature": "v1,AAAA" }, origin: null, now: DAY46 })).status).toBe(401);
    expect((await webhook(subEvent(), "msg_1")).status).toBe(200);
    const b = (await h.call("/billing", { cookie: a.cookie, now: DAY46 })).data;
    expect(b).toMatchObject({ can_write: true, note: null, portal: true, entitlement: { phase: "paid", plan: { id: "cbam_month", renews_on: "2027-03-18" } } });
    expect((await h.call("/checks", h.as(a, { body: {}, now: DAY46 }))).status).toBe(201);
    expect((await h.call("/billing/portal", h.as(a, { method: "POST", now: DAY46 }))).data.url).toBe("https://sandbox.polar.sh/portal/xyz");
    expect(JSON.parse(calls.at(-1)!.init.body as string)).toEqual({ customer_id: "cus_1", return_url: `${BASE}/cbam/#/account` });

    // A cancelled (ended) plan locks writing again; reading stays.
    expect((await webhook(subEvent({ status: "canceled", modified: "2027-03-20T10:00:00Z" }), "msg_2")).status).toBe(200);
    const later = await signinOn(h, DAY46 + 30 * DAY);
    expect((await h.call("/log/rows", h.as(later, { body: ROW, now: DAY46 + 30 * DAY }))).status).toBe(402);
    expect((await h.call("/log", { cookie: later.cookie, now: DAY46 + 30 * DAY })).status).toBe(200);
  });

  it("pins today only on localhost (the smoke test's day 46), never on a deployed host", async () => {
    const h = harness({ CBAM_TEST_TODAY: "2027-02-18" });
    const a = await h.signup();
    expect((await h.call("/session", { cookie: a.cookie })).data.today).toBe("2027-01-04");
    const res = await handleApi(new Request("http://localhost:8790/cbam/api/meta"), h.env, NOW);
    expect((await res.json() as any).today).toBe("2027-02-18");
  });

  it("keeps a paying account writable when this environment lacks the product ID", () => {
    const live = [{ id: "s", customer_id: "c", product_id: "prod_unknown", status: "active", current_period_end: null, cancel_at_period_end: 0 }];
    expect(vaultPlan({}, "2027-01-04", "2027-03-01", live).can_write).toBe(true);
    expect(vaultPlan({}, "2027-01-04", "2027-03-01", []).can_write).toBe(false);
    expect(vaultPlan({}, "2027-01-04", "2027-02-17", []).can_write).toBe(true);
  });
});

describe("the monthly reminder", () => {
  const FIRST_FEB = Date.parse("2027-02-01T08:00:00Z");
  const FIRST_MAR = Date.parse("2027-03-01T08:00:00Z");

  it("on the 1st only, once a month, with the month's result in the calculator's words", async () => {
    const h = harness(POLAR);
    const a = await h.signup();
    await h.call("/log/rows", h.as(a, { body: { ...ROW, date: "2027-01-05", value: "30000" } }));
    await h.call("/log/rows", h.as(a, { body: { ...ROW, date: "2027-01-12", value: "25000" } }));
    const run = (now: number) => runCbamReminders({ ...h.env, APP_URL: BASE }, h.mailer, now);
    expect(await run(FIRST_FEB - DAY)).toMatchObject({ sent: 0 });
    expect(await run(FIRST_FEB)).toMatchObject({ sent: 1 });
    expect(await run(FIRST_FEB)).toMatchObject({ sent: 0 });
    expect(await run(FIRST_FEB + 3600_000)).toMatchObject({ sent: 0 });
    const m = h.mailer.sent[0];
    expect(m.subject).toBe("PlainLab CBAM Records: 1 reminder");
    expect(m.text).toContain("It's the 1st of the month, the day for your monthly CBAM check.");
    expect(m.text).toContain("Monthly check for 1 Feb 2027: based on what you entered, your rolling 12-month total is £55,000, £50,000 or more.");
    expect(m.text).toContain("Based on what you entered, your total reached £50,000 on 12 January 2027.");
    expect(m.text).toContain("General information, not tax advice.");
    expect(m.text).not.toMatch(/liab|first return|deadline|must (file|register|report)/i);
    expect(m.text).toContain(`${BASE}/cbam/#/log`);
    expect(m.headers!["List-Unsubscribe"]).toMatch(new RegExp(`^<${BASE}/cbam/api/unsubscribe\\?t=[0-9a-f]{32}>$`));
  });

  it("stops with the off switch or one-click unsubscribe, and after the free days without a plan", async () => {
    const h = harness(POLAR);
    const a = await h.signup();
    const run = (now: number) => runCbamReminders({ ...h.env, APP_URL: BASE }, h.mailer, now);
    await h.call("/account", h.as(a, { method: "PATCH", body: { reminders: false } }));
    expect(await run(FIRST_FEB)).toMatchObject({ sent: 0 });
    await h.call("/account", h.as(a, { method: "PATCH", body: { reminders: true } }));
    const token = (h.db.raw.prepare("SELECT unsubscribe_token AS t FROM users").get() as { t: string }).t;
    expect((await h.call(`/unsubscribe?t=${token}`, { method: "POST", raw: "List-Unsubscribe=One-Click", type: "application/x-www-form-urlencoded", origin: null })).status).toBe(200);
    expect((await h.call("/account", { cookie: a.cookie })).data.reminders).toBe(false);
    expect(await run(FIRST_FEB)).toMatchObject({ sent: 0 });
    await h.call("/account", h.as(a, { method: "PATCH", body: { reminders: true } }));
    expect(await run(FIRST_FEB)).toMatchObject({ sent: 1 }); // day 29: free period
    expect(await run(FIRST_MAR)).toMatchObject({ sent: 0 }); // day 57: no plan
    expect(await cbamDigests(h.db, h.env, "2027-03-01")).toEqual([]);
  });

  it("says when the log is empty or the checks haven't started, and the Worker runs it with the others", async () => {
    expect(monthLine([], "2027-02-01")).toMatch(/^Your import log is empty/);
    const early = [{ id: 1, date: "2026-11-02", code: "73181590", description: "x", value_pence: 100, kg: null, origin: "IN", procedure: "normal" as const, notes: "" }];
    expect(monthLine(early, "2026-12-01")).toMatch(/^Based on what you entered, there's no monthly check yet: the first one is on 1 January 2027\./);
    const h = harness();
    await h.signup();
    const out = await runAll({ CBAM_DB: h.db, SHORTLETS_DB: {} as D1Database, RRA_DB: {} as D1Database, APP_URL: BASE } as any, Date.parse("2027-02-01T08:00:00Z"));
    expect(out.cbam).toMatchObject({ accounts: 1 });
  });
});
