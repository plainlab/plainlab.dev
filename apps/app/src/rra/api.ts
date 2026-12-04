// JSON API for the RRA Register Tracker, mounted at /rra/api/* by functions/rra/api/[[path]].ts.
// Every query that touches agency data filters on the signed-in session's agency_id; a row from
// another agency is answered exactly like a missing row (404).

import { EMAIL_RE } from "../../../../server/waitlist";
import { createSession, destroySession, getSession, SESSION_COOKIE, SESSION_TTL_MS, type Session } from "./auth";
import {
  attemptKey, openSigninGate, pruneAttempts, reserveAttempt, signinSucceeded, RESET_EMAIL_LIMIT, RESET_EMAIL_WINDOW_MS, RESET_IP_LIMIT, SIGNUP_LIMIT,
} from "../shared/lockout";
import {
  billingBody, entitlement, handleWebhook, openPortal, overLimit, planRequired, RRA_BILLING, startCheckout, subscriptions, type Entitlement,
} from "../shared/billing";
import { appOrigin, isLocal, pinnedToday } from "../shared/local";
import { dailyLimit, mailerFromEnv, sendWithBudget, textToHtml, type MailEnv, type Mailer } from "../shared/mail";
import type { PolarEnv } from "../shared/polar";
import { consumeResetToken, createResetToken, FORGOT_MESSAGE, RESET_INVALID_MESSAGE, resetEmail, validateNewPassword } from "../shared/reset";
import { chaseList, computeBoard, filterBoard, firstRegistrations, isSortKey, sortBoard, totalFeePence, type BoardRow, type PropertyRow } from "./board";
import { dummyHash, hashPassword, randomToken, safeEqualString, sha256Hex, verifyPassword } from "../shared/crypto";
import { addYears, isISODate, londonToday, parseUserDate, type ISODate } from "../shared/dates";
import { FEE_SOURCE_URL, formatPounds, proRatedFee } from "./fee";
import { boardCsv, importTemplate, landlordDifferences, MAX_IMPORT_BYTES, parseImport, propertyKey, skippedRows } from "./importer";
import { COUNCIL_SOURCE, COUNCILS, REGION_SOURCE, REGIONS } from "./regions";
import { csvResponse, fail, HttpError, json, readCsv, readJson, sameOrigin, setCookie, UNSAFE_METHODS } from "../shared/http";
import { GOVUK_LINK_RE, isStatus, MSG, REGISTER_OPENS, validateLandlord, validateNote, validateProperty, validateStatusFields, type Input, type Landlord } from "./validate";

export interface Env extends MailEnv, PolarEnv {
  RRA_DB: D1Database;
  /** Origin used in emailed links, e.g. https://app.plainlab.dev (defaults to the request's origin). */
  APP_URL?: string;
  /** Secret of the Polar webhook endpoint pointing at /rra/api/billing/webhook. */
  POLAR_WEBHOOK_SECRET_RRA?: string;
  POLAR_PRODUCT_RRA_150?: string;
  POLAR_PRODUCT_RRA_600?: string;
  /** Extra origins allowed to call the API (comma-separated); the request's own origin is always allowed. */
  ALLOWED_ORIGINS?: string;
  /**
   * Local testing only: pins "today" (YYYY-MM-DD) so the smoke test can run dates after GOV.UK's
   * register opens. Ignored unless the request is to localhost, so it can't change a deployed app.
   */
  RRA_TEST_TODAY?: string;
}

/** The pinned test date, when set and the request is local; otherwise null. */
export const testToday = (env: Env, url: URL): ISODate | null => pinnedToday(env.RRA_TEST_TODAY, url);

export interface ApiOptions {
  /** Mail sender; defaults to Resend when RESEND_API_KEY is set (tests pass a FakeMailer). */
  mailer?: Mailer;
  /** Runs work after the response (the Pages Function passes context.waitUntil); without it the work is awaited. */
  waitUntil?: (p: Promise<unknown>) => void;
}

