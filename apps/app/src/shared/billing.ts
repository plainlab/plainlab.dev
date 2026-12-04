// Plans, the paywall rule and Polar webhooks, shared by both apps. Each app passes its own catalogue
// (BillingApp) and its own D1 database, which holds `subscriptions` and `billing_events`.
//
// The rule: every feature, with no limit, for the first 14 days from sign-up. After that a free
// allowance (RRA: 5 active properties; short-lets: 1 property) unless a Polar plan is live. Existing
// data always stays readable, editable and exportable; only adding beyond the limit needs a plan.
// CBAM Records has its own rule (45 days, then read and export only without a plan): see src/cbam/plan.ts.

import { addDays, daysBetween, formatShortDate, type ISODate } from "./dates";
import { fail, json } from "./http";
import { createCheckout, customerPortalUrl, LIVE_STATUSES, parseSubscriptionEvent, PolarError, verifySignature, type PolarEnv } from "./polar";

/** The default trial length; an app can set its own (BillingApp.trialDays). */
export const TRIAL_DAYS = 14;

export interface Plan {
  id: string;
  name: string;
  /** Properties allowed on this plan. */
  limit: number;
  /** Price in pence (GBP). */
  pricePence: number;
  interval: "month" | "year";
  /** The env var holding this plan's Polar product ID. */
  productEnv: string;
}

export interface BillingApp {
  /** Sent to Polar as checkout metadata `app`, and checked on webhooks. */
  app: "rra" | "short-lets" | "cbam";
  product: string;
  /** Days from sign-up with every feature unlocked (default TRIAL_DAYS). */
  trialDays?: number;
  plans: Plan[];
  freeLimit: number;
  /** "active properties" or "properties", for messages. */
  unit: string;
  /** The singular, for a count of 1: "active property" or "property". */
  unitOne: string;
  /** Path of the page with the plan section (checkout returns here). */
  accountPath: string;
}

export const RRA_BILLING: BillingApp = {
  app: "rra",
  product: "RRA Register Tracker",
  plans: [
    { id: "rra_150", name: "Up to 150 properties", limit: 150, pricePence: 2900, interval: "month", productEnv: "POLAR_PRODUCT_RRA_150" },
    { id: "rra_600", name: "Up to 600 properties", limit: 600, pricePence: 4900, interval: "month", productEnv: "POLAR_PRODUCT_RRA_600" },
  ],
  freeLimit: 5,
  unit: "active properties",
  unitOne: "active property",
  accountPath: "/rra/account",
};

export const SHORTLETS_BILLING: BillingApp = {
  app: "short-lets",
  product: "Short-lets Licence Tracker",
  plans: [
    { id: "sl_5_month", name: "Up to 5 properties, monthly", limit: 5, pricePence: 900, interval: "month", productEnv: "POLAR_PRODUCT_SL_5_MONTHLY" },
    { id: "sl_5_year", name: "Up to 5 properties, yearly", limit: 5, pricePence: 7900, interval: "year", productEnv: "POLAR_PRODUCT_SL_5_YEARLY" },
    { id: "sl_20_month", name: "Up to 20 properties, monthly", limit: 20, pricePence: 1900, interval: "month", productEnv: "POLAR_PRODUCT_SL_20_MONTHLY" },
  ],
  freeLimit: 1,
  unit: "properties",
  unitOne: "property",
  accountPath: "/short-lets/#/account",
};

/**
 * CBAM Records (the vault). Its one plan unlocks writing (log changes, new saved checks, reminders); a
 * plan "limit" of 1 and a free allowance of 0 express "on" and "off" for the shared code. The rule
 * itself is in src/cbam/plan.ts.
 */
export const CBAM_BILLING: BillingApp = {
  app: "cbam",
  product: "CBAM Records",
  trialDays: 45,
  plans: [{ id: "cbam_month", name: "CBAM Records, monthly", limit: 1, pricePence: 1900, interval: "month", productEnv: "POLAR_PRODUCT_CBAM_MONTHLY" }],
  freeLimit: 0,
  unit: "vaults",
  unitOne: "vault",
  accountPath: "/cbam/#/account",
};

/** Any app env: Polar settings plus the POLAR_PRODUCT_* variables, read by name. */
export type BillingEnv = PolarEnv;
const envValue = (env: BillingEnv, key: string): string => {
  const v = (env as Record<string, unknown>)[key];
  return typeof v === "string" ? v.trim() : "";
};

export interface SubscriptionRow {
  id: string;
  customer_id: string;
  product_id: string;
  status: string;
  current_period_end: string | null;
  cancel_at_period_end: number;
}

export interface Entitlement {
  phase: "trial" | "free" | "paid";
  /** Properties allowed now; null means no limit (the 14-day trial). */
  limit: number | null;
  free_limit: number;
  trial_started_on: ISODate;
  /** The first day of the free allowance. */
  trial_ends_on: ISODate;
  trial_days_left: number;
  plan: { id: string; name: string; limit: number; status: string; renews_on: string | null; cancels_at_period_end: boolean } | null;
}

