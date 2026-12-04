// Short-lets launch features through the API: password reset by email, the 14-day trial and the
// 1-property free plan, Polar checkout/portal/webhooks (signed fixtures, stubbed fetch), the reminder
// off switch, and the daily licence/certificate reminder run. No network: mail goes to a FakeMailer
// and Polar's API is stubbed.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApi, type Env } from "../src/short-lets/api";
import { coveredIds, reminderLimit, runShortletsReminders } from "../src/short-lets/reminders";
import { FakeMailer } from "../src/shared/mail";
import { runAll } from "../workers/reminders/index";
import { createD1 } from "./d1-sqlite.mjs";

const BASE = "https://app.plainlab.dev";
const NOW = Date.parse("2027-01-04T10:00:00Z");
const DAY = 24 * 3600 * 1000;
const DAY15 = NOW + 14 * DAY; // 18 Jan 2027: the first day of the free plan
const SECRET_BYTES = Buffer.from("short-lets webhook secret for tests only");
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;
const PRODUCTS = { POLAR_PRODUCT_SL_5_MONTHLY: "prod_5m", POLAR_PRODUCT_SL_5_YEARLY: "prod_5y", POLAR_PRODUCT_SL_20_MONTHLY: "prod_20m" };

let env: Env;
let db: ReturnType<typeof createD1>;
let mailer: FakeMailer;
let deferred: Promise<unknown>[];

beforeEach(() => {
  db = createD1("apps/app/migrations/short-lets");
  env = { SHORTLETS_DB: db, ALLOWED_ORIGINS: "", POLAR_ACCESS_TOKEN: "polar_test_token", POLAR_WEBHOOK_SECRET_SHORTLETS: SECRET, ...PRODUCTS };
  mailer = new FakeMailer();
  deferred = [];
});
afterEach(() => vi.unstubAllGlobals());

interface Opts { method?: string; body?: unknown; cookie?: string; csrf?: string; origin?: string | null; ip?: string; now?: number; headers?: Record<string, string>; raw?: string; base?: string }
async function call(path: string, o: Opts = {}) {
  const headers: Record<string, string> = { "cf-connecting-ip": o.ip ?? "203.0.113.1", ...o.headers };
  const base = o.base ?? BASE;
  if (o.origin !== null) headers.origin = o.origin ?? base;
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers["x-csrf-token"] = o.csrf;
  let body: string | undefined = o.raw;
  if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  const res = await handleApi(new Request(base + "/short-lets/api" + path, { method: o.method ?? (body ? "POST" : "GET"), headers, body }), env, o.now ?? NOW, {
    mailer,
    waitUntil: (p) => deferred.push(p),
  });
  await Promise.all(deferred);
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, headers: res.headers };
}
async function signup(email = "host@example.com", now = NOW) {
  const r = await call("/signup", { body: { email, password: "a good password" }, now });
  expect(r.status).toBe(201);
  return { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: r.data.csrf as string };
}
type Auth = Awaited<ReturnType<typeof signup>>;
const as = (a: Auth, o: Opts = {}): Opts => ({ cookie: a.cookie, csrf: a.csrf, ...o });
const PROP = { nation: "scotland", address1: "1 Sample Street", town: "Exampleton", postcode: "ZZ1 1ZZ", council: "Highland Council", max_guests: 4, let_type: "secondary_letting" };
const addProperty = (a: Auth, n: number, now = NOW) => call("/properties", as(a, { body: { ...PROP, name: `Cottage ${n}` }, now }));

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
      product_id: o.product ?? "prod_5m",
      current_period_end: "2027-02-18T10:00:00Z",
      cancel_at_period_end: false,
      modified_at: o.modified ?? "2027-01-18T10:00:00Z",
      metadata: { app: o.app ?? "short-lets", account_id: o.account ?? "1" },
    },
  });
}
const webhook = (body: string, id = "msg_1", headers = sign(body, id)) => call("/billing/webhook", { method: "POST", raw: body, headers, origin: "https://polar.sh" });
const tokenFrom = (text: string) => /#\/reset\/([A-Za-z0-9_-]{43})/.exec(text)![1];

