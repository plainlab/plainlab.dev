// JSON API for the RRA Register Tracker, mounted at /rra/api/* by functions/rra/api/[[path]].ts.
// Every query that touches agency data filters on the signed-in session's agency_id; a row from
// another agency is answered exactly like a missing row (404).

import { EMAIL_RE } from "../../../../server/waitlist";
import {
  attemptKey, attemptsSince, clearAttempts, createSession, destroySession, getSession, recordAttempt,
  EMAIL_FAILURE_LIMIT, IP_FAILURE_LIMIT, SESSION_COOKIE, SESSION_TTL_MS, SIGNUP_LIMIT, type Session,
} from "./auth";
import { chaseList, computeBoard, filterBoard, isSortKey, sortBoard, totalFeePence, type PropertyRow } from "./board";
import { dummyHash, hashPassword, safeEqualString, verifyPassword } from "./crypto";
import { isISODate, londonToday, type ISODate } from "./dates";
import { FEE_SOURCE_URL } from "./fee";
import { blockingErrors, boardCsv, importTemplate, MAX_IMPORT_BYTES, parseImport } from "./importer";
import { COUNCIL_SOURCE, COUNCILS, REGION_SOURCE, REGIONS } from "./regions";
import { csvResponse, fail, HttpError, json, readCsv, readJson, sameOrigin, setCookie, UNSAFE_METHODS } from "./http";
import { isStatus, validateLandlord, validateProperty, validateStatusFields, type Input } from "./validate";

export interface Env {
  RRA_DB: D1Database;
  /** Extra origins allowed to call the API (comma-separated); the request's own origin is always allowed. */
  ALLOWED_ORIGINS?: string;
}

export const API_PREFIX = "/rra/api";
export const PRIVACY_NOTE = "Never enter GOV.UK passwords or the agent links GOV.UK sends you. This app doesn't store them.";

interface Ctx {
  request: Request;
  env: Env;
  db: D1Database;
  now: number;
  today: ISODate;
  url: URL;
  ip: string;
}

const iso = (now: number) => new Date(now).toISOString();

