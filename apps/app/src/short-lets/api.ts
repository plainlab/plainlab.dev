// JSON API for PlainLab Short-lets, mounted at /short-lets/api/* by functions/short-lets/api/[[path]].ts.
// Every query that touches host data filters on the signed-in user's id; another account's row is
// answered exactly like a missing one (404).

import {
  billingBody, entitlement, handleWebhook, openPortal, overLimit, planRequired, SHORTLETS_BILLING, startCheckout, subscriptions, type Entitlement,
} from "../shared/billing";
import { dummyHash, hashPassword, randomToken, safeEqualString, sha256Hex, verifyPassword } from "../shared/crypto";
import { londonToday, type ISODate } from "../shared/dates";
import { appOrigin, isLocal, pinnedToday } from "../shared/local";
import { RESET_EMAIL_LIMIT, RESET_EMAIL_WINDOW_MS, RESET_IP_LIMIT } from "../shared/lockout";
import { dailyLimit, mailerFromEnv, sendWithBudget, textToHtml, type MailEnv, type Mailer } from "../shared/mail";
import type { PolarEnv } from "../shared/polar";
import { consumeResetToken, createResetToken, FORGOT_MESSAGE, RESET_INVALID_MESSAGE, resetEmail, validateNewPassword } from "../shared/reset";
import { fail, HttpError, json, readJson, sameOrigin, setCookie, UNSAFE_METHODS } from "../shared/http";
import {
  attemptKey, createSession, destroySession, getSession, openSigninGate, pruneAttempts, reserveAttempt, signinSucceeded,
  SESSION_COOKIE, SESSION_TTL_MS, SIGNUP_LIMIT, type Session,
} from "./auth";
import { councilCard, type CouncilRow } from "./council";
import { buildCsv, buildIcs, exportFilename, nationName, type ExportProperty } from "./exports";
import { guidanceFor } from "./guidance";
import { coveredIds, PRODUCT, reminderLimit } from "./reminders";
import {
  CERT_KINDS, certLabel, dashboardSummary, datesFor, isCertKind, isDue, nextFor, shortDate, sortProperties, statusFor,
  type CertKind, type CertRow, type LicenceRow,
} from "./status";
import { LET_TYPES, LICENCE_STATUSES, MIN_PASSWORD, validateCertificate, validateCredentials, validateLicence, validateProperty } from "./validate";

export interface Env extends MailEnv, PolarEnv {
  SHORTLETS_DB: D1Database;
  /** Origin used in emailed links, e.g. https://app.plainlab.dev (defaults to the request's origin). */
  APP_URL?: string;
  /** Secret of the Polar webhook endpoint pointing at /short-lets/api/billing/webhook. */
  POLAR_WEBHOOK_SECRET_SHORTLETS?: string;
  POLAR_PRODUCT_SL_5_MONTHLY?: string;
  POLAR_PRODUCT_SL_5_YEARLY?: string;
  POLAR_PRODUCT_SL_20_MONTHLY?: string;
  /** Extra origins allowed to call the API (comma-separated); the request's own origin is always allowed. */
  ALLOWED_ORIGINS?: string;
  /**
   * Local testing only: pins "today" (YYYY-MM-DD) so the smoke test can show trial day 1 and day 15.
   * Ignored unless the request is to localhost, so it can't change a deployed app.
   */
  SHORTLETS_TEST_TODAY?: string;
}

export interface ApiOptions {
  /** Mail sender; defaults to Resend when RESEND_API_KEY is set (tests pass a FakeMailer). */
  mailer?: Mailer;
  /** Runs work after the response (the Pages Function passes context.waitUntil); without it the work is awaited. */
  waitUntil?: (p: Promise<unknown>) => void;
}

export const API_PREFIX = "/short-lets/api";
/** Sign-up refusal for an email that already has an account. Deliberately doesn't say so. */
export const SIGNUP_REFUSED = "We couldn't create an account with these details. If you already have an account, sign in instead.";
export const BAD_SIGNIN = "That email and password don't match. Check them and try again.";
export const RATE_LIMITED = "Too many attempts. Wait 15 minutes, then try again.";