describe("password reset", () => {
  it("answers the same whether or not the email has an account, and emails a link only to real accounts", async () => {
    await signup();
    const known = await call("/password/forgot", { body: { email: "HOST@example.com" } });
    const unknown = await call("/password/forgot", { body: { email: "nobody@example.com" } });
    expect([known.status, known.data]).toEqual([unknown.status, unknown.data]);
    expect(known.data.message).toMatch(/If an account uses that email/);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: "host@example.com", kind: "password_reset", subject: "Reset your PlainLab Short-lets password" });
    expect(mailer.sent[0].text).toMatch(new RegExp(`${BASE}/short-lets/#/reset/[A-Za-z0-9_-]{43}`));
    const rows = db.raw.prepare("SELECT token_hash FROM password_resets").all() as { token_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toBe(tokenFrom(mailer.sent[0].text));
    expect((await call("/password/forgot", { body: { email: "not an email" } })).status).toBe(400);
  });

  it("resets once with the token (8+ characters), signs out other sessions and signs in", async () => {
    const old = await signup();
    await call("/password/forgot", { body: { email: "host@example.com" } });
    const token = tokenFrom(mailer.sent[0].text);
    expect((await call("/password/reset", { body: { token, password: "short" } })).data.errors.password).toMatch(/8 characters/);
    const r = await call("/password/reset", { body: { token, password: "new pass" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toMatch(/^__Host-sl_sid=/);
    expect((await call("/session", { cookie: old.cookie })).data.signed_in).toBe(false);
    expect((await call("/password/reset", { body: { token, password: "another new password" } })).data.error).toBe("invalid_token");
    expect((await call("/signin", { body: { email: "host@example.com", password: "new pass" } })).status).toBe(200);
    expect((await call("/signin", { body: { email: "host@example.com", password: "a good password" } })).status).toBe(401);
  });

  it("expires the link after an hour", async () => {
    await signup();
    await call("/password/forgot", { body: { email: "host@example.com" } });
    const token = tokenFrom(mailer.sent[0].text);
    expect((await call("/password/reset", { body: { token, password: "a brand new password" }, now: NOW + 3600_000 + 1 })).status).toBe(400);
  });

  it("limits requests per address and emails per account, and never fails when mail does", async () => {
    await signup();
    for (let i = 0; i < 4; i++) expect((await call("/password/forgot", { body: { email: "host@example.com" }, ip: `198.51.100.${i}` })).status).toBe(200);
    expect(mailer.sent).toHaveLength(3);
    for (let i = 0; i < 5; i++) await call("/password/forgot", { body: { email: `x${i}@example.com` }, ip: "192.0.2.77" });
    expect((await call("/password/forgot", { body: { email: "host@example.com" }, ip: "192.0.2.77" })).status).toBe(429);

    await signup("other@example.com");
    mailer.next.push({ ok: false, reason: "capped", status: 429 });
    expect((await call("/password/forgot", { body: { email: "other@example.com" }, ip: "192.0.2.1" })).status).toBe(200);
    expect(mailer.sent).toHaveLength(3);
  });
});

describe("paywall: 14 days unlimited, then 1 property free", () => {
  it("lets a new host add several on day 1, with a trial note", async () => {
    const a = await signup();
    for (let i = 1; i <= 3; i++) expect((await addProperty(a, i)).status).toBe(201);
    const d = await call("/dashboard", { cookie: a.cookie });
    expect(d.data.billing.entitlement).toMatchObject({ phase: "trial", limit: null, trial_started_on: "2027-01-04", trial_ends_on: "2027-01-18", trial_days_left: 14 });
    expect(d.data.billing.note).toMatch(/Every feature is unlocked, with no limit, until the end of 17 Jan 2027 \(14 days left\)\. After that the free plan keeps 1 property/);
    expect(d.data.properties.every((p: any) => p.reminders_covered)).toBe(true);
  });

  it("on day 15 keeps every property readable, editable and exportable, but adding needs a plan", async () => {
    const a = await signup();
    for (let i = 1; i <= 3; i++) await addProperty(a, i);
    const d = await call("/dashboard", { cookie: a.cookie, now: DAY15 });
    expect(d.data.billing.entitlement).toMatchObject({ phase: "free", limit: 1, trial_days_left: 0 });
    expect(d.data.billing.note).toBe("You're on the free plan: 1 of 1 property used (3 saved; all stay readable, editable and exportable). Adding more needs a plan.");
    // Reminders cover the first property added only.
    expect(d.data.properties.filter((p: any) => p.reminders_covered).map((p: any) => p.name)).toEqual(["Cottage 1"]);

    const blocked = await addProperty(a, 4, DAY15);
    expect(blocked.status).toBe(402);
    expect(blocked.data).toMatchObject({ error: "plan_required", billing: { entitlement: { phase: "free", limit: 1 }, used: 3 } });
    expect(blocked.data.billing.plans.map((p: any) => [p.id, p.price, p.available])).toEqual([
      ["sl_5_month", "£9/month", true],
      ["sl_5_year", "£79/year", true],
      ["sl_20_month", "£19/month", true],
    ]);

    const id = d.data.properties[2].id;
    expect((await call(`/properties/${id}`, { cookie: a.cookie, now: DAY15 })).status).toBe(200);
    expect((await call(`/properties/${id}`, as(a, { method: "PUT", body: { ...PROP, name: "Renamed" }, now: DAY15 }))).status).toBe(200);
    expect((await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "X1", expiry_date: "2027-06-01" }, now: DAY15 }))).status).toBe(200);
    expect((await call("/export.csv", { cookie: a.cookie, now: DAY15 })).status).toBe(200);
    expect((await call("/export.ics", { cookie: a.cookie, now: DAY15 })).status).toBe(200);
    // Deleting down to 0 frees the slot again.
    for (const p of d.data.properties) await call(`/properties/${p.id}`, as(a, { method: "DELETE", now: DAY15 }));
    expect((await addProperty(a, 5, DAY15)).status).toBe(201);
    expect((await addProperty(a, 6, DAY15)).status).toBe(402);
  });

  it("before the line, a gentle note; adds are allowed up to 1", async () => {
    const a = await signup();
    const d = await call("/dashboard", { cookie: a.cookie, now: DAY15 });
    expect(d.data.billing.note).toBe("You're on the free plan: 0 of 1 property used. To go past 1, choose a plan.");
  });

  it("holds the limit under a burst of concurrent adds", async () => {
    const a = await signup();
    const burst = await Promise.all(Array.from({ length: 6 }, (_, i) => addProperty(a, i + 1, DAY15)));
    expect(burst.filter((r) => r.status === 201)).toHaveLength(1);
    expect(burst.filter((r) => r.status === 402)).toHaveLength(5);
  });

  it("a live plan raises the limit to the plan's size; a revoked one drops back", async () => {
    const a = await signup();
    await addProperty(a, 1, DAY15);
    expect((await webhook(subscriptionEvent("subscription.active"))).status).toBe(200);
    for (let i = 2; i <= 5; i++) expect((await addProperty(a, i, DAY15)).status).toBe(201);
    expect((await addProperty(a, 6, DAY15)).status).toBe(402);
    const b = await call("/billing", { cookie: a.cookie, now: DAY15 });
    expect(b.data).toMatchObject({ entitlement: { phase: "paid", limit: 5, plan: { id: "sl_5_month", renews_on: "2027-02-18" } }, used: 5, note: null, portal: true });
    expect((await webhook(subscriptionEvent("subscription.revoked", { status: "canceled", modified: "2027-01-20T00:00:00Z" }), "msg_2")).status).toBe(200);
    expect((await call("/billing", { cookie: a.cookie, now: DAY15 })).data.entitlement).toMatchObject({ phase: "free", limit: 1 });
  });

  it("pins today only on localhost (SHORTLETS_TEST_TODAY)", async () => {
    env.SHORTLETS_TEST_TODAY = "2027-01-18";
    const local = "http://localhost:8789";
    const a = await call("/signup", { body: { email: "pin@example.com", password: "a good password" }, base: local });
    const cookie = a.headers.get("set-cookie")!.split(";")[0];
    expect((await call("/session", { cookie, base: local })).data.today).toBe("2027-01-18");
    expect((await call("/session", { cookie })).data.today).toBe("2027-01-04");
  });
});