export const API_PREFIX = "/rra/api";
export const PRIVACY_NOTE = "PlainLab never stores your GOV.UK password or the links GOV.UK sends you. Keep those in your own password manager. Only record the status and dates here.";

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
    request, env, db: env.RRA_DB, now, today: testToday(env, url) ?? londonToday(now), url, ip: request.headers.get("cf-connecting-ip") ?? "unknown",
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
    if (path === "/meta") return method === "GET" ? meta() : notAllowed("GET");
    if (path === "/password/forgot") return method === "POST" ? await forgotPassword(ctx) : notAllowed("POST");
    if (path === "/password/reset") return method === "POST" ? await resetPassword(ctx) : notAllowed("POST");

    const session = await getSession(ctx.db, request, now);
    if (path === "/session") {
      if (method !== "GET") return notAllowed("GET");
      if (!session) return json(200, { ok: true, signed_in: false });
      const active = await activeBoard(ctx, session, ctx.today);
      const chase_count = active.filter((r) => r.chase.length).length;
      const plan = await plan_(ctx, session);
      return json(200, { ok: true, signed_in: true, ...sessionBody(session), chase_count, billing: billingBody(RRA_BILLING, ctx.env, plan.entitlement, plan.used) });
    }
    if (!session) return fail(401, "signed_out");
    if (UNSAFE_METHODS.has(method) && !safeEqualString(request.headers.get("x-csrf-token") ?? "", session.csrf)) return fail(403, "csrf");

    if (path === "/signout") return method === "POST" ? await signout(ctx, session) : notAllowed("POST");
    if (path === "/account") return method === "GET" ? await account(ctx, session) : method === "PATCH" ? await updateAccount(ctx, session) : notAllowed("GET, PATCH");
    if (path === "/billing") return method === "GET" ? await billing(ctx, session) : notAllowed("GET");
    if (path === "/billing/checkout") return method === "POST" ? await checkout(ctx, session) : notAllowed("POST");
    if (path === "/billing/portal") return method === "POST" ? await openPortal(ctx.env, ctx.db, session.agencyId, `${appOrigin(ctx.env.APP_URL, ctx.url)}/rra/account`) : notAllowed("POST");
    if (path === "/fee") return method === "GET" ? await feeEstimate(ctx, session) : notAllowed("GET");
    if (path === "/landlords") return method === "GET" ? await listLandlords(ctx, session) : method === "POST" ? await createLandlord(ctx, session) : notAllowed("GET, POST");
    let m = /^\/landlords\/(\d{1,12})$/.exec(path);
    if (m) {
      const id = Number(m[1]);
      if (method === "GET") return await getLandlord(ctx, session, id);
      if (method === "PATCH") return await updateLandlord(ctx, session, id);
      if (method === "DELETE") return await deleteLandlord(ctx, session, id);
      return notAllowed("GET, PATCH, DELETE");
    }
    if (path === "/properties") return method === "GET" ? await listProperties(ctx, session) : method === "POST" ? await createProperty(ctx, session) : notAllowed("GET, POST");
    m = /^\/properties\/(\d{1,12})(\/status|\/history|\/archive|\/restore)?$/.exec(path);
    if (m) {
      const id = Number(m[1]);
      if (m[2] === "/archive" || m[2] === "/restore") return method === "POST" ? await setArchived(ctx, session, id, m[2] === "/archive") : notAllowed("POST");
      if (m[2] === "/status") return method === "POST" ? await changeStatus(ctx, session, id) : notAllowed("POST");
      if (m[2] === "/history") return method === "GET" ? await history(ctx, session, id) : notAllowed("GET");
      if (method === "GET") return await getProperty(ctx, session, id);
      if (method === "PATCH") return await updateProperty(ctx, session, id);
      if (method === "DELETE") return await deleteProperty(ctx, session, id);
      return notAllowed("GET, PATCH, DELETE");
    }
    if (path === "/board") return method === "GET" ? await board(ctx, session) : notAllowed("GET");
    if (path === "/chase") return method === "GET" ? await chase(ctx, session) : notAllowed("GET");
    if (path === "/export.csv") return method === "GET" ? await exportCsv(ctx, session) : notAllowed("GET");
    if (path === "/import/template.csv") return method === "GET" ? csvResponse(importTemplate(), "rra-import-template.csv") : notAllowed("GET");
    if (path === "/import") return method === "POST" ? await importCsv(ctx, session) : notAllowed("POST");
    return fail(404, "not_found");
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.details ?? {});
    console.error("rra api error", e);
    return fail(500, "server_error");
  }
}

const notAllowed = (allow: string) => fail(405, "method_not_allowed", {}, { allow });
const invalid = (errors: Record<string, string>) => fail(400, "invalid", { errors });
const sessionBody = (s: Session) => ({ csrf: s.csrf, user: { email: s.email }, agency: { name: s.agencyName, chaser_email: s.chaserEmail }, note: PRIVACY_NOTE });
const sessionCookie = (token: string) => setCookie(SESSION_COOKIE, token, Math.floor(SESSION_TTL_MS / 1000));

function meta(): Response {
  return json(200, {
    ok: true,
    regions: REGIONS,
    councils: COUNCILS,
    sources: { regions: REGION_SOURCE, councils: COUNCIL_SOURCE, fee: FEE_SOURCE_URL },
    note: PRIVACY_NOTE,
  });
}

// ---------- accounts ----------

function credentials(body: Record<string, unknown>): { email: string; password: string } {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  return { email, password };
}

async function signup(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const { email, password } = credentials(body);
  const agencyName = typeof body.agency_name === "string" ? body.agency_name.replace(/\s+/g, " ").trim() : "";
  const errors: Record<string, string> = {};
  if (!agencyName) errors.agency_name = "Enter your agency name.";
  else if (agencyName.length > 150) errors.agency_name = "Use 150 characters or fewer.";
  else if (GOVUK_LINK_RE.test(agencyName)) errors.agency_name = MSG.govukLink;
  if (!email) errors.email = "Enter an email address.";
  else if (email.length > 254 || !EMAIL_RE.test(email)) errors.email = MSG.email;
  if (password.length < 10) errors.password = "Password must be at least 10 characters.";
  else if (password.length > 256) errors.password = "Use 256 characters or fewer.";
  if (body.terms !== true) errors.terms = "Tick the box to agree to the terms and privacy notice.";
  if (Object.keys(errors).length) return invalid(errors);

  await pruneAttempts(ctx.db, ctx.now);
  if ((await reserveAttempt(ctx.db, await attemptKey("signup", ctx.ip), SIGNUP_LIMIT, ctx.now)) === null) return fail(429, "rate_limited", {}, { "retry-after": "900" });

  // The same answer whether or not the email has an account, so sign-up can't be used to find out.
  const refused = () => fail(409, "signup_refused", { errors: { email: SIGNUP_REFUSED } });
  if (await ctx.db.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first()) {
    await dummyHash(); // spend the same PBKDF2 time as a real sign-up
    return refused();
  }
  const hash = await hashPassword(password);
  const agency = await ctx.db
    .prepare("INSERT INTO agencies (name, created_at, trial_started_on, unsubscribe_token) VALUES (?, ?, ?, ?)")
    .bind(agencyName, iso(ctx.now), ctx.today, (await sha256Hex(randomToken())).slice(0, 32))
    .run();
  const agencyId = Number(agency.meta.last_row_id);
  let userId: number;
  try {
    const user = await ctx.db.prepare("INSERT INTO users (agency_id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").bind(agencyId, email, hash, iso(ctx.now)).run();
    userId = Number(user.meta.last_row_id);
  } catch (e) {
    // Lost a race with another sign-up for the same email.
    await ctx.db.prepare("DELETE FROM agencies WHERE id = ?").bind(agencyId).run();
    if (String(e).includes("UNIQUE")) return refused();
    throw e;
  }
  const { token, csrf } = await createSession(ctx.db, userId, agencyId, ctx.now);
  return json(201, { ok: true, csrf, user: { email }, agency: { name: agencyName, chaser_email: null }, note: PRIVACY_NOTE }, { "set-cookie": sessionCookie(token) });
}