interface Ctx {
  request: Request;
  env: Env;
  db: D1Database;
  now: number;
  today: ISODate;
  url: URL;
  ip: string;
  mailer: Mailer;
  defer: (p: Promise<unknown>) => Promise<void>;
}

const iso = (now: number) => new Date(now).toISOString();

export async function handleApi(request: Request, env: Env, now = Date.now(), opts: ApiOptions = {}): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length).replace(/\/+$/, "") || "/" : null;
  if (path === null) return fail(404, "not_found");
  const method = request.method.toUpperCase();
  const ctx: Ctx = {
    request, env, db: env.SHORTLETS_DB, now, today: pinnedToday(env.SHORTLETS_TEST_TODAY, url) ?? londonToday(now), url,
    ip: request.headers.get("cf-connecting-ip") ?? "unknown",
    mailer: opts.mailer ?? mailerFromEnv(env, isLocal(url)),
    defer: async (p) => {
      if (opts.waitUntil) opts.waitUntil(p);
      else await p;
    },
  };
  try {
    // Called by Polar and by mail clients (one-click unsubscribe), so not same-origin: the webhook
    // checks its signature, and unsubscribe needs the account's random token and can only turn emails off.
    if (path === "/billing/webhook") return method === "POST" ? await webhook(ctx) : notAllowed("POST");
    if (path === "/unsubscribe") return method === "POST" ? await unsubscribe(ctx) : notAllowed("POST");

    if (UNSAFE_METHODS.has(method) && !sameOrigin(request, env.ALLOWED_ORIGINS)) return fail(403, "origin");

    // Routes that work signed out.
    if (path === "/signup") return method === "POST" ? await signup(ctx) : notAllowed("POST");
    if (path === "/signin") return method === "POST" ? await signin(ctx) : notAllowed("POST");
    if (path === "/meta") return method === "GET" ? await meta(ctx) : notAllowed("GET");
    if (path === "/password/forgot") return method === "POST" ? await forgotPassword(ctx) : notAllowed("POST");
    if (path === "/password/reset") return method === "POST" ? await resetPassword(ctx) : notAllowed("POST");

    const session = await getSession(ctx.db, request, now);
    if (path === "/session") {
      if (method !== "GET") return notAllowed("GET");
      return json(200, session ? { ok: true, signed_in: true, csrf: session.csrf, user: { email: session.email }, today: ctx.today } : { ok: true, signed_in: false });
    }
    if (!session) return fail(401, "signed_out");
    if (UNSAFE_METHODS.has(method) && !safeEqualString(request.headers.get("x-csrf-token") ?? "", session.csrf)) return fail(403, "csrf");

    if (path === "/signout") return method === "POST" ? await signout(ctx, session) : notAllowed("POST");
    if (path === "/account") return method === "GET" ? await account(ctx, session) : method === "PATCH" ? await updateAccount(ctx, session) : notAllowed("GET, PATCH");
    if (path === "/billing") return method === "GET" ? await billing(ctx, session) : notAllowed("GET");
    if (path === "/billing/checkout") return method === "POST" ? await checkout(ctx, session) : notAllowed("POST");
    if (path === "/billing/portal")
      return method === "POST" ? await openPortal(ctx.env, ctx.db, session.userId, `${appOrigin(ctx.env.APP_URL, ctx.url)}/short-lets/#/account`) : notAllowed("POST");
    if (path === "/dashboard") return method === "GET" ? await dashboard(ctx, session) : notAllowed("GET");
    if (path === "/properties") return method === "POST" ? await createProperty(ctx, session) : notAllowed("POST");
    const m = /^\/properties\/(\d{1,12})(?:\/(licence|certificates\/([a-z]+)))?$/.exec(path);
    if (m) {
      const id = Number(m[1]);
      if (m[2] === "licence") return method === "PUT" ? await putLicence(ctx, session, id) : method === "DELETE" ? await deleteLicence(ctx, session, id) : notAllowed("PUT, DELETE");
      if (m[3] !== undefined) {
        if (!isCertKind(m[3])) return fail(404, "not_found");
        return method === "PUT" ? await putCertificate(ctx, session, id, m[3]) : method === "DELETE" ? await deleteCertificate(ctx, session, id, m[3]) : notAllowed("PUT, DELETE");
      }
      if (method === "GET") return await getProperty(ctx, session, id);
      if (method === "PUT") return await updateProperty(ctx, session, id);
      if (method === "DELETE") return await deleteProperty(ctx, session, id);
      return notAllowed("GET, PUT, DELETE");
    }
    if (path === "/register") return method === "GET" ? await register(ctx, session) : notAllowed("GET");
    if (path === "/register/alerts") return method === "PUT" ? await setAlerts(ctx, session) : notAllowed("PUT");
    if (path === "/export.ics") return method === "GET" ? await exportIcs(ctx, session) : notAllowed("GET");
    if (path === "/export.csv") return method === "GET" ? await exportCsv(ctx, session) : notAllowed("GET");
    return fail(404, "not_found");
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.details ?? {});
    console.error("short-lets api error", e);
    return fail(500, "server_error");
  }
}

