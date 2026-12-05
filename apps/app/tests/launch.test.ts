// RRA launch features through the API: the 14-day trial and free plan
// paywall, Polar checkout/portal/webhooks (signed fixtures, stubbed fetch), the reminder off switch,
// and the daily reminder run. No network: mail goes to a FakeMailer and Polar's API is stubbed.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApi, type Env } from "../src/rra/api";
import { runRraReminders } from "../src/rra/reminders";
import { FakeMailer } from "../src/shared/mail";
import { accountsDb, signIn } from "./accounts-helper";
import { createD1 } from "./d1-sqlite.mjs";

const BASE = "https://app.plainlab.dev";
const NOW = Date.parse("2027-02-20T10:00:00Z"); // West Midlands window closes 14 Mar 2027: 22 days left
const DAY = 24 * 3600 * 1000;
const SECRET_BYTES = Buffer.from("rra webhook secret for tests only");
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;

let env: Env;
let db: ReturnType<typeof createD1>;
let accounts: ReturnType<typeof createD1>;
let mailer: FakeMailer;
let deferred: Promise<unknown>[];

beforeEach(() => {
  db = createD1("apps/app/migrations/rra");
  accounts = accountsDb();
  env = {
    RRA_DB: db,
    ACCOUNTS_DB: accounts,
    ALLOWED_ORIGINS: "",
    POLAR_ACCESS_TOKEN: "polar_test_token",
    POLAR_WEBHOOK_SECRET_RRA: SECRET,
    POLAR_PRODUCT_RRA_150: "prod_150",
    POLAR_PRODUCT_RRA_600: "prod_600",
  };
  mailer = new FakeMailer();
  deferred = [];
});
afterEach(() => vi.unstubAllGlobals());

interface Opts { method?: string; body?: unknown; csv?: string; cookie?: string; csrf?: string; origin?: string | null; ip?: string; now?: number; headers?: Record<string, string>; raw?: string }
async function call(path: string, o: Opts = {}) {
  const headers: Record<string, string> = { "cf-connecting-ip": o.ip ?? "203.0.113.1", ...o.headers };
  if (o.origin !== null) headers.origin = o.origin ?? BASE;
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers["x-csrf-token"] = o.csrf;
  let body: string | undefined = o.raw;
  if (o.csv !== undefined) { headers["content-type"] = "text/csv"; body = o.csv; }
  else if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  const res = await handleApi(new Request(BASE + "/rra/api" + path, { method: o.method ?? (body ? "POST" : "GET"), headers, body }), env, o.now ?? NOW, {
    mailer,
    waitUntil: (p) => deferred.push(p),
  });
  await Promise.all(deferred);
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, headers: res.headers };
}
async function signup(email = "owner@acme.co.uk", now = NOW) {
  const a = await signIn(accounts, email, now);
  const r = await call("/start", { cookie: a.cookie, csrf: a.csrf, body: { agency_name: "Acme Lettings", terms: true }, now });
  expect(r.status).toBe(201);
  return { cookie: a.cookie, csrf: a.csrf };
}
type Auth = Awaited<ReturnType<typeof signup>>;
const as = (a: Auth, o: Opts = {}): Opts => ({ cookie: a.cookie, csrf: a.csrf, ...o });
async function landlord(a: Auth) {
  return (await call("/landlords", as(a, { body: { name: "Sam Patel", email: "sam@x.co.uk" } }))).data.landlord.id as number;
}
const addProperty = (a: Auth, l: number, n: number, now = NOW) =>
  call("/properties", as(a, { body: { landlord_id: l, address: `${n} A Road`, postcode: "B1 1AA", council: "Birmingham", let_status: "let" }, now }));
const csvOf = (from: number, count: number) =>
  "landlord_name,landlord_email,address,postcode,council,let_status\n" +
  Array.from({ length: count }, (_, i) => `Sam Patel,sam@x.co.uk,${from + i} B Road,B1 1AA,Birmingham,let`).join("\n");