/** Plans whose product ID is set in env, keyed by product ID. */
const planByProduct = (app: BillingApp, env: BillingEnv) =>
  new Map(app.plans.flatMap((p) => (envValue(env, p.productEnv) ? [[envValue(env, p.productEnv), p] as const] : [])));

export function entitlement(app: BillingApp, env: BillingEnv, trialStartedOn: ISODate, today: ISODate, subs: SubscriptionRow[]): Entitlement {
  const byProduct = planByProduct(app, env);
  let plan: Entitlement["plan"] = null;
  for (const s of subs) {
    const p = byProduct.get(s.product_id);
    if (!p || !LIVE_STATUSES.has(s.status) || (plan && plan.limit >= p.limit)) continue;
    plan = { id: p.id, name: p.name, limit: p.limit, status: s.status, renews_on: s.current_period_end?.slice(0, 10) ?? null, cancels_at_period_end: !!s.cancel_at_period_end };
  }
  const ends = addDays(trialStartedOn, app.trialDays ?? TRIAL_DAYS);
  const left = Math.max(0, daysBetween(today, ends));
  const base = { free_limit: app.freeLimit, trial_started_on: trialStartedOn, trial_ends_on: ends, trial_days_left: left, plan };
  if (plan) return { ...base, phase: "paid", limit: plan.limit };
  if (left > 0) return { ...base, phase: "trial", limit: null };
  return { ...base, phase: "free", limit: app.freeLimit };
}

export async function subscriptions(db: D1Database, accountId: number): Promise<SubscriptionRow[]> {
  const { results } = await db
    .prepare("SELECT id, customer_id, product_id, status, current_period_end, cancel_at_period_end FROM subscriptions WHERE account_id = ? ORDER BY modified_at DESC")
    .bind(accountId)
    .all<SubscriptionRow>();
  return results;
}

/** True when `adding` more properties would go over the limit. */
export const overLimit = (e: Entitlement, used: number, adding = 1) => e.limit !== null && used + adding > e.limit;

/** "1 property", "5 properties". */
const units = (app: BillingApp, n: number) => `${n} ${n === 1 ? app.unitOne : app.unit}`;

export const formatPrice = (p: Plan) => `£${(p.pricePence / 100).toFixed(p.pricePence % 100 ? 2 : 0)}/${p.interval}`;

export function planList(app: BillingApp, env: BillingEnv) {
  const configured = !!env.POLAR_ACCESS_TOKEN;
  return app.plans.map((p) => ({ id: p.id, name: p.name, limit: p.limit, price: formatPrice(p), price_pence: p.pricePence, currency: "GBP", interval: p.interval, available: configured && !!envValue(env, p.productEnv) }));
}

/** The plan summary returned by GET /billing and inside a 402. */
export function billingBody(app: BillingApp, env: BillingEnv, e: Entitlement, used: number) {
  return { entitlement: e, used, unit: app.unit, plans: planList(app, env), note: planNote(app, e, used) };
}

/** The gentle note shown before the line: null in a paid plan. */
export function planNote(app: BillingApp, e: Entitlement, used: number): string | null {
  if (e.phase === "paid") return null;
  if (e.phase === "trial")
    return `Every feature is unlocked, with no limit, until the end of ${formatShortDate(addDays(e.trial_ends_on, -1))} (${e.trial_days_left} day${e.trial_days_left === 1 ? "" : "s"} left). After that the free plan keeps ${units(app, app.freeLimit)}, and everything you've added stays readable, editable and exportable.`;
  const of = (n: number) => `${n} of ${units(app, e.free_limit)}`;
  if (used < e.free_limit) return `You're on the free plan: ${of(used)} used. To go past ${e.free_limit}, choose a plan.`;
  return `You're on the free plan: ${of(e.free_limit)} used${used > e.free_limit ? ` (${used} saved; all stay readable, editable and exportable)` : ""}. Adding more needs a plan.`;
}

/** The answer when an add needs a plan: 402 with the plans, so the UI can show checkout. */
export function planRequired(app: BillingApp, env: BillingEnv, e: Entitlement, used: number, message?: string): Response {
  const limit = e.limit ?? 0;
  return fail(402, "plan_required", {
    message: message ?? `Your ${e.phase === "paid" ? "plan" : "free plan"} covers ${units(app, limit)}. Choose a plan to add more. Everything you've added stays readable, editable and exportable.`,
    billing: billingBody(app, env, e, used),
  });
}

// ---------- checkout and portal ----------

export interface Account {
  /** The app's billing account: the agency for RRA, the PlainLab user for the other apps. */
  id: number;
  email: string;
  /** The PlainLab account (accounts DB user id) that pressed checkout. */
  userId: number;
}

/** The same words as each app's own plan card ("#plans-off"), so checkout and the screen agree. */
export function notOnSaleMessage(app: BillingApp): string {
  return app.plans.length === 1 ? "The plan isn't available to buy yet." : "Plans aren't available to buy yet.";
}