describe("Polar", () => {
  it("rejects webhooks without a valid, fresh signature, and events for RRA", async () => {
    await signup();
    const body = subscriptionEvent("subscription.active");
    expect((await webhook(body, "m", { ...sign(body), "webhook-signature": "v1,AAAA" })).status).toBe(401);
    expect((await webhook(body, "m", sign(body, "m", NOW - 10 * 60_000))).status).toBe(401);
    expect((await webhook(subscriptionEvent("subscription.active", { app: "rra", id: "sub_r" }), "msg_r")).data.ignored).toBe("not for this app");
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM subscriptions").get()).toEqual({ n: 0 });
    delete env.POLAR_WEBHOOK_SECRET_SHORTLETS;
    expect((await webhook(body)).status).toBe(503);
  });

  it("opens a sandbox checkout with the account in metadata, and the portal after a subscription", async () => {
    const a = await signup();
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const out = url.endsWith("/v1/checkouts/") ? { url: "https://sandbox.polar.sh/checkout/abc" } : { customer_portal_url: "https://sandbox.polar.sh/portal/xyz" };
      return new Response(JSON.stringify(out), { status: 201 });
    });
    expect((await call("/billing/checkout", as(a, { body: { plan: "rra_150" } }))).status).toBe(400);
    const r = await call("/billing/checkout", as(a, { body: { plan: "sl_5_year" } }));
    expect(r.data).toEqual({ ok: true, url: "https://sandbox.polar.sh/checkout/abc" });
    expect(calls[0].url).toBe("https://sandbox-api.polar.sh/v1/checkouts/");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      products: ["prod_5y"],
      customer_email: "host@example.com",
      metadata: { app: "short-lets", account_id: "1" },
      success_url: `${BASE}/short-lets/#/account?checkout=done`,
    });
    expect((await call("/billing/portal", as(a, { method: "POST" }))).status).toBe(404);
    await webhook(subscriptionEvent("subscription.active"));
    expect((await call("/billing/checkout", as(a, { body: { plan: "sl_20_month" } }))).status).toBe(409);
    expect((await call("/billing/portal", as(a, { method: "POST" }))).data.url).toBe("https://sandbox.polar.sh/portal/xyz");
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ customer_id: "cus_1", return_url: `${BASE}/short-lets/#/account` });
  });

  it("says plans aren't available when Polar isn't configured", async () => {
    const a = await signup();
    delete env.POLAR_ACCESS_TOKEN;
    const off = await call("/billing/checkout", as(a, { body: { plan: "sl_5_month" } }));
    expect(off.status).toBe(503);
    expect(off.data.message).toBe("Plans aren't available to buy yet."); // the plan card's own words
    expect((await call("/billing", { cookie: a.cookie })).data.plans.every((p: any) => !p.available)).toBe(true);
  });
});