const notAllowed = (allow: string) => fail(405, "method_not_allowed", {}, { allow });
const invalid = (errors: Record<string, string>) => fail(400, "invalid", { errors });
const sessionCookie = (token: string) => setCookie(SESSION_COOKIE, token, Math.floor(SESSION_TTL_MS / 1000));

// ---------- reference data ----------

async function councilRows(db: D1Database): Promise<(CouncilRow & { note: string | null })[]> {
  const { results } = await db.prepare("SELECT * FROM scot_councils ORDER BY name").all<CouncilRow & { note: string | null }>();
  return results;
}

async function meta(ctx: Ctx): Promise<Response> {
  const councils = (await councilRows(ctx.db)).map((c) => ({ name: c.name, verified: c.verified === 1 }));
  return json(200, {
    ok: true,
    councils,
    let_types: LET_TYPES,
    licence_statuses: LICENCE_STATUSES,
    certificates: CERT_KINDS,
  });
}

// ---------- accounts ----------

async function signup(ctx: Ctx): Promise<Response> {
  const { email, password, errors } = validateCredentials(await readJson(ctx.request), "signup");
  if (Object.keys(errors).length) return invalid(errors);

  // The count and the insert are one statement (reserveAttempt), so a burst of concurrent sign-ups
  // from one IP can't all pass the check before any of them is recorded.
  await pruneAttempts(ctx.db, ctx.now);
  if ((await reserveAttempt(ctx.db, await attemptKey("signup", ctx.ip), SIGNUP_LIMIT, ctx.now)) === null)
    return fail(429, "rate_limited", { message: RATE_LIMITED }, { "retry-after": "900" });

  const refused = () => fail(409, "signup_refused", { errors: { email: SIGNUP_REFUSED } });
  if (await ctx.db.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first()) {
    await dummyHash(); // spend the same PBKDF2 time as a real sign-up
    return refused();
  }
  const hash = await hashPassword(password);
  let userId: number;
  try {
    const r = await ctx.db
      .prepare("INSERT INTO users (email, password_hash, created_at, trial_started_on, unsubscribe_token) VALUES (?, ?, ?, ?, ?)")
      .bind(email, hash, iso(ctx.now), ctx.today, (await sha256Hex(randomToken())).slice(0, 32))
      .run();
    userId = Number(r.meta.last_row_id);
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) return refused(); // lost a race with another sign-up for the same email
    throw e;
  }
  const { token, csrf } = await createSession(ctx.db, userId, ctx.now);
  return json(201, { ok: true, csrf, user: { email } }, { "set-cookie": sessionCookie(token) });
}