export async function handleApi(request: Request, env: Env, now = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length).replace(/\/+$/, "") || "/" : null;
  if (path === null) return fail(404, "not_found");
  const method = request.method.toUpperCase();
  const ctx: Ctx = { request, env, db: env.RRA_DB, now, today: londonToday(now), url, ip: request.headers.get("cf-connecting-ip") ?? "unknown" };
  try {
    if (UNSAFE_METHODS.has(method) && !sameOrigin(request, env.ALLOWED_ORIGINS)) return fail(403, "origin");

    // Routes that work signed out.
    if (path === "/signup") return method === "POST" ? await signup(ctx) : notAllowed("POST");
    if (path === "/signin") return method === "POST" ? await signin(ctx) : notAllowed("POST");
    if (path === "/meta") return method === "GET" ? meta() : notAllowed("GET");

    const session = await getSession(ctx.db, request, now);
    if (path === "/session") {
      if (method !== "GET") return notAllowed("GET");
      return json(200, session ? { ok: true, signed_in: true, ...sessionBody(session) } : { ok: true, signed_in: false });
    }
    if (!session) return fail(401, "signed_out");
    if (UNSAFE_METHODS.has(method) && !safeEqualString(request.headers.get("x-csrf-token") ?? "", session.csrf)) return fail(403, "csrf");

    if (path === "/signout") return method === "POST" ? await signout(ctx, session) : notAllowed("POST");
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
    m = /^\/properties\/(\d{1,12})(\/status|\/history)?$/.exec(path);
    if (m) {
      const id = Number(m[1]);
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
const sessionBody = (s: Session) => ({ csrf: s.csrf, user: { email: s.email }, agency: { name: s.agencyName }, note: PRIVACY_NOTE });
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
  if (agencyName.length < 2 || agencyName.length > 150) errors.agency_name = "Enter your agency's name (2–150 characters).";
  if (email.length > 254 || !EMAIL_RE.test(email)) errors.email = "Enter an email address, like name@example.co.uk.";
  if (password.length < 10) errors.password = "Use at least 10 characters.";
  else if (password.length > 256) errors.password = "Use 256 characters or fewer.";
  if (Object.keys(errors).length) return invalid(errors);

  const ipKey = await attemptKey("signup", ctx.ip);
  if ((await attemptsSince(ctx.db, ipKey, ctx.now)) >= SIGNUP_LIMIT) return fail(429, "rate_limited");
  await recordAttempt(ctx.db, [ipKey], ctx.now);

  if (await ctx.db.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first()) return fail(409, "email_taken", { errors: { email: "An account already uses this email. Sign in instead." } });
  const hash = await hashPassword(password);
  const agency = await ctx.db.prepare("INSERT INTO agencies (name, created_at) VALUES (?, ?)").bind(agencyName, iso(ctx.now)).run();
  const agencyId = Number(agency.meta.last_row_id);
  let userId: number;
  try {
    const user = await ctx.db.prepare("INSERT INTO users (agency_id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").bind(agencyId, email, hash, iso(ctx.now)).run();
    userId = Number(user.meta.last_row_id);
  } catch (e) {
    // Lost a race with another sign-up for the same email.
    await ctx.db.prepare("DELETE FROM agencies WHERE id = ?").bind(agencyId).run();
    if (String(e).includes("UNIQUE")) return fail(409, "email_taken");
    throw e;
  }
  const { token, csrf } = await createSession(ctx.db, userId, agencyId, ctx.now);
  return json(201, { ok: true, csrf, user: { email }, agency: { name: agencyName }, note: PRIVACY_NOTE }, { "set-cookie": sessionCookie(token) });
}

async function signin(ctx: Ctx): Promise<Response> {
  const { email, password } = credentials(await readJson(ctx.request));
  if (!email || !password || password.length > 256) return fail(401, "invalid_credentials");
  const emailKey = await attemptKey("email", email);
  const ipKey = await attemptKey("ip", ctx.ip);
  if ((await attemptsSince(ctx.db, emailKey, ctx.now)) >= EMAIL_FAILURE_LIMIT || (await attemptsSince(ctx.db, ipKey, ctx.now)) >= IP_FAILURE_LIMIT)
    return fail(429, "rate_limited", {}, { "retry-after": "900" });

  const user = await ctx.db
    .prepare("SELECT u.id, u.agency_id, u.password_hash, a.name AS agency_name FROM users u JOIN agencies a ON a.id = u.agency_id WHERE u.email = ?")
    .bind(email)
    .first<{ id: number; agency_id: number; password_hash: string; agency_name: string }>();
  // Unknown emails still pay for one PBKDF2 run so response times don't reveal which emails exist.
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));
  if (!user || !ok) {
    await recordAttempt(ctx.db, [emailKey, ipKey], ctx.now);
    return fail(401, "invalid_credentials");
  }
  await clearAttempts(ctx.db, emailKey);
  const { token, csrf } = await createSession(ctx.db, user.id, user.agency_id, ctx.now);
  return json(200, { ok: true, csrf, user: { email }, agency: { name: user.agency_name }, note: PRIVACY_NOTE }, { "set-cookie": sessionCookie(token) });
}

async function signout(ctx: Ctx, s: Session): Promise<Response> {
  await destroySession(ctx.db, s.tokenHash);
  return json(200, { ok: true }, { "set-cookie": setCookie(SESSION_COOKIE, "", 0) });
}

// ---------- landlords ----------

const LANDLORD_COLS = "id, name, email, phone, landlord_number, created_at, updated_at";

async function listLandlords(ctx: Ctx, s: Session): Promise<Response> {
  const { results } = await ctx.db
    .prepare(`SELECT l.id, l.name, l.email, l.phone, l.landlord_number, l.created_at, l.updated_at,
                (SELECT COUNT(*) FROM properties p WHERE p.landlord_id = l.id AND p.agency_id = l.agency_id) AS property_count
              FROM landlords l WHERE l.agency_id = ? ORDER BY l.name COLLATE NOCASE, l.id`)
    .bind(s.agencyId)
    .all();
  return json(200, { ok: true, landlords: results });
}