describe("reminder emails", () => {
  const run = (now: number, e: Partial<Env> = env) => runShortletsReminders({ SHORTLETS_DB: db, APP_URL: BASE, ...e } as any, mailer, now);
  async function setup() {
    const a = await signup();
    const id = (await addProperty(a, 1)).data.property.id;
    await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "licensed", licence_number: "X1", expiry_date: "2027-03-01" } })); // 56 days
    await call(`/properties/${id}/certificates/gas`, as(a, { method: "PUT", body: { date: "2027-01-10" } })); // 6 days
    return { a, id };
  }

  it("sends one digest at 90, 30 and 7 days, once each, with an unsubscribe link and header", async () => {
    await setup();
    expect(await run(NOW)).toMatchObject({ sent: 1 });
    expect(mailer.sent[0].text).toMatch(/Cottage 1: Gas safety certificate due 10 Jan 2027 \(6 days left\)\./);
    expect(mailer.sent[0].text).toMatch(/Cottage 1: licence expires 1 Mar 2027 \(56 days left\)\./);
    expect(await run(NOW)).toMatchObject({ sent: 0, skipped: 1 });
    await run(Date.parse("2027-01-30T08:00:00Z")); // licence: 30 days
    await run(Date.parse("2027-02-22T08:00:00Z")); // licence: 7 days
    await run(Date.parse("2027-02-23T08:00:00Z")); // nothing new
    expect(mailer.sent).toHaveLength(3);
    const m = mailer.sent[0];
    expect(m.subject).toBe("PlainLab Short-lets: 2 reminders");
    expect(m.headers!["List-Unsubscribe"]).toMatch(new RegExp(`^<${BASE}/short-lets/api/unsubscribe\\?t=[0-9a-f]{32}>$`));
    expect(m.text).toMatch(new RegExp(`${BASE}/short-lets/#/unsubscribe/[0-9a-f]{32}`));
  });

  it("skips a licence with a renewal submitted", async () => {
    const { a, id } = await setup();
    await call(`/properties/${id}/licence`, as(a, { method: "PUT", body: { status: "renewal", licence_number: "X1", expiry_date: "2027-03-01", renewal_submitted_on: "2027-01-02" } }));
    await run(NOW);
    expect(mailer.sent[0].text).not.toMatch(/licence expires/);
  });

  it("on the free plan, reminds only for the first property; a plan covers more", async () => {
    const { a } = await setup();
    const second = (await addProperty(a, 2)).data.property.id;
    await call(`/properties/${second}/certificates/eicr`, as(a, { method: "PUT", body: { date: "2027-01-25" } }));
    await run(DAY15);
    expect(mailer.sent[0].text).not.toMatch(/Cottage 2/);
    await webhook(subscriptionEvent("subscription.active"));
    await run(DAY15 + DAY);
    expect(mailer.sent[1].text).toMatch(/Cottage 2: Electrical safety \(EICR\) due 25 Jan 2027/);
  });

  it("keeps a paying host's reminders when this environment lacks the product IDs", () => {
    const live = [{ id: "s", customer_id: "c", product_id: "prod_unknown", status: "active", current_period_end: null, cancel_at_period_end: 0 }];
    expect(reminderLimit({}, "2027-01-04", "2027-02-01", live)).toBe(20);
    expect(reminderLimit({}, "2027-01-04", "2027-02-01", [])).toBe(1);
    expect(reminderLimit({}, "2027-01-04", "2027-01-05", [])).toBeNull();
    expect([...coveredIds([9, 3, 5], 2)]).toEqual([3, 5]);
  });

  it("stops when the host turns reminders off, by one-click unsubscribe or in Account", async () => {
    const { a } = await setup();
    const token = (db.raw.prepare("SELECT unsubscribe_token AS t FROM users").get() as { t: string }).t;
    const r = await call(`/unsubscribe?t=${token}`, { method: "POST", raw: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" }, origin: null });
    expect(r.status).toBe(200);
    expect(await run(NOW)).toMatchObject({ accounts: 0, sent: 0 });
    expect((await call("/account", { cookie: a.cookie })).data).toMatchObject({ user: { email: "host@example.com" }, reminders: false });
    expect((await call("/account", as(a, { method: "PATCH", body: { reminders: "yes" } }))).status).toBe(400);
    expect((await call("/account", as(a, { method: "PATCH", body: { reminders: true } }))).data.reminders).toBe(true);
    expect(await run(NOW)).toMatchObject({ sent: 1 });
  });

  it("retries the next day when the cap is hit", async () => {
    await setup();
    mailer.next.push({ ok: false, reason: "capped", status: 429 });
    expect(await run(NOW)).toMatchObject({ sent: 0, failed: 1, capped: true });
    expect(await run(NOW + DAY)).toMatchObject({ sent: 1 });
  });

  it("the scheduled Worker runs both apps, and one app failing doesn't stop the other", async () => {
    await setup();
    const out = await runAll({ SHORTLETS_DB: db, RRA_DB: {} as D1Database, APP_URL: BASE } as any, NOW);
    expect(out.rra).toEqual({ error: true });
    expect(out.short_lets).toMatchObject({ accounts: 1 });
    vi.restoreAllMocks();
  });
});