function sign(body: string, id = "msg_1", at = NOW) {
  const ts = String(Math.floor(at / 1000));
  const sig = createHmac("sha256", SECRET_BYTES).update(`${id}.${ts}.${body}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}`, "content-type": "application/json" };
}
function subscriptionEvent(type: string, o: { status?: string; product?: string; account?: string; app?: string; modified?: string; id?: string } = {}) {
  return JSON.stringify({
    type,
    data: {
      id: o.id ?? "sub_1",
      status: o.status ?? "active",
      customer_id: "cus_1",
      product_id: o.product ?? "prod_150",
      current_period_end: "2027-03-20T10:00:00Z",
      cancel_at_period_end: false,
      modified_at: o.modified ?? "2027-02-20T10:00:00Z",
      metadata: { app: o.app ?? "rra", account_id: o.account ?? "1" },
    },
  });
}
const webhook = (body: string, id = "msg_1", headers = sign(body, id)) => call("/billing/webhook", { method: "POST", raw: body, headers, origin: "https://polar.sh" });

describe("paywall: 14 days unlimited, then 5 active properties free", () => {
  it("lets a new agency add more than 5 on day 1, with a trial note", async () => {
    const a = await signup();
    const l = await landlord(a);
    for (let i = 1; i <= 7; i++) expect((await addProperty(a, l, i)).status).toBe(201);
    const s = await call("/session", { cookie: a.cookie });
    expect(s.data.billing.entitlement).toMatchObject({ phase: "trial", limit: null, trial_started_on: "2027-02-20", trial_ends_on: "2027-03-06", trial_days_left: 14 });
    expect(s.data.billing.note).toMatch(/Every feature is unlocked, with no limit, until the end of 5 Mar 2027 \(14 days left\)/);
  });

  it("on day 15 keeps existing data usable but needs a plan to add, import or restore beyond 5", async () => {
    const a = await signup();
    const l = await landlord(a);
    for (let i = 1; i <= 6; i++) await addProperty(a, l, i);
    const day15 = NOW + 14 * DAY;
    const s = await call("/session", { cookie: a.cookie, now: day15 });
    expect(s.data.billing.entitlement).toMatchObject({ phase: "free", limit: 5, trial_days_left: 0 });
    expect(s.data.billing.note).toMatch(/You're on the free plan: 5 of 5 active properties used \(6 saved/);

    const blocked = await addProperty(a, l, 7, day15);
    expect(blocked.status).toBe(402);
    expect(blocked.data).toMatchObject({ error: "plan_required", billing: { entitlement: { phase: "free", limit: 5 }, used: 6 } });
    expect(blocked.data.billing.plans.map((p: any) => [p.id, p.price, p.available])).toEqual([["rra_150", "£29/month", true], ["rra_600", "£49/month", true]]);

    // Existing data: readable, editable, exportable, archivable.
    const board = await call("/board", { cookie: a.cookie, now: day15 });
    expect(board.data.rows).toHaveLength(6);
    const id = board.data.rows[0].id;
    expect((await call(`/properties/${id}`, as(a, { method: "PATCH", body: { notes: "Still editable" }, now: day15 }))).status).toBe(200);
    expect((await call("/export.csv", { cookie: a.cookie, now: day15 })).status).toBe(200);
    expect((await call(`/properties/${id}/archive`, as(a, { method: "POST", now: day15 }))).status).toBe(200);
    // 5 active now: at the line, so adding or restoring still needs a plan.
    expect((await call(`/properties/${id}/restore`, as(a, { method: "POST", now: day15 }))).status).toBe(402);
    expect((await addProperty(a, l, 8, day15)).status).toBe(402);

    // Import: the dry run warns, the real import refuses the whole file.
    const dry = await call("/import?dry_run=1", as(a, { csv: csvOf(20, 2), now: day15 }));
    expect(dry.data).toMatchObject({ ready: 2, plan_room: 0, needs_plan: true });
    const imp = await call("/import", as(a, { csv: csvOf(20, 2), now: day15 }));
    expect([imp.status, imp.data.error]).toEqual([402, "plan_required"]);
    expect(imp.data.message).toMatch(/Nothing was imported/);
    expect((await call("/board", { cookie: a.cookie, now: day15 })).data.rows).toHaveLength(5);
  });

  it("allows adds up to 5 on the free plan", async () => {
    const a = await signup();
    const l = await landlord(a);
    const day15 = NOW + 14 * DAY;
    for (let i = 1; i <= 5; i++) expect((await addProperty(a, l, i, day15)).status).toBe(201);
    expect((await addProperty(a, l, 6, day15)).status).toBe(402);
  });

  it("holds the limit under a burst of concurrent adds", async () => {
    const a = await signup();
    const l = await landlord(a);
    const day15 = NOW + 14 * DAY;
    const burst = await Promise.all(Array.from({ length: 10 }, (_, i) => addProperty(a, l, i + 1, day15)));
    expect(burst.filter((r) => r.status === 201)).toHaveLength(5);
    expect(burst.filter((r) => r.status === 402)).toHaveLength(5);
  });

  it("a live plan raises the limit to the plan's size; a revoked one drops back", async () => {
    const a = await signup();
    const l = await landlord(a);
    const day15 = NOW + 14 * DAY;
    for (let i = 1; i <= 5; i++) await addProperty(a, l, i, day15);
    expect((await webhook(subscriptionEvent("subscription.active"))).status).toBe(200);
    expect((await addProperty(a, l, 6, day15)).status).toBe(201);
    const b = await call("/billing", { cookie: a.cookie, now: day15 });
    expect(b.data).toMatchObject({ entitlement: { phase: "paid", limit: 150, plan: { id: "rra_150", renews_on: "2027-03-20" } }, used: 6, note: null, portal: true });
    expect((await webhook(subscriptionEvent("subscription.revoked", { status: "canceled", modified: "2027-03-01T00:00:00Z" }), "msg_2")).status).toBe(200);
    expect((await addProperty(a, l, 7, day15)).status).toBe(402);
  });
});

describe("Polar", () => {
  it("rejects webhooks without a valid, fresh signature", async () => {
    await signup();
    const body = subscriptionEvent("subscription.active");
    expect((await webhook(body, "m", { ...sign(body), "webhook-signature": "v1,AAAA" })).status).toBe(401);
    expect((await webhook(body, "m", sign(body, "m", NOW - 10 * 60_000))).status).toBe(401);
    expect((await webhook(body.replace("prod_150", "prod_600"), "msg_1", sign(body))).status).toBe(401);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM subscriptions").get()).toEqual({ n: 0 });
  });

  it("applies a retried event whose first delivery failed half-way (QA F1)", async () => {
    await signup();
    // The first delivery's subscription write fails; the event must not be marked as handled.
    db.raw.exec("CREATE TRIGGER fail_once BEFORE INSERT ON subscriptions BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect((await webhook(subscriptionEvent("subscription.created"), "evt_1")).status).toBe(500);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM billing_events").get()).toEqual({ n: 0 });
    db.raw.exec("DROP TRIGGER fail_once");
    // Polar's retry of the same event now applies it, and only then is it recorded.
    const retry = await webhook(subscriptionEvent("subscription.created"), "evt_1");
    expect([retry.status, retry.data.duplicate]).toEqual([200, undefined]);
    expect(db.raw.prepare("SELECT id, status FROM subscriptions").get()).toEqual({ id: "sub_1", status: "active" });
    expect((await webhook(subscriptionEvent("subscription.created"), "evt_1")).data).toMatchObject({ duplicate: true });
  });

  it("ignores repeats, older events, other apps and unknown accounts", async () => {
    await signup();
    expect((await webhook(subscriptionEvent("subscription.active", { modified: "2027-02-21T00:00:00Z" }))).status).toBe(200);
    expect((await webhook(subscriptionEvent("subscription.active"))).data).toMatchObject({ duplicate: true });
    await webhook(subscriptionEvent("subscription.canceled", { status: "canceled", modified: "2027-02-20T00:00:00Z" }), "msg_old");
    expect(db.raw.prepare("SELECT status FROM subscriptions").get()).toEqual({ status: "active" });
    expect((await webhook(subscriptionEvent("subscription.active", { app: "short-lets", id: "sub_x" }), "msg_x")).data.ignored).toBe("not for this app");
    expect((await webhook(subscriptionEvent("subscription.active", { account: "99", id: "sub_y" }), "msg_y")).data.ignored).toBe("not for this app");
    expect((await webhook(JSON.stringify({ type: "order.paid", data: { id: "o1" } }), "msg_z")).status).toBe(202);
  });

  it("applies a retried event when the first delivery failed while saving the subscription", async () => {
    await signup();
    const body = subscriptionEvent("subscription.created");
    // Simulate a one-off D1 failure on the subscriptions write.
    db.raw.prepare("CREATE TRIGGER fail_sub BEFORE INSERT ON subscriptions BEGIN SELECT RAISE(ABORT, 'D1 hiccup'); END").run();
    const failed = await webhook(body, "evt_retry").then((r) => r.status, () => 500);
    expect(failed).toBeGreaterThanOrEqual(500);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM billing_events WHERE webhook_id = 'evt_retry'").get()).toEqual({ n: 0 });
    db.raw.prepare("DROP TRIGGER fail_sub").run();
    // Polar retries the identical delivery (same webhook-id): it must be applied, not skipped as a duplicate.
    const retry = await webhook(body, "evt_retry");
    expect([retry.status, retry.data.duplicate]).toEqual([200, undefined]);
    expect(db.raw.prepare("SELECT status, product_id FROM subscriptions").get()).toEqual({ status: "active", product_id: "prod_150" });
    expect((await webhook(body, "evt_retry")).data).toMatchObject({ duplicate: true });
  });

  it("opens a sandbox checkout with the account in metadata, and the portal after a subscription", async () => {
    await signIn(accounts, "someone-else@example.com", NOW); // so the PlainLab user id (2) differs from the agency id (1)
    const a = await signup();
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const out = url.endsWith("/v1/checkouts/") ? { url: "https://sandbox.polar.sh/checkout/abc" } : { customer_portal_url: "https://sandbox.polar.sh/portal/xyz" };
      return new Response(JSON.stringify(out), { status: 201 });
    });
    expect((await call("/billing/checkout", as(a, { body: { plan: "nope" } }))).status).toBe(400);
    const r = await call("/billing/checkout", as(a, { body: { plan: "rra_600" } }));
    expect(r.data).toEqual({ ok: true, url: "https://sandbox.polar.sh/checkout/abc" });
    expect(calls[0].url).toBe("https://sandbox-api.polar.sh/v1/checkouts/");
    expect((calls[0].init.headers as Record<string, string>)["polar-version"]).toBe("2026-10");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      products: ["prod_600"],
      customer_email: "owner@acme.co.uk",
      metadata: { app: "rra", account_id: "1", plainlab_user_id: "2" },
      success_url: `${BASE}/rra/account?checkout=done`,
    });
    expect((await call("/billing/portal", as(a, { method: "POST" }))).status).toBe(404);
    await webhook(subscriptionEvent("subscription.active"));
    expect((await call("/billing/checkout", as(a, { body: { plan: "rra_600" } }))).status).toBe(409);
    expect((await call("/billing/portal", as(a, { method: "POST" }))).data.url).toBe("https://sandbox.polar.sh/portal/xyz");
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ customer_id: "cus_1", return_url: `${BASE}/rra/account` });
  });

  it("says plans aren't available when Polar isn't configured", async () => {
    const a = await signup();
    delete env.POLAR_ACCESS_TOKEN;
    const off = await call("/billing/checkout", as(a, { body: { plan: "rra_150" } }));
    expect(off.status).toBe(503);
    expect(off.data.message).toBe("Plans aren't available to buy yet."); // the plan card's own words
    expect((await call("/billing", { cookie: a.cookie })).data.plans.every((p: any) => !p.available)).toBe(true);
  });
});