async function signin(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const { email, password, errors } = validateCredentials(body, "signin");
  if (errors.email === "Enter your email address." || errors.password === "Enter your password.") return invalid(errors);
  // Same gate as RRA (shared/lockout): failures count per (email, network address) pair, with a cap
  // per address, and the slots are taken before the password is checked. There is no email-only lock,
  // so someone guessing from one address can't lock the owner out everywhere.
  const gate = await openSigninGate(ctx.db, email, ctx.ip, ctx.now);
  if (!gate.ok) return fail(429, "rate_limited", { message: RATE_LIMITED }, { "retry-after": "900" });

  const user = Object.keys(errors).length ? null : await ctx.db.prepare("SELECT id, password_hash FROM users WHERE email = ?").bind(email).first<{ id: number; password_hash: string }>();
  // Unknown emails still pay for one PBKDF2 run so response times don't reveal which emails exist.
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));
  if (!user || !ok) return fail(401, "invalid_credentials", { message: BAD_SIGNIN });
  await signinSucceeded(ctx.db, gate);
  const { token, csrf } = await createSession(ctx.db, user.id, ctx.now);
  return json(200, { ok: true, csrf, user: { email } }, { "set-cookie": sessionCookie(token) });
}

async function signout(ctx: Ctx, s: Session): Promise<Response> {
  await destroySession(ctx.db, s.tokenHash);
  return json(200, { ok: true }, { "set-cookie": setCookie(SESSION_COOKIE, "", 0) });
}

async function account(ctx: Ctx, s: Session): Promise<Response> {
  const row = await ctx.db.prepare("SELECT reminders FROM users WHERE id = ?").bind(s.userId).first<{ reminders: number }>();
  return json(200, { ok: true, user: { email: s.email }, reminders: row?.reminders === 1 });
}

/** `reminders` (true/false): the off switch for licence and certificate reminder emails. */
async function updateAccount(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  if (typeof body.reminders !== "boolean") return invalid({ reminders: "Choose on or off." });
  await ctx.db.prepare("UPDATE users SET reminders = ? WHERE id = ?").bind(body.reminders ? 1 : 0, s.userId).run();
  return account(ctx, s);
}

// ---------- password reset ----------

/**
 * Always the same 200 (for well-formed emails), whether or not an account uses the address; the
 * lookup and the email happen after the response, so timing doesn't tell either.
 */
async function forgotPassword(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const { email, errors } = validateCredentials({ email: body.email, password: "-" }, "signin");
  if (errors.email) return invalid({ email: errors.email });
  await pruneAttempts(ctx.db, ctx.now);
  if ((await reserveAttempt(ctx.db, await attemptKey("reset-ip", ctx.ip), RESET_IP_LIMIT, ctx.now)) === null)
    return fail(429, "rate_limited", { message: RATE_LIMITED }, { "retry-after": "900" });
  await ctx.defer(sendResetEmail(ctx, email));
  return json(200, { ok: true, message: FORGOT_MESSAGE });
}

async function sendResetEmail(ctx: Ctx, email: string): Promise<void> {
  try {
    const user = await ctx.db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: number }>();
    if (!user) return;
    if ((await reserveAttempt(ctx.db, await attemptKey("reset-email", email), RESET_EMAIL_LIMIT, ctx.now, RESET_EMAIL_WINDOW_MS)) === null) return;
    const token = await createResetToken(ctx.db, user.id, ctx.now);
    const { subject, text } = resetEmail(PRODUCT, `${appOrigin(ctx.env.APP_URL, ctx.url)}/short-lets/#/reset/${token}`);
    await sendWithBudget(ctx.db, ctx.mailer, { to: email, subject, text, html: textToHtml(text), kind: "password_reset" }, { now: ctx.now, limit: dailyLimit(ctx.env), priority: "reset" });
  } catch (e) {
    console.error("password reset email failed", String(e).slice(0, 200));
  }
}

/** Sets a new password with a reset token, signs out every other session and signs this browser in. */
async function resetPassword(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const problem = validateNewPassword(body.password, MIN_PASSWORD);
  if (problem) return invalid({ password: problem });
  const userId = await consumeResetToken(ctx.db, typeof body.token === "string" ? body.token : "", ctx.now);
  if (userId === null) return fail(400, "invalid_token", { message: RESET_INVALID_MESSAGE });
  const user = await ctx.db.prepare("SELECT id, email FROM users WHERE id = ?").bind(userId).first<{ id: number; email: string }>();
  if (!user) return fail(400, "invalid_token", { message: RESET_INVALID_MESSAGE });
  await ctx.db.batch([
    ctx.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(body.password as string), user.id),
    ctx.db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    ctx.db.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(user.id),
  ]);
  const { token, csrf } = await createSession(ctx.db, user.id, ctx.now);
  return json(200, { ok: true, csrf, user: { email: user.email } }, { "set-cookie": sessionCookie(token) });
}