async function findLandlord(ctx: Ctx, s: Session, id: number) {
  const row = await ctx.db.prepare(`SELECT ${LANDLORD_COLS} FROM landlords WHERE id = ? AND agency_id = ?`).bind(id, s.agencyId).first<Record<string, unknown>>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

const isUniqueError = (e: unknown) => /UNIQUE/i.test(String(e));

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
    if (isUniqueError(e)) return fail(409, "duplicate", { errors: { email: "You already have a landlord with this email." } });
    throw e;
  }
}

async function getLandlord(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const landlord = await findLandlord(ctx, s, id);
  const { results } = await ctx.db.prepare(`${PROPERTY_SELECT} WHERE p.agency_id = ? AND p.landlord_id = ? ORDER BY p.address COLLATE NOCASE`).bind(s.agencyId, id).all();
  return json(200, { ok: true, landlord, properties: results });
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
    if (isUniqueError(e)) return fail(409, "duplicate", { errors: { email: "You already have a landlord with this email." } });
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
  p.region, p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes, p.created_at, p.updated_at
  FROM properties p JOIN landlords l ON l.id = p.landlord_id AND l.agency_id = p.agency_id`;

async function findProperty(ctx: Ctx, s: Session, id: number): Promise<PropertyRow & Record<string, unknown>> {
  const row = await ctx.db.prepare(`${PROPERTY_SELECT} WHERE p.id = ? AND p.agency_id = ?`).bind(id, s.agencyId).first<PropertyRow & Record<string, unknown>>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

async function agencyRows(ctx: Ctx, s: Session): Promise<PropertyRow[]> {
  const { results } = await ctx.db.prepare(`${PROPERTY_SELECT} WHERE p.agency_id = ? ORDER BY p.id`).bind(s.agencyId).all<PropertyRow>();
  return results;
}

/** The landlord must exist and belong to this agency. */
async function checkLandlordId(ctx: Ctx, s: Session, raw: unknown): Promise<number | null> {
  const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,12}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(id)) return null;
  const row = await ctx.db.prepare("SELECT id FROM landlords WHERE id = ? AND agency_id = ?").bind(id, s.agencyId).first();
  return row ? id : null;
}

async function listProperties(ctx: Ctx, s: Session): Promise<Response> {
  return json(200, { ok: true, properties: await agencyRows(ctx, s) });
}

async function createProperty(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  const landlordId = await checkLandlordId(ctx, s, body.landlord_id);
  const v = validateProperty(body, ctx.today);
  const errors = { ...(v.ok ? {} : v.errors), ...(landlordId === null ? { landlord_id: "Pick one of your landlords." } : {}) };
  if (!v.ok || landlordId === null) return invalid(errors);
  const p = v.value;
  const r = await ctx.db
    .prepare(`INSERT INTO properties (agency_id, landlord_id, address, postcode, council, region, let_status, status, registered_on,
                record_completed_on, property_number, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(s.agencyId, landlordId, p.address, p.postcode, p.council, p.region, p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes, iso(ctx.now), iso(ctx.now))
    .run();
  const id = Number(r.meta.last_row_id);
  await logStatus(ctx, s, id, null, p.status);
  return json(201, { ok: true, property: await findProperty(ctx, s, id) });
}

async function getProperty(ctx: Ctx, s: Session, id: number): Promise<Response> {
  return json(200, { ok: true, property: await findProperty(ctx, s, id) });
}

async function updateProperty(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const current = await findProperty(ctx, s, id);
  const body = await readJson(ctx.request);
  const landlordId = body.landlord_id === undefined ? current.landlord_id : await checkLandlordId(ctx, s, body.landlord_id);
  const v = validateProperty({ ...current, ...body }, ctx.today);
  const errors = { ...(v.ok ? {} : v.errors), ...(landlordId === null ? { landlord_id: "Pick one of your landlords." } : {}) };
  if (!v.ok || landlordId === null) return invalid(errors);
  const p = v.value;
  await ctx.db
    .prepare(`UPDATE properties SET landlord_id = ?, address = ?, postcode = ?, council = ?, region = ?, let_status = ?, status = ?, registered_on = ?,
                record_completed_on = ?, property_number = ?, notes = ?, updated_at = ? WHERE id = ? AND agency_id = ?`)
    .bind(landlordId, p.address, p.postcode, p.council, p.region, p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes, iso(ctx.now), id, s.agencyId)
    .run();
  if (p.status !== current.status) await logStatus(ctx, s, id, current.status, p.status);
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
    const n = typeof body.note === "string" ? body.note.trim() : "";
    if (n.length > 2000) errors.note = "Use 2,000 characters or fewer.";
    notes = n || null;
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
  const rows = filterBoard(computeBoard(await agencyRows(ctx, s), today), {
    region: q.get("region") || undefined,
    status,
    due30: q.get("due30") === "1",
    overdue28: q.get("overdue28") === "1",
  });
  return { today, rows: sortBoard(rows, sort, q.get("dir") === "desc" ? "desc" : "asc") };
}

async function board(ctx: Ctx, s: Session): Promise<Response> {
  const { today, rows } = await filteredBoard(ctx, s);
  return json(200, {
    ok: true,
    as_of: today,
    rows,
    totals: { properties: rows.length, fee_estimate_pence: totalFeePence(rows) },
    fee_label: "Estimate, from GOV.UK's formula",
    sources: { regions: REGION_SOURCE.url, fee: FEE_SOURCE_URL },
  });
}

async function chase(ctx: Ctx, s: Session): Promise<Response> {
  const today = asOf(ctx);
  const rows = chaseList(computeBoard(await agencyRows(ctx, s), today), s.agencyName);
  return json(200, { ok: true, as_of: today, rows });
}

async function exportCsv(ctx: Ctx, s: Session): Promise<Response> {
  const { today, rows } = await filteredBoard(ctx, s);
  return csvResponse(boardCsv(rows), `rra-board-${today}.csv`);
}

/**
 * Imports landlords and properties from CSV. All-or-nothing: if any row has an error nothing is
 * saved and every error comes back with its line number. `?dry_run=1` only validates.
 * Landlords are matched to existing ones by email (existing details are kept).
 */
async function importCsv(ctx: Ctx, s: Session): Promise<Response> {
  const text = await readCsv(ctx.request, MAX_IMPORT_BYTES);
  const { rows, errors } = parseImport(text, ctx.today);
  const blocking = blockingErrors(errors);
  if (blocking.length) return fail(400, "invalid_rows", { errors });
  const landlords = new Map(rows.map((r) => [r.landlord.email, r.landlord]));
  if (ctx.url.searchParams.get("dry_run") === "1") return json(200, { ok: true, dry_run: true, landlords: landlords.size, properties: rows.length, warnings: errors });

  const db = ctx.db;
  const now = iso(ctx.now);
  const stmts: D1PreparedStatement[] = [];
  for (const l of landlords.values())
    stmts.push(
      db.prepare("INSERT INTO landlords (agency_id, name, email, phone, landlord_number, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (agency_id, email) DO NOTHING")
        .bind(s.agencyId, l.name, l.email, l.phone, l.landlord_number, now, now),
    );
  for (const { landlord, property: p } of rows) {
    stmts.push(
      db.prepare(`INSERT INTO properties (agency_id, landlord_id, address, postcode, council, region, let_status, status, registered_on,
                    record_completed_on, property_number, notes, created_at, updated_at)
                  VALUES (?, (SELECT id FROM landlords WHERE agency_id = ? AND email = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(s.agencyId, s.agencyId, landlord.email, p.address, p.postcode, p.council, p.region, p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes, now, now),
      db.prepare("INSERT INTO status_changes (agency_id, property_id, from_status, to_status, changed_by, changed_at) VALUES (?, last_insert_rowid(), NULL, ?, ?, ?)")
        .bind(s.agencyId, p.status, s.userId, now),
    );
  }
  // One batch = one transaction in D1: either every row is saved or none.
  await db.batch(stmts);
  return json(200, { ok: true, landlords: landlords.size, properties: rows.length, warnings: errors });
}