export const SIGNUP_REFUSED = "We couldn't create an account with these details. If you already have an account, sign in instead.";

async function signin(ctx: Ctx): Promise<Response> {
  const { email, password } = credentials(await readJson(ctx.request));
  if (!email || !password || password.length > 256) return fail(401, "invalid_credentials");
  // Failures count per (email, network address) pair, with a cap per address; see shared/lockout.
  const gate = await openSigninGate(ctx.db, email, ctx.ip, ctx.now);
  if (!gate.ok) return fail(429, "rate_limited", {}, { "retry-after": "900" });

  const user = await ctx.db
    .prepare("SELECT u.id, u.agency_id, u.password_hash, a.name AS agency_name, a.chaser_email FROM users u JOIN agencies a ON a.id = u.agency_id WHERE u.email = ?")
    .bind(email)
    .first<{ id: number; agency_id: number; password_hash: string; agency_name: string; chaser_email: string | null }>();
  // Unknown emails still pay for one PBKDF2 run so response times don't reveal which emails exist.
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));
  if (!user || !ok) return fail(401, "invalid_credentials");
  await signinSucceeded(ctx.db, gate);
  const { token, csrf } = await createSession(ctx.db, user.id, user.agency_id, ctx.now);
  return json(200, { ok: true, csrf, user: { email }, agency: { name: user.agency_name, chaser_email: user.chaser_email }, note: PRIVACY_NOTE }, { "set-cookie": sessionCookie(token) });
}

async function reminderSetting(ctx: Ctx, s: Session): Promise<boolean> {
  const row = await ctx.db.prepare("SELECT reminders FROM agencies WHERE id = ?").bind(s.agencyId).first<{ reminders: number }>();
  return row?.reminders === 1;
}

async function account(ctx: Ctx, s: Session): Promise<Response> {
  return json(200, { ok: true, user: { email: s.email }, agency: { name: s.agencyName, chaser_email: s.chaserEmail }, reminders: await reminderSetting(ctx, s) });
}

/**
 * Agency name and the email quoted in chaser messages, and/or `reminders` (true/false: the reminder
 * emails' off switch). The sign-in email is not editable here.
 */
async function updateAccount(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  if (body.reminders !== undefined) {
    if (typeof body.reminders !== "boolean") return invalid({ reminders: "Choose on or off." });
    await ctx.db.prepare("UPDATE agencies SET reminders = ? WHERE id = ?").bind(body.reminders ? 1 : 0, s.agencyId).run();
    if (body.agency_name === undefined && body.chaser_email === undefined) return account(ctx, s);
  }
  const name = typeof body.agency_name === "string" ? body.agency_name.replace(/\s+/g, " ").trim() : s.agencyName;
  const chaser = typeof body.chaser_email === "string" ? body.chaser_email.trim().toLowerCase() : s.chaserEmail ?? "";
  const errors: Record<string, string> = {};
  if (!name) errors.agency_name = "Enter your agency name.";
  else if (name.length > 150) errors.agency_name = "Use 150 characters or fewer.";
  else if (GOVUK_LINK_RE.test(name)) errors.agency_name = MSG.govukLink;
  if (!chaser) errors.chaser_email = "Enter an email address.";
  else if (chaser.length > 254 || !EMAIL_RE.test(chaser)) errors.chaser_email = MSG.email;
  if (Object.keys(errors).length) return invalid(errors);
  await ctx.db.prepare("UPDATE agencies SET name = ?, chaser_email = ? WHERE id = ?").bind(name, chaser, s.agencyId).run();
  return json(200, { ok: true, user: { email: s.email }, agency: { name, chaser_email: chaser }, reminders: await reminderSetting(ctx, s) });
}

async function signout(ctx: Ctx, s: Session): Promise<Response> {
  await destroySession(ctx.db, s.tokenHash);
  return json(200, { ok: true }, { "set-cookie": setCookie(SESSION_COOKIE, "", 0) });
}

// ---------- password reset ----------

/**
 * Always the same 200 (for well-formed emails), whether or not an account uses the address; the
 * lookup and the email happen after the response, so timing doesn't tell either.
 */
async function forgotPassword(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return invalid({ email: MSG.email });
  await pruneAttempts(ctx.db, ctx.now);
  if ((await reserveAttempt(ctx.db, await attemptKey("reset-ip", ctx.ip), RESET_IP_LIMIT, ctx.now)) === null) return fail(429, "rate_limited", {}, { "retry-after": "900" });
  await ctx.defer(sendResetEmail(ctx, email));
  return json(200, { ok: true, message: FORGOT_MESSAGE });
}

async function sendResetEmail(ctx: Ctx, email: string): Promise<void> {
  try {
    const user = await ctx.db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: number }>();
    if (!user) return;
    if ((await reserveAttempt(ctx.db, await attemptKey("reset-email", email), RESET_EMAIL_LIMIT, ctx.now, RESET_EMAIL_WINDOW_MS)) === null) return;
    const token = await createResetToken(ctx.db, user.id, ctx.now);
    const { subject, text } = resetEmail("RRA Register Tracker", `${appOrigin(ctx.env.APP_URL, ctx.url)}/rra/reset#token=${token}`);
    await sendWithBudget(ctx.db, ctx.mailer, { to: email, subject, text, html: textToHtml(text), kind: "password_reset" }, { now: ctx.now, limit: dailyLimit(ctx.env), priority: "reset" });
  } catch (e) {
    console.error("password reset email failed", String(e).slice(0, 200));
  }
}