// ---------- plans, billing and reminder emails ----------

/** No limit (the trial) as a number SQL can compare with. */
const sqlLimit = (e: Entitlement) => e.limit ?? 1_000_000_000;
const PROPERTY_COUNT = "(SELECT COUNT(*) FROM properties WHERE user_id = ?)";

async function plan_(ctx: Ctx, s: Session): Promise<{ entitlement: Entitlement; used: number; started: ISODate }> {
  const u = await ctx.db
    .prepare(`SELECT trial_started_on, created_at, ${PROPERTY_COUNT} AS used FROM users WHERE id = ?`)
    .bind(s.userId, s.userId)
    .first<{ trial_started_on: string | null; created_at: string; used: number }>();
  const started = u?.trial_started_on ?? u?.created_at.slice(0, 10) ?? ctx.today;
  return { entitlement: entitlement(SHORTLETS_BILLING, ctx.env, started, ctx.today, await subscriptions(ctx.db, s.userId)), used: Number(u?.used ?? 0), started };
}

async function billing(ctx: Ctx, s: Session): Promise<Response> {
  const { entitlement: e, used } = await plan_(ctx, s);
  const hasCustomer = !!(await ctx.db.prepare("SELECT 1 FROM subscriptions WHERE account_id = ? AND customer_id != '' LIMIT 1").bind(s.userId).first());
  return json(200, { ok: true, ...billingBody(SHORTLETS_BILLING, ctx.env, e, used), portal: hasCustomer });
}

async function checkout(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  return startCheckout(SHORTLETS_BILLING, ctx.env, ctx.db, { id: s.userId, email: s.email }, body.plan, appOrigin(ctx.env.APP_URL, ctx.url));
}

async function webhook(ctx: Ctx): Promise<Response> {
  return handleWebhook(SHORTLETS_BILLING, ctx.db, ctx.env.POLAR_WEBHOOK_SECRET_SHORTLETS, ctx.request, ctx.now, async (id) =>
    !!(await ctx.db.prepare("SELECT 1 FROM users WHERE id = ?").bind(id).first()),
  );
}

/** One-click unsubscribe (RFC 8058) from a reminder email: `?t=<token>`. Same answer for any token. */
async function unsubscribe(ctx: Ctx): Promise<Response> {
  const t = ctx.url.searchParams.get("t") ?? "";
  if (/^[0-9a-f]{32}$/.test(t)) await ctx.db.prepare("UPDATE users SET reminders = 0 WHERE unsubscribe_token = ?").bind(t).run();
  return json(200, { ok: true, message: "Reminder emails are off. You can turn them back on from Account." });
}

// ---------- properties ----------

interface PropertyRow {
  id: number; name: string; address1: string; town: string | null; postcode: string; nation: "england" | "scotland";
  council: string | null; max_guests: number; let_type: keyof typeof LET_TYPES | null; created_at: string; updated_at: string;
}
const PROPERTY_COLS = "id, name, address1, town, postcode, nation, council, max_guests, let_type, created_at, updated_at";
type Loaded = PropertyRow & { licence: LicenceRow | null; certificates: CertRow[] };