describe("reminder emails", () => {
  async function setup() {
    const a = await signup();
    const l = await landlord(a);
    await addProperty(a, l, 1);
    await call("/properties", as(a, { body: { landlord_id: l, address: "Not Let", postcode: "B1 1AA", council: "Birmingham", let_status: "not_let" } }));
    return a;
  }
  const run = (now: number) => runRraReminders({ RRA_DB: db, APP_URL: BASE }, mailer, now);

  it("sends one digest per threshold (30, 7, 1 days), once, with an unsubscribe link and header", async () => {
    await setup();
    expect(await run(NOW)).toMatchObject({ sent: 1 });
    expect(await run(NOW)).toMatchObject({ sent: 0, skipped: 1 });
    expect(await run(NOW + 3 * DAY)).toMatchObject({ sent: 0 });
    await run(Date.parse("2027-03-08T08:00:00Z")); // 6 days left: the 7-day reminder
    await run(Date.parse("2027-03-13T08:00:00Z")); // 1 day left
    await run(Date.parse("2027-03-14T08:00:00Z")); // last day: already reminded at 1 day
    expect(mailer.sent.map((m) => /window closes 14 Mar 2027, (.*)\./.exec(m.text)![1])).toEqual(["22 days left", "6 days left", "1 day left"]);
    const m = mailer.sent[0];
    expect(m.text).not.toMatch(/Not Let/);
    expect(m.headers!["List-Unsubscribe"]).toMatch(new RegExp(`^<${BASE}/rra/api/unsubscribe\\?t=[0-9a-f]{32}>$`));
    expect(m.headers!["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(m.text).toMatch(new RegExp(`${BASE}/rra/unsubscribe\\?t=[0-9a-f]{32}`));
  });

  it("retries the next day when sending fails or the cap is hit", async () => {
    await setup();
    mailer.next.push({ ok: false, reason: "capped", status: 429 });
    expect(await run(NOW)).toMatchObject({ sent: 0, failed: 1, capped: true });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM reminder_log").get()).toEqual({ n: 0 });
    expect(await run(NOW + DAY)).toMatchObject({ sent: 1 });
  });

  it("stops when the agency turns reminders off, by one-click unsubscribe or in Account", async () => {
    const a = await setup();
    const token = (db.raw.prepare("SELECT unsubscribe_token AS t FROM agencies").get() as { t: string }).t;
    const r = await call(`/unsubscribe?t=${token}`, { method: "POST", raw: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" }, origin: null });
    expect(r.status).toBe(200);
    // A link that matches no account says so, and changes nothing (QA L8).
    for (const bad of ["bad", "0".repeat(32)]) {
      const no = await call(`/unsubscribe?t=${bad}`, { method: "POST", raw: "", headers: { "content-type": "application/x-www-form-urlencoded" }, origin: null });
      expect([no.status, no.data.error, no.data.message]).toEqual([404, "invalid_link", expect.stringMatching(/isn't valid, so nothing has changed/)]);
    }
    expect(await run(NOW)).toMatchObject({ accounts: 0, sent: 0 });
    expect((await call("/account", { cookie: a.cookie })).data.reminders).toBe(false);
    expect((await call("/account", as(a, { method: "PATCH", body: { reminders: "yes" } }))).status).toBe(400);
    expect((await call("/account", as(a, { method: "PATCH", body: { reminders: true } }))).data.reminders).toBe(true);
    expect(await run(NOW)).toMatchObject({ sent: 1 });
  });

  it("stops at the day's reminder mail budget", async () => {
    await setup();
    db.raw.prepare("INSERT INTO mail_daily (day, sent, capped) VALUES ('2027-02-20', 40, 0)").run();
    expect(await run(NOW)).toMatchObject({ sent: 0, capped: true });
  });
});