/** Sets a new password with a reset token, signs out every other session and signs this browser in. */
async function resetPassword(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const problem = validateNewPassword(body.password);
  if (problem) return invalid({ password: problem });
  const userId = await consumeResetToken(ctx.db, typeof body.token === "string" ? body.token : "", ctx.now);
  if (userId === null) return fail(400, "invalid_token", { message: RESET_INVALID_MESSAGE });
  const user = await ctx.db
    .prepare("SELECT u.id, u.agency_id, u.email, a.name AS agency_name, a.chaser_email FROM users u JOIN agencies a ON a.id = u.agency_id WHERE u.id = ?")
    .bind(userId)
    .first<{ id: number; agency_id: number; email: string; agency_name: string; chaser_email: string | null }>();
  if (!user) return fail(400, "invalid_token", { message: RESET_INVALID_MESSAGE });
  await ctx.db.batch([
    ctx.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(body.password as string), user.id),
    ctx.db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    ctx.db.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(user.id),
  ]);
  const { token, csrf } = await createSession(ctx.db, user.id, user.agency_id, ctx.now);
  return json(200, { ok: true, csrf, user: { email: user.email }, agency: { name: user.agency_name, chaser_email: user.chaser_email }, note: PRIVACY_NOTE }, { "set-cookie": sessionCookie(token) });
}

// ---------- plans, billing and reminder emails ----------

/** Polar limits are in active properties; archived ones don't count. Limit for SQL: no limit = a huge number. */
const sqlLimit = (e: Entitlement) => e.limit ?? 1_000_000_000;
const ACTIVE_COUNT = "(SELECT COUNT(*) FROM properties WHERE agency_id = ? AND archived_at IS NULL)";

async function plan_(ctx: Ctx, s: Session): Promise<{ entitlement: Entitlement; used: number }> {
  const a = await ctx.db
    .prepare(`SELECT trial_started_on, ${ACTIVE_COUNT} AS used FROM agencies WHERE id = ?`)
    .bind(s.agencyId, s.agencyId)
    .first<{ trial_started_on: string | null; used: number }>();
  const started = a?.trial_started_on ?? ctx.today;
  return { entitlement: entitlement(RRA_BILLING, ctx.env, started, ctx.today, await subscriptions(ctx.db, s.agencyId)), used: Number(a?.used ?? 0) };
}

async function billing(ctx: Ctx, s: Session): Promise<Response> {
  const { entitlement: e, used } = await plan_(ctx, s);
  const hasCustomer = !!(await ctx.db.prepare("SELECT 1 FROM subscriptions WHERE account_id = ? AND customer_id != '' LIMIT 1").bind(s.agencyId).first());
  return json(200, { ok: true, ...billingBody(RRA_BILLING, ctx.env, e, used), portal: hasCustomer });
}

async function checkout(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  return startCheckout(RRA_BILLING, ctx.env, ctx.db, { id: s.agencyId, email: s.email }, body.plan, appOrigin(ctx.env.APP_URL, ctx.url));
}

async function webhook(ctx: Ctx): Promise<Response> {
  return handleWebhook(RRA_BILLING, ctx.db, ctx.env.POLAR_WEBHOOK_SECRET_RRA, ctx.request, ctx.now, async (id) =>
    !!(await ctx.db.prepare("SELECT 1 FROM agencies WHERE id = ?").bind(id).first()),
  );
}

/** One-click unsubscribe (RFC 8058) from a reminder email: `?t=<token>`. Same answer for any token. */
async function unsubscribe(ctx: Ctx): Promise<Response> {
  const t = ctx.url.searchParams.get("t") ?? "";
  if (/^[0-9a-f]{32}$/.test(t)) await ctx.db.prepare("UPDATE agencies SET reminders = 0 WHERE unsubscribe_token = ?").bind(t).run();
  return json(200, { ok: true, message: "Reminder emails are off. You can turn them back on from Account." });
}

// ---------- landlords ----------

const LANDLORD_COLS = "id, name, email, phone, landlord_number, created_at, updated_at";

async function listLandlords(ctx: Ctx, s: Session): Promise<Response> {
  const { results } = await ctx.db
    .prepare(`SELECT l.id, l.name, l.email, l.phone, l.landlord_number, l.created_at, l.updated_at,
                (SELECT COUNT(*) FROM properties p WHERE p.landlord_id = l.id AND p.agency_id = l.agency_id AND p.archived_at IS NULL) AS property_count
              FROM landlords l WHERE l.agency_id = ? ORDER BY l.name COLLATE NOCASE, l.id`)
    .bind(s.agencyId)
    .all<{ id: number }>();
  const renewals = renewalDates(await agencyRows(ctx, s, "all"));
  return json(200, { ok: true, landlords: results.map((l) => ({ ...l, renewal_date: renewals.get(l.id) ?? null })) });
}