export async function startCheckout(app: BillingApp, env: BillingEnv, db: D1Database, account: Account, planId: unknown, origin: string): Promise<Response> {
  const plan = app.plans.find((p) => p.id === planId);
  if (!plan) return fail(400, "invalid", { errors: { plan: "Choose a plan." } });
  const productId = envValue(env, plan.productEnv);
  if (!env.POLAR_ACCESS_TOKEN || !productId) return fail(503, "billing_not_configured", { message: notOnSaleMessage(app) });
  const live = (await subscriptions(db, account.id)).filter((s) => LIVE_STATUSES.has(s.status));
  if (live.length) return fail(409, "already_subscribed", { message: "You already have a plan. Change or cancel it in the billing portal." });
  try {
    const url = await createCheckout(env, {
      productId,
      email: account.email,
      metadata: { app: app.app, account_id: String(account.id), plainlab_user_id: String(account.userId) },
      successUrl: `${origin}${app.accountPath}?checkout=done`,
    });
    return json(200, { ok: true, url });
  } catch (e) {
    if (e instanceof PolarError) return fail(502, "billing_unavailable", { message: "Couldn't reach the payment provider. Please try again." });
    throw e;
  }
}

export async function openPortal(env: BillingEnv, db: D1Database, accountId: number, returnUrl: string): Promise<Response> {
  const sub = await db.prepare("SELECT customer_id FROM subscriptions WHERE account_id = ? AND customer_id != '' ORDER BY modified_at DESC LIMIT 1").bind(accountId).first<{ customer_id: string }>();
  if (!sub) return fail(404, "no_subscription", { message: "There's no plan on this account yet." });
  if (!env.POLAR_ACCESS_TOKEN) return fail(503, "billing_not_configured", { message: "The billing portal isn't available yet." });
  try {
    return json(200, { ok: true, url: await customerPortalUrl(env, sub.customer_id, returnUrl) });
  } catch (e) {
    if (e instanceof PolarError) return fail(502, "billing_unavailable", { message: "Couldn't reach the payment provider. Please try again." });
    throw e;
  }
}

// ---------- webhook ----------

export const MAX_WEBHOOK_BYTES = 1_000_000;

/**
 * Polar's subscription webhooks. The signature is checked against this app's secret before anything
 * is read; a webhook ID already applied is acknowledged and skipped; an event older than the stored
 * subscription is ignored; events for another PlainLab app (same Polar organisation) are acknowledged
 * and ignored. `accountExists` checks the account in this app's database.
 */
export async function handleWebhook(
  app: BillingApp,
  db: D1Database,
  secret: string | undefined,
  request: Request,
  now: number,
  accountExists: (id: number) => Promise<boolean>,
): Promise<Response> {
  if (!secret) return fail(503, "billing_not_configured");
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_WEBHOOK_BYTES) return fail(413, "too_large");
  const body = await request.text();
  if (body.length > MAX_WEBHOOK_BYTES) return fail(413, "too_large");
  if (!(await verifySignature(secret, request.headers, body, now))) return fail(401, "bad_signature");

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return fail(400, "invalid_json");
  }
  const webhookId = request.headers.get("webhook-id")!.slice(0, 200);
  const type = String((payload as { type?: unknown })?.type ?? "").slice(0, 100);
  if (await db.prepare("SELECT 1 FROM billing_events WHERE webhook_id = ?").bind(webhookId).first()) return json(202, { ok: true, duplicate: true });
  // The event is recorded only together with its effect (one transaction below), so a delivery that
  // fails half-way leaves no trace and Polar's retry applies it. Two deliveries at once both apply the
  // same idempotent upsert.
  const record = db.prepare("INSERT OR IGNORE INTO billing_events (webhook_id, type, received_at) VALUES (?, ?, ?)").bind(webhookId, type, now);
  const ignore = async (why: string) => {
    await record.run();
    return json(202, { ok: true, ignored: why });
  };

  const ev = parseSubscriptionEvent(payload);
  if (!ev) return ignore("not a subscription event");
  // Later events can lack metadata in principle; fall back to the account already linked to this subscription.
  let accountId = ev.app === app.app ? ev.accountId : null;
  if (accountId === null && ev.app === null) {
    const known = await db.prepare("SELECT account_id FROM subscriptions WHERE id = ?").bind(ev.subscriptionId).first<{ account_id: number }>();
    accountId = known?.account_id ?? null;
  }
  if (accountId === null || !(await accountExists(accountId))) return ignore("not for this app");

  await db.batch([
    db.prepare(
      `INSERT INTO subscriptions (id, account_id, customer_id, product_id, status, current_period_end, cancel_at_period_end, modified_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET customer_id = excluded.customer_id, product_id = excluded.product_id, status = excluded.status,
         current_period_end = excluded.current_period_end, cancel_at_period_end = excluded.cancel_at_period_end,
         modified_at = excluded.modified_at, updated_at = excluded.updated_at
       WHERE excluded.modified_at >= subscriptions.modified_at`,
    ).bind(ev.subscriptionId, accountId, ev.customerId, ev.productId, ev.status, ev.currentPeriodEnd, ev.cancelAtPeriodEnd ? 1 : 0, ev.modifiedAt, now),
    record,
  ]);
  return json(200, { ok: true });
}