async function findProperty(ctx: Ctx, s: Session, id: number): Promise<PropertyRow> {
  const row = await ctx.db.prepare(`SELECT ${PROPERTY_COLS} FROM properties WHERE id = ? AND user_id = ?`).bind(id, s.userId).first<PropertyRow>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

/** All of the user's properties with their licence and certificates (three queries, all scoped to the user). */
async function loadAll(ctx: Ctx, s: Session): Promise<Loaded[]> {
  const [props, lics, certs] = await ctx.db.batch([
    ctx.db.prepare(`SELECT ${PROPERTY_COLS} FROM properties WHERE user_id = ?`).bind(s.userId),
    ctx.db.prepare("SELECT property_id, status, licence_number, issue_date, expiry_date, renewal_submitted_on FROM licences WHERE user_id = ?").bind(s.userId),
    ctx.db.prepare("SELECT property_id, kind, due_date, note FROM certificates WHERE user_id = ?").bind(s.userId),
  ]);
  const licences = lics.results as (LicenceRow & { property_id: number })[];
  const certificates = certs.results as (CertRow & { property_id: number })[];
  return (props.results as PropertyRow[]).map((p) => ({
    ...p,
    licence: licences.find((l) => l.property_id === p.id) ?? null,
    certificates: certificates.filter((c) => c.property_id === p.id),
  }));
}

async function loadOne(ctx: Ctx, s: Session, id: number): Promise<Loaded> {
  const p = await findProperty(ctx, s, id);
  const licence = await ctx.db.prepare("SELECT status, licence_number, issue_date, expiry_date, renewal_submitted_on FROM licences WHERE property_id = ? AND user_id = ?").bind(id, s.userId).first<LicenceRow>();
  const { results } = await ctx.db.prepare("SELECT kind, due_date, note FROM certificates WHERE property_id = ? AND user_id = ?").bind(id, s.userId).all<CertRow>();
  return { ...p, licence: licence ?? null, certificates: results };
}

const where = (p: PropertyRow) => nationName(p.nation) + (p.council ? ` · ${p.council}` : "");

function nextView(p: Loaded, today: ISODate) {
  const n = nextFor(p);
  if (!n) return null;
  return { what: n.what, date: n.date, date_label: shortDate(n.date), extra: n.extra, status: statusFor(n.date, today) };
}

async function dashboard(ctx: Ctx, s: Session): Promise<Response> {
  const all = sortProperties(await loadAll(ctx, s));
  const due = all.filter((p) => isDue(p, ctx.today)).length;
  const dates = all.reduce((n, p) => n + datesFor(p).length, 0);
  const latest = await ctx.db.prepare("SELECT noted_on, url, checked_on FROM register_updates ORDER BY noted_on DESC, id DESC LIMIT 1").first<{ noted_on: string; url: string; checked_on: string }>();
  const plan = await plan_(ctx, s);
  const subs = await subscriptions(ctx.db, s.userId);
  // Which properties reminder emails cover now (all of them unless over the plan's allowance).
  const covered = coveredIds(all.map((p) => p.id), reminderLimit(ctx.env, plan.started, ctx.today, subs));
  return json(200, {
    ok: true,
    today: ctx.today,
    counts: { total: all.length, due, dates },
    summary: dashboardSummary(all.length, due),
    properties: all.map((p) => ({ id: p.id, name: p.name, nation: p.nation, where: where(p), due: isDue(p, ctx.today), next: nextView(p, ctx.today), reminders_covered: covered.has(p.id) })),
    billing: billingBody(SHORTLETS_BILLING, ctx.env, plan.entitlement, plan.used),
    register: latest ? { url: latest.url, checked: shortDate(latest.checked_on) } : null,
    export_names: { ics: exportFilename(ctx.today, "ics"), csv: exportFilename(ctx.today, "csv") },
  });
}

async function isScotCouncilFn(ctx: Ctx): Promise<(name: string) => boolean> {
  const names = new Set((await councilRows(ctx.db)).map((c) => c.name));
  return (n) => names.has(n);
}

async function createProperty(ctx: Ctx, s: Session): Promise<Response> {
  const { value, errors } = validateProperty(await readJson(ctx.request), await isScotCouncilFn(ctx));
  if (!value) return invalid(errors);
  const { entitlement: plan, used } = await plan_(ctx, s);
  if (overLimit(plan, used)) return planRequired(SHORTLETS_BILLING, ctx.env, plan, used);
  const at = iso(ctx.now);
  // The limit is checked again inside the INSERT, so concurrent adds can't pass it together.
  const r = await ctx.db
    .prepare(
      `INSERT INTO properties (user_id, name, address1, town, postcode, nation, council, max_guests, let_type, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${PROPERTY_COUNT} < ?`,
    )
    .bind(s.userId, value.name, value.address1, value.town, value.postcode, value.nation, value.council, value.max_guests, value.let_type, at, at, s.userId, sqlLimit(plan))
    .run();
  if (!r.meta.changes) return planRequired(SHORTLETS_BILLING, ctx.env, plan, used);
  return json(201, await propertyBody(ctx, s, Number(r.meta.last_row_id)));
}

async function updateProperty(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const before = await findProperty(ctx, s, id);
  const { value, errors } = validateProperty(await readJson(ctx.request), await isScotCouncilFn(ctx));
  if (!value) return invalid(errors);
  const stmts = [
    ctx.db
      .prepare("UPDATE properties SET name = ?, address1 = ?, town = ?, postcode = ?, nation = ?, council = ?, max_guests = ?, let_type = ?, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(value.name, value.address1, value.town, value.postcode, value.nation, value.council, value.max_guests, value.let_type, iso(ctx.now), id, s.userId),
  ];
  // England has no licence yet: moving a property to England drops its Scottish licence details.
  if (before.nation === "scotland" && value.nation === "england") stmts.push(ctx.db.prepare("DELETE FROM licences WHERE property_id = ? AND user_id = ?").bind(id, s.userId));
  await ctx.db.batch(stmts);
  return json(200, await propertyBody(ctx, s, id));
}

async function deleteProperty(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const p = await findProperty(ctx, s, id);
  await ctx.db.batch([
    ctx.db.prepare("DELETE FROM certificates WHERE property_id = ? AND user_id = ?").bind(id, s.userId),
    ctx.db.prepare("DELETE FROM licences WHERE property_id = ? AND user_id = ?").bind(id, s.userId),
    ctx.db.prepare("DELETE FROM properties WHERE id = ? AND user_id = ?").bind(id, s.userId),
  ]);
  return json(200, { ok: true, deleted: { id, name: p.name } });
}

async function getProperty(ctx: Ctx, s: Session, id: number): Promise<Response> {
  return json(200, await propertyBody(ctx, s, id));
}

async function propertyBody(ctx: Ctx, s: Session, id: number) {
  const p = await loadOne(ctx, s, id);
  const today = ctx.today;
  let card = null;
  if (p.nation === "scotland") {
    const row = p.council ? await ctx.db.prepare("SELECT * FROM scot_councils WHERE name = ?").bind(p.council).first<CouncilRow>() : null;
    card = councilCard(p.council, row ?? null);
  }
  const L = p.licence;
  return {
    ok: true,
    today,
    property: {
      id: p.id, name: p.name, address1: p.address1, town: p.town, postcode: p.postcode, nation: p.nation, nation_label: nationName(p.nation),
      council: p.council, max_guests: p.max_guests, let_type: p.let_type, let_type_label: p.let_type ? LET_TYPES[p.let_type] : null,
      where: where(p), created_at: p.created_at, updated_at: p.updated_at,
    },
    licence: L
      ? {
          ...L,
          status_label: LICENCE_STATUSES[L.status],
          issue_label: L.issue_date ? shortDate(L.issue_date) : null,
          expiry_label: L.expiry_date ? shortDate(L.expiry_date) : null,
          submitted_label: L.renewal_submitted_on ? shortDate(L.renewal_submitted_on) : null,
          expiry_status: statusFor(L.expiry_date, today),
        }
      : null,
    council_card: card,
    certificates: CERT_KINDS.map(({ kind, label }) => {
      const c = p.certificates.find((x) => x.kind === kind);
      return {
        kind, label,
        date: c?.due_date ?? null,
        date_label: c?.due_date ? shortDate(c.due_date) : null,
        note: c?.note ?? null,
        status: statusFor(c?.due_date, today),
        guidance: guidanceFor(kind, p.nation),
      };
    }),
    next: nextView(p, today),
  };
}

// ---------- licence and certificates ----------

async function putLicence(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const p = await findProperty(ctx, s, id);
  if (p.nation !== "scotland") return fail(409, "no_licence_in_england");
  const { value, errors } = validateLicence(await readJson(ctx.request));
  if (!value) return invalid(errors);
  await ctx.db
    .prepare(
      `INSERT INTO licences (property_id, user_id, status, licence_number, issue_date, expiry_date, renewal_submitted_on, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (property_id) DO UPDATE SET status = excluded.status, licence_number = excluded.licence_number, issue_date = excluded.issue_date,
         expiry_date = excluded.expiry_date, renewal_submitted_on = excluded.renewal_submitted_on, updated_at = excluded.updated_at
       WHERE licences.user_id = excluded.user_id`,
    )
    .bind(id, s.userId, value.status, value.licence_number, value.issue_date, value.expiry_date, value.renewal_submitted_on, iso(ctx.now))
    .run();
  return json(200, await propertyBody(ctx, s, id));
}

async function deleteLicence(ctx: Ctx, s: Session, id: number): Promise<Response> {
  await findProperty(ctx, s, id);
  await ctx.db.prepare("DELETE FROM licences WHERE property_id = ? AND user_id = ?").bind(id, s.userId).run();
  return json(200, await propertyBody(ctx, s, id));
}

async function putCertificate(ctx: Ctx, s: Session, id: number, kind: CertKind): Promise<Response> {
  await findProperty(ctx, s, id);
  const { value, errors } = validateCertificate(await readJson(ctx.request));
  if (!value) return invalid(errors);
  if (!value.due_date) return deleteCertificate(ctx, s, id, kind); // saving an empty date clears it
  await ctx.db
    .prepare(
      `INSERT INTO certificates (property_id, user_id, kind, due_date, note, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (property_id, kind) DO UPDATE SET due_date = excluded.due_date, note = excluded.note, updated_at = excluded.updated_at
       WHERE certificates.user_id = excluded.user_id`,
    )
    .bind(id, s.userId, kind, value.due_date, value.note, iso(ctx.now))
    .run();
  return json(200, { ...(await propertyBody(ctx, s, id)), message: `${certLabel(kind)} date saved.` });
}

async function deleteCertificate(ctx: Ctx, s: Session, id: number, kind: CertKind): Promise<Response> {
  await findProperty(ctx, s, id);
  await ctx.db.prepare("DELETE FROM certificates WHERE property_id = ? AND user_id = ? AND kind = ?").bind(id, s.userId, kind).run();
  return json(200, { ...(await propertyBody(ctx, s, id)), message: `${certLabel(kind)} date cleared.` });
}

// ---------- England register ----------

async function register(ctx: Ctx, s: Session): Promise<Response> {
  const { results } = await ctx.db.prepare("SELECT * FROM register_updates ORDER BY noted_on DESC, id DESC").all<Record<string, string>>();
  return json(200, {
    ok: true,
    alerts: s.registerAlerts,
    updates: results.map((u) => ({
      noted_on: u.noted_on, noted_label: shortDate(u.noted_on), said: u.said, quote: u.quote, url: u.url, page_title: u.page_title,
      page_updated: u.page_updated, page_updated_label: u.page_updated ? shortDate(u.page_updated) : null, checked_label: shortDate(u.checked_on),
    })),
  });
}

async function setAlerts(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  if (typeof body.on !== "boolean") return invalid({ on: "Send on as true or false." });
  await ctx.db.prepare("UPDATE users SET register_alerts = ?, register_alerts_at = ? WHERE id = ?").bind(body.on ? 1 : 0, iso(ctx.now), s.userId).run();
  return json(200, { ok: true, alerts: body.on });
}

// ---------- exports ----------

const exportProps = async (ctx: Ctx, s: Session): Promise<ExportProperty[]> => loadAll(ctx, s);

function download(body: string, type: string, filename: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": type,
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

async function exportIcs(ctx: Ctx, s: Session): Promise<Response> {
  return download(buildIcs(await exportProps(ctx, s), ctx.now), "text/calendar; charset=utf-8", exportFilename(ctx.today, "ics"));
}

async function exportCsv(ctx: Ctx, s: Session): Promise<Response> {
  return download(buildCsv(await exportProps(ctx, s), ctx.today), "text/csv; charset=utf-8", exportFilename(ctx.today, "csv"));
}