async function findLandlord(ctx: Ctx, s: Session, id: number) {
  const row = await ctx.db.prepare(`SELECT ${LANDLORD_COLS} FROM landlords WHERE id = ? AND agency_id = ?`).bind(id, s.agencyId).first<Record<string, unknown>>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

const isUniqueError = (e: unknown) => /UNIQUE/i.test(String(e));
const LANDLORD_TAKEN = "Another landlord already uses this email.";

/** One year from each landlord's first property registration (archived properties still count: archiving only hides a row here). */
function renewalDates(rows: PropertyRow[]): Map<number, ISODate> {
  return new Map([...firstRegistrations(rows)].map(([id, first]) => [id, addYears(first, 1)]));
}

async function createLandlord(ctx: Ctx, s: Session): Promise<Response> {
  const v = validateLandlord(await readJson(ctx.request));
  if (!v.ok) return invalid(v.errors);
  const l = v.value;
  try {
    const r = await ctx.db
      .prepare("INSERT INTO landlords (agency_id, name, email, phone, landlord_number, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(s.agencyId, l.name, l.email, l.phone, l.landlord_number, iso(ctx.now), iso(ctx.now))
      .run();
    return json(201, { ok: true, landlord: await findLandlord(ctx, s, Number(r.meta.last_row_id)) });
  } catch (e) {
    if (isUniqueError(e)) return fail(409, "duplicate", { errors: { email: LANDLORD_TAKEN } });
    throw e;
  }
}

async function getLandlord(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const landlord = await findLandlord(ctx, s, id);
  const board = (await fullBoard(ctx, s, ctx.today)).filter((r) => r.landlord_id === id);
  const properties = board.filter((r) => !r.archived_at).sort((a, b) => a.address.localeCompare(b.address, "en-GB"));
  return json(200, { ok: true, as_of: ctx.today, landlord: { ...landlord, renewal_date: board[0]?.renewal_date ?? null }, properties, archived_count: board.length - properties.length });
}

async function updateLandlord(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const current = await findLandlord(ctx, s, id);
  const v = validateLandlord({ ...current, ...(await readJson(ctx.request)) });
  if (!v.ok) return invalid(v.errors);
  const l = v.value;
  try {
    await ctx.db
      .prepare("UPDATE landlords SET name = ?, email = ?, phone = ?, landlord_number = ?, updated_at = ? WHERE id = ? AND agency_id = ?")
      .bind(l.name, l.email, l.phone, l.landlord_number, iso(ctx.now), id, s.agencyId)
      .run();
  } catch (e) {
    if (isUniqueError(e)) return fail(409, "duplicate", { errors: { email: LANDLORD_TAKEN } });
    throw e;
  }
  return json(200, { ok: true, landlord: await findLandlord(ctx, s, id) });
}

async function deleteLandlord(ctx: Ctx, s: Session, id: number): Promise<Response> {
  await findLandlord(ctx, s, id);
  const n = await ctx.db.prepare("SELECT COUNT(*) AS n FROM properties WHERE landlord_id = ? AND agency_id = ?").bind(id, s.agencyId).first<{ n: number }>();
  if ((n?.n ?? 0) > 0) return fail(409, "has_properties", { message: "Delete or move this landlord's properties first." });
  await ctx.db.prepare("DELETE FROM landlords WHERE id = ? AND agency_id = ?").bind(id, s.agencyId).run();
  return json(200, { ok: true });
}

// ---------- properties ----------

const PROPERTY_SELECT = `SELECT p.id, p.landlord_id, l.name AS landlord_name, l.email AS landlord_email, p.address, p.postcode, p.council,
  p.region, p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes, p.archived_at, p.created_at, p.updated_at,
  l.landlord_number AS landlord_number
  FROM properties p JOIN landlords l ON l.id = p.landlord_id AND l.agency_id = p.agency_id`;

async function findProperty(ctx: Ctx, s: Session, id: number): Promise<PropertyRow & Record<string, unknown>> {
  const row = await ctx.db.prepare(`${PROPERTY_SELECT} WHERE p.id = ? AND p.agency_id = ?`).bind(id, s.agencyId).first<PropertyRow & Record<string, unknown>>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

type Row = PropertyRow & { archived_at: string | null; landlord_number: string | null };

/** The agency's properties: "active" (default), "archived" only, or "all". */
async function agencyRows(ctx: Ctx, s: Session, which: "active" | "archived" | "all" = "active"): Promise<Row[]> {
  const where = which === "active" ? " AND p.archived_at IS NULL" : which === "archived" ? " AND p.archived_at IS NOT NULL" : "";
  const { results } = await ctx.db.prepare(`${PROPERTY_SELECT} WHERE p.agency_id = ?${where} ORDER BY p.id`).bind(s.agencyId).all<Row>();
  return results;
}

/**
 * The board for every property, archived ones included, so a landlord's renewal date (and fee
 * estimate) doesn't change when one of their properties is archived; callers then pick what to show.
 */
async function fullBoard(ctx: Ctx, s: Session, today: ISODate): Promise<(BoardRow & Row)[]> {
  return computeBoard(await agencyRows(ctx, s, "all"), today) as (BoardRow & Row)[];
}
const activeBoard = async (ctx: Ctx, s: Session, today: ISODate) => (await fullBoard(ctx, s, today)).filter((r) => !r.archived_at);

/** Same address and postcode (ignoring case and spacing) already in this agency, archived ones included. */
async function duplicateOf(ctx: Ctx, s: Session, address: string, postcode: string, exceptId?: number): Promise<{ id: number; archived_at: string | null } | null> {
  const { results } = await ctx.db
    .prepare("SELECT id, address, postcode, archived_at FROM properties WHERE agency_id = ? AND postcode = ?")
    .bind(s.agencyId, postcode)
    .all<{ id: number; address: string; postcode: string; archived_at: string | null }>();
  const key = propertyKey(address, postcode);
  return results.find((r) => r.id !== exceptId && propertyKey(r.address, r.postcode) === key) ?? null;
}
/** Archived properties are read-only until restored (QA 2026-12-04 m-2). */
const ARCHIVED_MSG = "This property is archived. Restore it before changing it.";
function assertNotArchived(p: Record<string, unknown>): void {
  if (p.archived_at) throw new HttpError(409, "archived", { message: ARCHIVED_MSG });
}

const duplicateError = (d: { archived_at: string | null }) =>
  d.archived_at ? "A property with this address and postcode is archived. Restore it from the Archived filter on the board." : MSG.duplicate;

/** The landlord must exist and belong to this agency. */
async function checkLandlordId(ctx: Ctx, s: Session, raw: unknown): Promise<number | null> {
  const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,12}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(id)) return null;
  const row = await ctx.db.prepare("SELECT id FROM landlords WHERE id = ? AND agency_id = ?").bind(id, s.agencyId).first();
  return row ? id : null;
}

async function listProperties(ctx: Ctx, s: Session): Promise<Response> {
  return json(200, { ok: true, properties: await agencyRows(ctx, s, ctx.url.searchParams.get("archived") === "1" ? "archived" : "active") });
}

/**
 * Adds a property for an existing landlord (`landlord_id`) or, with `new_landlord: {name, email,
 * phone, landlord_number}`, for a landlord created at the same time. Errors for the new landlord's
 * fields come back as `new_landlord.<field>`.
 */
async function createProperty(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  const { entitlement: plan, used } = await plan_(ctx, s);
  if (overLimit(plan, used)) return planRequired(RRA_BILLING, ctx.env, plan, used);
  const errors: Record<string, string> = {};
  let landlordId: number | null = null;
  let newLandlord: Landlord | null = null;
  if (body.new_landlord && typeof body.new_landlord === "object") {
    const l = validateLandlord(body.new_landlord as Input);
    if (!l.ok) for (const [k, m] of Object.entries(l.errors)) errors[`new_landlord.${k}`] = m;
    else if (await ctx.db.prepare("SELECT 1 FROM landlords WHERE agency_id = ? AND email = ?").bind(s.agencyId, l.value.email).first())
      errors["new_landlord.email"] = "A landlord with this email already exists. Choose them from the list.";
    else newLandlord = l.value;
  } else {
    landlordId = await checkLandlordId(ctx, s, body.landlord_id);
    if (landlordId === null) errors.landlord_id = "Choose a landlord or add a new one.";
  }
  const v = validateProperty(body, ctx.today);
  if (!v.ok) Object.assign(errors, v.errors);
  else {
    const dup = await duplicateOf(ctx, s, v.value.address, v.value.postcode);
    if (dup) errors.address = duplicateError(dup);
  }
  if (!v.ok || Object.keys(errors).length) return invalid(errors);
  const p = v.value;
  if (newLandlord) {
    try {
      const r = await ctx.db
        .prepare("INSERT INTO landlords (agency_id, name, email, phone, landlord_number, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(s.agencyId, newLandlord.name, newLandlord.email, newLandlord.phone, newLandlord.landlord_number, iso(ctx.now), iso(ctx.now))
        .run();
      landlordId = Number(r.meta.last_row_id);
    } catch (e) {
      if (isUniqueError(e)) return invalid({ "new_landlord.email": "A landlord with this email already exists. Choose them from the list." });
      throw e;
    }
  }
  // The limit is checked again inside the INSERT, so concurrent adds can't pass it together.
  const r = await ctx.db
    .prepare(`INSERT INTO properties (agency_id, landlord_id, address, postcode, council, region, let_status, status, registered_on,
                record_completed_on, property_number, notes, created_at, updated_at)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${ACTIVE_COUNT} < ?`)
    .bind(s.agencyId, landlordId, p.address, p.postcode, p.council, p.region, p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes, iso(ctx.now), iso(ctx.now), s.agencyId, sqlLimit(plan))
    .run();
  if (!r.meta.changes) {
    if (newLandlord) await ctx.db.prepare("DELETE FROM landlords WHERE id = ? AND agency_id = ?").bind(landlordId, s.agencyId).run();
    return planRequired(RRA_BILLING, ctx.env, plan, used);
  }
  const id = Number(r.meta.last_row_id);
  await logStatus(ctx, s, id, null, p.status);
  return json(201, { ok: true, property: await findProperty(ctx, s, id) });
}

/** The property with its board facts (window, 28-day clock, renewal date, fee estimate). */
async function getProperty(ctx: Ctx, s: Session, id: number): Promise<Response> {
  await findProperty(ctx, s, id);
  const today = asOf(ctx);
  const row = (await fullBoard(ctx, s, today)).find((r) => r.id === id)!;
  return json(200, { ok: true, as_of: today, property: row });
}

/**
 * "If registered on" calculator for the property page: GOV.UK's formula for a trial date, anchored to
 * the landlord's first registration when that is earlier. Nothing is saved.
 */
async function feeEstimate(ctx: Ctx, s: Session): Promise<Response> {
  const q = ctx.url.searchParams;
  const date = parseUserDate(q.get("registered_on") ?? "");
  if (!date) return invalid({ registered_on: "Enter a real date, like 15/12/2026." });
  if (date < REGISTER_OPENS) return invalid({ registered_on: "Enter a date on or after 15 Dec 2026." });
  let first: ISODate = date;
  const pid = q.get("property_id");
  if (pid && /^\d{1,12}$/.test(pid)) {
    const p = await findProperty(ctx, s, Number(pid));
    const others = (await agencyRows(ctx, s, "all")).filter((r) => r.landlord_id === p.landlord_id && r.id !== p.id && (r.status === "property_registered" || r.status === "record_complete"));
    const earliest = firstRegistrations(others).get(p.landlord_id);
    if (earliest && earliest < first) first = earliest;
  }
  const fee = proRatedFee(date, first);
  return json(200, { ok: true, registered_on: date, renewal_anchor: first, fee_pence: fee.pence, fee: formatPounds(fee.pence), label: "Estimate, from GOV.UK's formula", source: FEE_SOURCE_URL });
}

async function updateProperty(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const current = await findProperty(ctx, s, id);
  assertNotArchived(current);
  const body = await readJson(ctx.request);
  const landlordId = body.landlord_id === undefined ? current.landlord_id : await checkLandlordId(ctx, s, body.landlord_id);
  const v = validateProperty({ ...current, ...body }, ctx.today);
  const errors: Record<string, string> = { ...(v.ok ? {} : v.errors), ...(landlordId === null ? { landlord_id: "Choose a landlord or add a new one." } : {}) };
  if (v.ok) {
    const dup = await duplicateOf(ctx, s, v.value.address, v.value.postcode, id);
    if (dup) errors.address = duplicateError(dup);
  }
  if (!v.ok || landlordId === null || Object.keys(errors).length) return invalid(errors);
  const p = v.value;
  await ctx.db
    .prepare(`UPDATE properties SET landlord_id = ?, address = ?, postcode = ?, council = ?, region = ?, let_status = ?, status = ?, registered_on = ?,
                record_completed_on = ?, property_number = ?, notes = ?, updated_at = ? WHERE id = ? AND agency_id = ?`)
    .bind(landlordId, p.address, p.postcode, p.council, p.region, p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes, iso(ctx.now), id, s.agencyId)
    .run();
  if (p.status !== current.status) await logStatus(ctx, s, id, current.status, p.status);
  return json(200, { ok: true, property: await findProperty(ctx, s, id) });
}

/**
 * Archive (soft delete, can be undone) or restore. Archived properties leave the board, chase list and
 * fees. Archiving an archived property, or restoring one that isn't archived, is a 409.
 */
async function setArchived(ctx: Ctx, s: Session, id: number, archive: boolean): Promise<Response> {
  const current = await findProperty(ctx, s, id);
  if (archive) {
    if (current.archived_at) return fail(409, "already_archived", { message: "This property is already archived." });
    await ctx.db.prepare("UPDATE properties SET archived_at = ? WHERE id = ? AND agency_id = ?").bind(iso(ctx.now), id, s.agencyId).run();
  } else {
    if (!current.archived_at) return fail(409, "not_archived", { message: "This property is not archived." });
    const dup = await duplicateOf(ctx, s, current.address, current.postcode, id);
    if (dup) return invalid({ address: "Another property with this address and postcode is on your board, so this one can't be restored." });
    // Restoring adds an active property, so it counts against the plan.
    const { entitlement: plan, used } = await plan_(ctx, s);
    if (overLimit(plan, used)) return planRequired(RRA_BILLING, ctx.env, plan, used);
    const r = await ctx.db
      .prepare(`UPDATE properties SET archived_at = NULL WHERE id = ? AND agency_id = ? AND ${ACTIVE_COUNT} < ?`)
      .bind(id, s.agencyId, s.agencyId, sqlLimit(plan))
      .run();
    if (!r.meta.changes) return planRequired(RRA_BILLING, ctx.env, plan, used);
  }
  return json(200, { ok: true, property: await findProperty(ctx, s, id) });
}

async function deleteProperty(ctx: Ctx, s: Session, id: number): Promise<Response> {
  await findProperty(ctx, s, id);
  await ctx.db.prepare("DELETE FROM properties WHERE id = ? AND agency_id = ?").bind(id, s.agencyId).run();
  return json(200, { ok: true });
}

/**
 * Sets the status. Fields from earlier steps carry over unless sent (so "Record complete" only needs
 * its own date); moving back to an earlier step clears the later steps' dates and number.
 */
async function changeStatus(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const current = await findProperty(ctx, s, id);
  assertNotArchived(current);
  const body = await readJson(ctx.request);
  if (!isStatus(body.status)) return invalid({ status: "Pick a status." });
  const merged: Input = {
    status: body.status,
    registered_on: body.registered_on ?? current.registered_on,
    property_number: body.property_number ?? current.property_number,
    record_completed_on: body.record_completed_on ?? current.record_completed_on,
  };
  const v = validateStatusFields(merged, ctx.today);
  const errors: Record<string, string> = v.ok ? {} : { ...v.errors };
  let notes = current.notes;
  if (body.note !== undefined) {
    const n = validateNote(body.note);
    if (!n.ok) errors.note = n.error;
    else notes = n.value;
  }
  if (!v.ok || Object.keys(errors).length) return invalid(errors);
  const f = v.value;
  await ctx.db
    .prepare("UPDATE properties SET status = ?, registered_on = ?, property_number = ?, record_completed_on = ?, notes = ?, updated_at = ? WHERE id = ? AND agency_id = ?")
    .bind(f.status, f.registered_on, f.property_number, f.record_completed_on, notes, iso(ctx.now), id, s.agencyId)
    .run();
  if (f.status !== current.status) await logStatus(ctx, s, id, current.status, f.status);
  return json(200, { ok: true, property: await findProperty(ctx, s, id) });
}

async function logStatus(ctx: Ctx, s: Session, propertyId: number, from: string | null, to: string): Promise<void> {
  await ctx.db
    .prepare("INSERT INTO status_changes (agency_id, property_id, from_status, to_status, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(s.agencyId, propertyId, from, to, s.userId, iso(ctx.now))
    .run();
}

async function history(ctx: Ctx, s: Session, id: number): Promise<Response> {
  await findProperty(ctx, s, id);
  const { results } = await ctx.db
    .prepare("SELECT from_status, to_status, changed_at FROM status_changes WHERE property_id = ? AND agency_id = ? ORDER BY id")
    .bind(id, s.agencyId)
    .all();
  return json(200, { ok: true, history: results });
}

// ---------- board, chase list, CSV ----------

/** `as_of=YYYY-MM-DD` lets the UI (and tests) look at another day; otherwise today in England. */
function asOf(ctx: Ctx): ISODate {
  const q = ctx.url.searchParams.get("as_of");
  if (q === null) return ctx.today;
  if (!isISODate(q)) throw new HttpError(400, "invalid", { errors: { as_of: "Use YYYY-MM-DD." } });
  return q;
}

async function filteredBoard(ctx: Ctx, s: Session) {
  const q = ctx.url.searchParams;
  const today = asOf(ctx);
  const status = q.get("status") || undefined;
  if (status !== undefined && !isStatus(status)) throw new HttpError(400, "invalid", { errors: { status: "Unknown status." } });
  const sort = q.get("sort") || "window_closes";
  if (!isSortKey(sort)) throw new HttpError(400, "invalid", { errors: { sort: "Unknown sort column." } });
  const archived = q.get("archived") === "1";
  const all = await fullBoard(ctx, s, today);
  const scope = all.filter((r) => (archived ? !!r.archived_at : !r.archived_at));
  const rows = filterBoard(scope, {
    region: q.get("region") || undefined,
    status,
    due30: q.get("due30") === "1",
    overdue28: q.get("overdue28") === "1",
  });
  return { today, archived, inScope: scope.length, rows: sortBoard(rows, sort, q.get("dir") === "desc" ? "desc" : "asc") };
}

async function board(ctx: Ctx, s: Session): Promise<Response> {
  const { today, rows, inScope, archived } = await filteredBoard(ctx, s);
  const registered = rows.filter((r) => r.fee_basis === "registered");
  return json(200, {
    ok: true,
    as_of: today,
    archived,
    rows,
    totals: { properties: rows.length, in_scope: inScope, registered: registered.length, fee_estimate_pence: totalFeePence(registered) },
    fee_label: "Estimate, from GOV.UK's formula",
    sources: { regions: REGION_SOURCE.url, fee: FEE_SOURCE_URL },
  });
}

async function chase(ctx: Ctx, s: Session): Promise<Response> {
  const today = asOf(ctx);
  const active = await activeBoard(ctx, s, today);
  const rows = chaseList(active, { name: s.agencyName, chaser_email: s.chaserEmail });
  return json(200, { ok: true, as_of: today, properties: active.length, chaser_email: s.chaserEmail, rows });
}

async function exportCsv(ctx: Ctx, s: Session): Promise<Response> {
  const { today, rows } = await filteredBoard(ctx, s);
  return csvResponse(boardCsv(rows), `rra-board-${today}.csv`);
}

/**
 * Imports landlords and properties from CSV. Rows with problems are skipped and reported with their
 * spreadsheet row number; the other rows are imported in one batch (one D1 transaction). Every
 * imported property starts as "Not started". Landlords are matched by email: saved details are kept,
 * and a row with a different phone or landlord number comes back in `warnings`. A row whose address
 * and postcode is already on the board is a problem, so an import never changes an existing property. `?dry_run=1` only checks.
 */
async function importCsv(ctx: Ctx, s: Session): Promise<Response> {
  const text = await readCsv(ctx.request, MAX_IMPORT_BYTES);
  const existing = new Set((await agencyRows(ctx, s, "all")).map((r) => propertyKey(r.address, r.postcode)));
  const result = parseImport(text, ctx.today, existing);
  if (result.fatal) return fail(400, "invalid_file", { message: result.fatal });
  const { rows, errors, total } = result;
  const emails = [...new Set(rows.map((r) => r.landlord.email))];
  const known = new Map<string, Pick<Landlord, "phone" | "landlord_number">>();
  for (let i = 0; i < emails.length; i += 50) {
    const chunk = emails.slice(i, i + 50);
    const { results } = await ctx.db
      .prepare(`SELECT email, phone, landlord_number FROM landlords WHERE agency_id = ? AND email IN (${chunk.map(() => "?").join(", ")})`)
      .bind(s.agencyId, ...chunk)
      .all<{ email: string; phone: string | null; landlord_number: string | null }>();
    for (const r of results) known.set(r.email, r);
  }
  // A saved landlord's details win over the file's (QA 2026-12-04 m-3): say so instead of ignoring them.
  const warnings = [...result.warnings];
  const warned = new Set<string>();
  for (const r of rows) {
    const saved = known.get(r.landlord.email);
    if (!saved || warned.has(r.landlord.email)) continue;
    const w = landlordDifferences(r.row, r.landlord, saved, "already saved");
    if (w.length) {
      warned.add(r.landlord.email);
      warnings.push(...w);
    }
  }
  warnings.sort((a, b) => a.row - b.row);
  // Past the plan's limit the whole import is refused (nothing half-imported); a dry run says so first.
  const { entitlement: plan, used } = await plan_(ctx, s);
  const room = plan.limit === null ? null : Math.max(0, plan.limit - used);
  const summary = {
    total,
    ready: rows.length,
    skipped: skippedRows(errors).size,
    new_landlords: emails.filter((e) => !known.has(e)).length,
    matched_landlords: emails.filter((e) => known.has(e)).length,
    errors,
    warnings,
    plan_room: room,
    needs_plan: overLimit(plan, used, rows.length),
  };
  if (ctx.url.searchParams.get("dry_run") === "1" || !rows.length) return json(200, { ok: true, dry_run: ctx.url.searchParams.get("dry_run") === "1", imported: 0, ...summary });
  if (summary.needs_plan)
    return planRequired(RRA_BILLING, ctx.env, plan, used,
      `This file has ${rows.length} properties ready to import, and your ${plan.phase === "paid" ? "plan" : "free plan"} has room for ${room} more. Choose a plan to import them all. Nothing was imported.`);

  const db = ctx.db;
  const now = iso(ctx.now);
  const stmts: D1PreparedStatement[] = [];
  const firstRow = new Map<string, Landlord>();
  for (const r of rows) if (!firstRow.has(r.landlord.email)) firstRow.set(r.landlord.email, r.landlord);
  for (const l of firstRow.values())
    stmts.push(
      db.prepare("INSERT INTO landlords (agency_id, name, email, phone, landlord_number, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (agency_id, email) DO NOTHING")
        .bind(s.agencyId, l.name, l.email, l.phone, l.landlord_number, now, now),
    );
  for (const { landlord, property: p } of rows) {
    stmts.push(
      // Each insert re-checks the limit, so a concurrent add can't push an import past it.
      db.prepare(`INSERT INTO properties (agency_id, landlord_id, address, postcode, council, region, let_status, status, registered_on,
                    record_completed_on, property_number, notes, created_at, updated_at)
                  SELECT ?, (SELECT id FROM landlords WHERE agency_id = ? AND email = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${ACTIVE_COUNT} < ?`)
        .bind(s.agencyId, s.agencyId, landlord.email, p.address, p.postcode, p.council, p.region, p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes, now, now, s.agencyId, sqlLimit(plan)),
      db.prepare("INSERT INTO status_changes (agency_id, property_id, from_status, to_status, changed_by, changed_at) SELECT ?, last_insert_rowid(), NULL, ?, ?, ? WHERE changes() > 0")
        .bind(s.agencyId, p.status, s.userId, now),
    );
  }
  // One batch = one transaction in D1: the ready rows are saved together or not at all.
  const results = await db.batch(stmts);
  const imported = results.slice(firstRow.size).filter((_, i) => i % 2 === 0).reduce((n, r) => n + Number(r.meta?.changes ?? 0), 0);
  return json(200, { ok: true, dry_run: false, imported, ...summary });
}
