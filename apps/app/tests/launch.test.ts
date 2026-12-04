// RRA launch features through the API: password reset by email, the 14-day trial and free plan
// paywall, Polar checkout/portal/webhooks (signed fixtures, stubbed fetch), the reminder off switch,
// and the daily reminder run. No network: mail goes to a FakeMailer and Polar's API is stubbed.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApi, type Env } from "../src/rra/api";
import { runRraReminders } from "../src/rra/reminders";
import { FakeMailer } from "../src/shared/mail";
import { createD1 } from "./d1-sqlite.mjs";

const BASE = "https://app.plainlab.dev";
const NOW = Date.parse("2027-02-20T10:00:00Z"); // West Midlands window closes 14 Mar 2027: 22 days left
const DAY = 24 * 3600 * 1000;
const SECRET_BYTES = Buffer.from("rra webhook secret for tests only");
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;

let env: Env;
let db: ReturnType<typeof createD1>;
let mailer: FakeMailer;
let deferred: Promise<unknown>[];

beforeEach(() => {
  db = createD1("apps/app/migrations/rra");
  env = {
    RRA_DB: db,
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
  const r = await call("/signup", { body: { agency_name: "Acme Lettings", email, password: "a long password", terms: true }, now });
  expect(r.status).toBe(201);
  return { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: r.data.csrf as string };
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

describe("password reset", () => {
  it("answers the same whether or not the email has an account, and emails a link only to real accounts", async () => {
    await signup();
    const known = await call("/password/forgot", { body: { email: "OWNER@acme.co.uk" } });
    const unknown = await call("/password/forgot", { body: { email: "nobody@acme.co.uk" } });
    expect([known.status, known.data]).toEqual([unknown.status, unknown.data]);
    expect(known.data.message).toMatch(/If an account uses that email/);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: "owner@acme.co.uk", kind: "password_reset", subject: "Reset your RRA Register Tracker password" });
    expect(mailer.sent[0].text).toMatch(new RegExp(`${BASE}/rra/reset#token=[A-Za-z0-9_-]{43}`));
    // Only a hash is stored.
    const token = /#token=([A-Za-z0-9_-]{43})/.exec(mailer.sent[0].text)![1];
    const rows = db.raw.prepare("SELECT token_hash FROM password_resets").all() as { token_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toBe(token);
  });

  it("resets once with the token, signs out other sessions and signs in", async () => {
    const old = await signup();
    await call("/password/forgot", { body: { email: "owner@acme.co.uk" } });
    const token = /#token=([A-Za-z0-9_-]{43})/.exec(mailer.sent[0].text)![1];
    expect((await call("/password/reset", { body: { token, password: "short" } })).data.errors.password).toMatch(/10 characters/);
    const r = await call("/password/reset", { body: { token, password: "a brand new password" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toMatch(/^__Host-rra_sid=/);
    expect((await call("/session", { cookie: old.cookie })).data.signed_in).toBe(false);
    const again = await call("/password/reset", { body: { token, password: "another new password" } });
    expect([again.status, again.data.error]).toEqual([400, "invalid_token"]);
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a brand new password" } })).status).toBe(200);
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" } })).status).toBe(401);
  });

  it("expires tokens after an hour, and a newer request cancels the older link", async () => {
    await signup();
    await call("/password/forgot", { body: { email: "owner@acme.co.uk" } });
    await call("/password/forgot", { body: { email: "owner@acme.co.uk" } });
    const [first, second] = mailer.sent.map((m) => /#token=([A-Za-z0-9_-]{43})/.exec(m.text)![1]);
    expect((await call("/password/reset", { body: { token: first, password: "a brand new password" } })).status).toBe(400);
    expect((await call("/password/reset", { body: { token: second, password: "a brand new password" }, now: NOW + 3600_000 + 1 })).status).toBe(400);
  });

  it("limits requests per address and emails per account, with the same answer", async () => {
    await signup();
    for (let i = 0; i < 4; i++) expect((await call("/password/forgot", { body: { email: "owner@acme.co.uk" }, ip: `198.51.100.${i}` })).status).toBe(200);
    expect(mailer.sent).toHaveLength(3); // 3 emails per account per hour
    for (let i = 0; i < 5; i++) await call("/password/forgot", { body: { email: `x${i}@acme.co.uk` }, ip: "192.0.2.77" });
    expect((await call("/password/forgot", { body: { email: "owner@acme.co.uk" }, ip: "192.0.2.77" })).status).toBe(429);
  });

  it("never fails the request when mail fails or the daily cap is hit", async () => {
    await signup();
    mailer.next.push({ ok: false, reason: "capped", status: 429 });
    const r = await call("/password/forgot", { body: { email: "owner@acme.co.uk" } });
    expect(r.status).toBe(200);
    expect(mailer.sent).toHaveLength(0);
    expect(db.raw.prepare("SELECT sent, capped FROM mail_daily").get()).toEqual({ sent: 0, capped: 1 });
    // Sign-in is unaffected.
    expect((await call("/signin", { body: { email: "owner@acme.co.uk", password: "a long password" } })).status).toBe(200);
  });
});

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

  it("opens a sandbox checkout with the account in metadata, and the portal after a subscription", async () => {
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
      metadata: { app: "rra", account_id: "1" },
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
    expect(await run(NOW)).toMatchObject({ accounts: 0, sent: 0 });
    expect((await call("/account", { cookie: a.cookie })).data.reminders).toBe(false);
    expect((await call("/account", as(a, { method: "PATCH", body: { reminders: "yes" } }))).status).toBe(400);
    expect((await call("/account", as(a, { method: "PATCH", body: { reminders: true } }))).data.reminders).toBe(true);
    expect(await run(NOW)).toMatchObject({ sent: 1 });
  });

  it("keeps sends back for password resets when the day's budget is nearly used", async () => {
    await setup();
    db.raw.prepare("INSERT INTO mail_daily (day, sent, capped) VALUES ('2027-02-20', 40, 0)").run();
    expect(await run(NOW)).toMatchObject({ sent: 0, capped: true });
    await call("/password/forgot", { body: { email: "owner@acme.co.uk" } });
    expect(mailer.sent.map((m) => m.kind)).toEqual(["password_reset"]);
  });
});
