// JSON API for PlainLab CBAM Records (the vault), mounted at /cbam/api/* by functions/cbam/api/[[path]].ts.
// Sign-in is the shared PlainLab account (src/accounts); plans and webhooks follow the short-lets API
// (src/short-lets/api.ts) and reuse the shared code. The log's rules and the monthly result are the calculator's own
// (src/cbam/engine.ts). Every query on user data filters on the signed-in user's id; another
// account's row is answered exactly like a missing one (404).
//
// Paywall (src/cbam/plan.ts): after the 45 free days, reads and exports always work; every write to
// the log and every new saved check needs the plan, and is refused here with a 402.

import { CBAM_BILLING, handleWebhook, openPortal, startCheckout, subscriptions } from "../shared/billing";
import { randomToken, safeEqualString, sha256Hex } from "../shared/crypto";
import { isISODate, londonToday, type ISODate } from "../shared/dates";
import { csvResponse, fail, HttpError, json, readCsv, readJson, sameOrigin, UNSAFE_METHODS } from "../shared/http";
import { appOrigin, isLocal, pinnedToday } from "../shared/local";
import { mailerFromEnv, type MailEnv, type Mailer } from "../shared/mail";
import type { PolarEnv } from "../shared/polar";
import { signOut, type AccountSession } from "../accounts/session";
import { appStatus, type AppStatus } from "../accounts/apps";
import { getSession, type Session } from "./auth";
import {
  AS_OF_MAX, AS_OF_MIN, countryList, describe, goodsListChecked, makeRecord, MAX_CSV_BYTES, MAX_ROWS, parseUpload, recordResultWords,
  result, resultView, rowView, sampleRows, TEMPLATE_CSV, toCsv, toRow, validateRowInput, type DbRow, type Row,
} from "./engine";
import { planBody, vaultPlan, writeRequired, type VaultPlan } from "./plan";
import { NOT_ADVICE } from "./reminders";

export interface Env extends MailEnv, PolarEnv {
  CBAM_DB: D1Database;
  /** The shared PlainLab accounts database (sign-in and sessions). */
  ACCOUNTS_DB: D1Database;
  /** Origin used in emailed links, e.g. https://app.plainlab.dev (defaults to the request's origin). */
  APP_URL?: string;
  /** Secret of the Polar webhook endpoint pointing at /cbam/api/billing/webhook. */
  POLAR_WEBHOOK_SECRET_CBAM?: string;
  POLAR_PRODUCT_CBAM_MONTHLY?: string;
  /** Extra origins allowed to call the API (comma-separated); the request's own origin is always allowed. */
  ALLOWED_ORIGINS?: string;
  /**
   * Local testing only: pins "today" (YYYY-MM-DD) so the smoke test can show day 1 and day 46.
   * Ignored unless the request is to localhost, so it can't change a deployed app.
   */
  CBAM_TEST_TODAY?: string;
}

export interface ApiOptions {
  mailer?: Mailer;
  waitUntil?: (p: Promise<unknown>) => void;
}

export const API_PREFIX = "/cbam/api";

/** The pinned test date, when set and the request is local; otherwise null. */
export const testToday = (env: Env, url: URL): ISODate | null => pinnedToday(env.CBAM_TEST_TODAY, url);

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
    request, env, db: env.CBAM_DB, now, today: testToday(env, url) ?? londonToday(now), url,
    ip: request.headers.get("cf-connecting-ip") ?? "unknown",
    mailer: opts.mailer ?? mailerFromEnv(env, isLocal(url)),
    defer: async (p) => {
      if (opts.waitUntil) opts.waitUntil(p);
      else await p;
    },
  };
  try {
    // Called by Polar and by mail clients, so not same-origin: the webhook checks its signature, and
    // unsubscribe needs the account's random token and can only turn emails off.
    if (path === "/billing/webhook") return method === "POST" ? await webhook(ctx) : notAllowed("POST");
    if (path === "/unsubscribe") return method === "POST" ? await unsubscribe(ctx) : notAllowed("POST");

    if (UNSAFE_METHODS.has(method) && !sameOrigin(request, env.ALLOWED_ORIGINS)) return fail(403, "origin");

    if (path === "/meta") return method === "GET" ? meta(ctx) : notAllowed("GET");

    // Signing in happens on the PlainLab launcher (/); this app only reads the account session.
    const { account: signedIn, session } = await getSession(env.ACCOUNTS_DB, ctx.db, request, now);
    if (path === "/session") {
      if (method !== "GET") return notAllowed("GET");
      if (!signedIn) return json(200, { ok: true, signed_in: false });
      return json(200, { ok: true, signed_in: true, started: !!session, csrf: signedIn.csrf, user: { email: signedIn.email, name: signedIn.name }, today: ctx.today });
    }
    if (!signedIn) return fail(401, "signed_out");
    if (UNSAFE_METHODS.has(method) && !safeEqualString(request.headers.get("x-csrf-token") ?? "", signedIn.csrf)) return fail(403, "csrf");
    if (path === "/signout") return method === "POST" ? await signOut(env.ACCOUNTS_DB, signedIn) : notAllowed("POST");
    if (path === "/start") return method === "POST" ? await start(ctx, signedIn, !!session) : notAllowed("POST");
    if (!session) return fail(409, "not_started", { message: "Start CBAM Records from your PlainLab account first." });

    if (path === "/account") return method === "GET" ? await account(ctx, session) : method === "PATCH" ? await updateAccount(ctx, session) : notAllowed("GET, PATCH");
    if (path === "/billing") return method === "GET" ? await billing(ctx, session) : notAllowed("GET");
    if (path === "/billing/checkout") return method === "POST" ? await checkout(ctx, session) : notAllowed("POST");
    if (path === "/billing/portal")
      return method === "POST" ? await openPortal(ctx.env, ctx.db, session.userId, `${appOrigin(ctx.env.APP_URL, ctx.url)}/cbam/#/account`) : notAllowed("POST");

    if (path === "/log") return method === "GET" ? await getLog(ctx, session) : method === "DELETE" ? await clearLog(ctx, session) : notAllowed("GET, DELETE");
    if (path === "/log/rows") return method === "POST" ? await addRow(ctx, session) : notAllowed("POST");
    if (path === "/log/import") return method === "POST" ? await importCsv(ctx, session) : notAllowed("POST");
    if (path === "/log/sample") return method === "POST" ? await addSample(ctx, session) : notAllowed("POST");
    const row = /^\/log\/rows\/(\d{1,12})$/.exec(path);
    if (row) {
      const id = Number(row[1]);
      return method === "PUT" ? await updateRow(ctx, session, id) : method === "DELETE" ? await deleteRow(ctx, session, id) : notAllowed("PUT, DELETE");
    }
    if (path === "/export.csv") return method === "GET" ? await exportLog(ctx, session) : notAllowed("GET");
    if (path === "/checks") return method === "GET" ? await listChecks(ctx, session) : method === "POST" ? await recordCheck(ctx, session) : notAllowed("GET, POST");
    if (path === "/checks.csv") return method === "GET" ? await exportChecks(ctx, session) : notAllowed("GET");
    const rows = /^\/checks\/(\d{1,12})\/rows\.csv$/.exec(path);
    if (rows) return method === "GET" ? await exportCheckRows(ctx, session, Number(rows[1])) : notAllowed("GET");
    return fail(404, "not_found");
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.details ?? {});
    console.error("cbam api error", e);
    return fail(500, "server_error");
  }
}

const notAllowed = (allow: string) => fail(405, "method_not_allowed", {}, { allow });
const invalid = (errors: Record<string, string>) => fail(400, "invalid", { errors });

function meta(ctx: Ctx): Response {
  return json(200, {
    ok: true,
    today: ctx.today,
    countries: countryList(),
    goods_list_checked: goodsListChecked(),
    max_rows: MAX_ROWS,
    max_csv_bytes: MAX_CSV_BYTES,
    as_of: { min: AS_OF_MIN, max: AS_OF_MAX },
    not_advice: NOT_ADVICE,
    template_csv: TEMPLATE_CSV,
  });
}

// ---------- starting the app ----------

/** "Start" for a signed-in PlainLab account: makes the vault (45 free days from today). `terms` must be true. */
async function start(ctx: Ctx, account: AccountSession, started: boolean): Promise<Response> {
  const body = await readJson(ctx.request);
  if (!started) {
    if (body.terms !== true) return invalid({ terms: "Tick the box to agree to the terms and privacy notice." });
    await ctx.db
      .prepare("INSERT OR IGNORE INTO users (id, email, created_at, trial_started_on, unsubscribe_token) VALUES (?, ?, ?, ?, ?)")
      .bind(account.userId, account.email, iso(ctx.now), ctx.today, (await sha256Hex(randomToken())).slice(0, 32))
      .run();
  }
  return json(started ? 200 : 201, { ok: true, started: true, csrf: account.csrf, user: { email: account.email, name: account.name }, today: ctx.today });
}

/** The launcher's line for this app. */
export async function cbamStatus(env: Env, userId: number, url: URL, now: number): Promise<AppStatus> {
  const today = testToday(env, url) ?? londonToday(now);
  const row = await env.CBAM_DB.prepare("SELECT trial_started_on FROM users WHERE id = ?").bind(userId).first<{ trial_started_on: string }>();
  if (!row) return appStatus(CBAM_BILLING, "/cbam/", null, today);
  return appStatus(CBAM_BILLING, "/cbam/", vaultPlan(env, row.trial_started_on, today, await subscriptions(env.CBAM_DB, userId)).entitlement, today);
}

// ---------- account ----------

async function account(ctx: Ctx, s: Session): Promise<Response> {
  const row = await ctx.db.prepare("SELECT reminders FROM users WHERE id = ?").bind(s.userId).first<{ reminders: number }>();
  return json(200, { ok: true, user: { email: s.email }, reminders: row?.reminders === 1 });
}

/**
 * `reminders` (true/false): the off switch for the monthly email. Turning it on or off is always
 * allowed; after the free days the email itself goes only with the plan.
 */
async function updateAccount(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  if (typeof body.reminders !== "boolean") return invalid({ reminders: "Choose on or off." });
  await ctx.db.prepare("UPDATE users SET reminders = ? WHERE id = ?").bind(body.reminders ? 1 : 0, s.userId).run();
  return account(ctx, s);
}

// ---------- plan, billing and the reminder off switch ----------

async function plan_(ctx: Ctx, s: Session): Promise<VaultPlan> {
  const u = await ctx.db.prepare("SELECT trial_started_on FROM users WHERE id = ?").bind(s.userId).first<{ trial_started_on: string }>();
  return vaultPlan(ctx.env, u?.trial_started_on ?? ctx.today, ctx.today, await subscriptions(ctx.db, s.userId));
}

async function billing(ctx: Ctx, s: Session): Promise<Response> {
  const p = await plan_(ctx, s);
  const hasCustomer = !!(await ctx.db.prepare("SELECT 1 FROM subscriptions WHERE account_id = ? AND customer_id != '' LIMIT 1").bind(s.userId).first());
  return json(200, { ok: true, ...planBody(ctx.env, p), portal: hasCustomer });
}

async function checkout(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  return startCheckout(CBAM_BILLING, ctx.env, ctx.db, { id: s.userId, email: s.email, userId: s.userId }, body.plan ?? CBAM_BILLING.plans[0].id, appOrigin(ctx.env.APP_URL, ctx.url));
}

async function webhook(ctx: Ctx): Promise<Response> {
  return handleWebhook(CBAM_BILLING, ctx.db, ctx.env.POLAR_WEBHOOK_SECRET_CBAM, ctx.request, ctx.now, async (id) =>
    !!(await ctx.db.prepare("SELECT 1 FROM users WHERE id = ?").bind(id).first()),
  );
}

async function unsubscribe(ctx: Ctx): Promise<Response> {
  const t = ctx.url.searchParams.get("t") ?? "";
  const hit = /^[0-9a-f]{32}$/.test(t)
    ? await ctx.db.prepare("UPDATE users SET reminders = 0 WHERE unsubscribe_token = ? RETURNING 1 AS ok").bind(t).first()
    : null;
  // Say plainly when the link matches no account, rather than claiming reminders are off (QA 2026-12-04 L8).
  if (!hit) return json(404, { error: "invalid_link", message: "This unsubscribe link isn't valid, so nothing has changed. Sign in and turn reminder emails off in Account instead." });
  return json(200, { ok: true, message: "The monthly reminder is off. You can turn it back on from Account." });
}

/** Refuses a write after the free days without a plan (throws the 402). */
async function requireWrite(ctx: Ctx, s: Session, what: string): Promise<void> {
  const p = await plan_(ctx, s);
  if (!p.can_write) {
    const res = writeRequired(ctx.env, p, what);
    throw new HttpError(402, "plan_required", (await res.json()) as Record<string, unknown>);
  }
}

// ---------- the import log ----------

const ROW_COLS = "id, date, code, description, value_pence, kg, origin, procedure, notes";

async function loadRows(ctx: Ctx, s: Session): Promise<Row[]> {
  const { results } = await ctx.db.prepare(`SELECT ${ROW_COLS} FROM import_rows WHERE user_id = ? ORDER BY date, id`).bind(s.userId).all<DbRow>();
  return results.map(toRow);
}

const rowCount = async (ctx: Ctx, s: Session) =>
  Number((await ctx.db.prepare("SELECT COUNT(*) AS n FROM import_rows WHERE user_id = ?").bind(s.userId).first<{ n: number }>())?.n ?? 0);

/** `as_of` from the query string: a date between AS_OF_MIN and AS_OF_MAX, default today. */
function asOfParam(ctx: Ctx, value: unknown): ISODate {
  if (value === undefined || value === null || value === "") return ctx.today;
  if (!isISODate(value) || value < AS_OF_MIN || value > AS_OF_MAX)
    throw new HttpError(400, "invalid", { errors: { as_of: `Enter a date between ${AS_OF_MIN} and ${AS_OF_MAX}, as YYYY-MM-DD.` } });
  return value;
}

async function getLog(ctx: Ctx, s: Session): Promise<Response> {
  const asOf = asOfParam(ctx, ctx.url.searchParams.get("as_of"));
  const rows = await loadRows(ctx, s);
  const p = await plan_(ctx, s);
  const last = await ctx.db.prepare("SELECT saved_at, as_of FROM check_records WHERE user_id = ? ORDER BY id DESC LIMIT 1").bind(s.userId).first<{ saved_at: string; as_of: string }>();
  return json(200, {
    ok: true,
    today: ctx.today,
    as_of: asOf,
    rows: rows.map(rowView),
    result: resultView(result(rows, asOf)),
    billing: planBody(ctx.env, p),
    last_check: last,
    max_rows: MAX_ROWS,
  });
}

const insertRow = (ctx: Ctx, s: Session, r: Omit<Row, "id">, at: string) =>
  ctx.db
    .prepare(
      `INSERT INTO import_rows (user_id, date, code, description, value_pence, kg, origin, procedure, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(s.userId, r.date, r.code, r.desc, r.valuePence, r.kg, r.origin, r.procedure, r.notes, at, at);

const tooMany = (have: number, adding: number) =>
  fail(409, "too_many_rows", { message: `The log takes up to ${MAX_ROWS.toLocaleString("en-GB")} imports. It has ${have.toLocaleString("en-GB")}, so ${adding.toLocaleString("en-GB")} more won't fit. Delete old rows or replace the log.` });

async function addRow(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  await requireWrite(ctx, s, "Changing the log");
  const v = validateRowInput(body);
  if ("errors" in v) return invalid(v.errors);
  const have = await rowCount(ctx, s);
  if (have + 1 > MAX_ROWS) return tooMany(have, 1);
  const r = await insertRow(ctx, s, v.row, iso(ctx.now)).run();
  const id = Number(r.meta.last_row_id);
  return json(201, { ok: true, row: rowView({ ...v.row, id: String(id) }) });
}

async function findRow(ctx: Ctx, s: Session, id: number): Promise<DbRow> {
  const row = await ctx.db.prepare(`SELECT ${ROW_COLS} FROM import_rows WHERE id = ? AND user_id = ?`).bind(id, s.userId).first<DbRow>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

async function updateRow(ctx: Ctx, s: Session, id: number): Promise<Response> {
  await findRow(ctx, s, id);
  const body = await readJson(ctx.request);
  await requireWrite(ctx, s, "Changing the log");
  const v = validateRowInput(body);
  if ("errors" in v) return invalid(v.errors);
  const r = v.row;
  await ctx.db
    .prepare("UPDATE import_rows SET date = ?, code = ?, description = ?, value_pence = ?, kg = ?, origin = ?, procedure = ?, notes = ?, updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(r.date, r.code, r.desc, r.valuePence, r.kg, r.origin, r.procedure, r.notes, iso(ctx.now), id, s.userId)
    .run();
  return json(200, { ok: true, row: rowView({ ...r, id: String(id) }) });
}

async function deleteRow(ctx: Ctx, s: Session, id: number): Promise<Response> {
  // Deleting your own rows stays allowed after the free days (the privacy notice promises it).
  const row = await findRow(ctx, s, id);
  await ctx.db.prepare("DELETE FROM import_rows WHERE id = ? AND user_id = ?").bind(id, s.userId).run();
  return json(200, { ok: true, deleted: rowView(toRow(row)) });
}

async function clearLog(ctx: Ctx, s: Session): Promise<Response> {
  // Like deleteRow: no plan needed to delete your own data.
  const r = await ctx.db.prepare("DELETE FROM import_rows WHERE user_id = ?").bind(s.userId).run();
  return json(200, { ok: true, deleted: r.meta.changes ?? 0 });
}

/**
 * CSV upload (text/csv body, up to 1 MB): the calculator's template or its export. `?mode=add` keeps
 * the current rows, `?mode=replace` swaps them; `?preview=1` only reads the file. Rows with problems
 * are skipped and listed, as in the calculator.
 */
async function importCsv(ctx: Ctx, s: Session): Promise<Response> {
  const mode = ctx.url.searchParams.get("mode") ?? "add";
  if (mode !== "add" && mode !== "replace") return invalid({ mode: "Choose add or replace." });
  const preview = ctx.url.searchParams.get("preview") === "1";
  const text = await readCsv(ctx.request, MAX_CSV_BYTES);
  if (!preview) await requireWrite(ctx, s, "Changing the log");
  const parsed = parseUpload(text);
  if ("fileError" in parsed) return fail(400, "bad_file", { message: parsed.fileError });
  const have = await rowCount(ctx, s);
  const good = parsed.rows.length;
  const summary = { total: parsed.total, ready: good, skipped: parsed.total - good, errors: parsed.errors.slice(0, 50), error_count: parsed.errors.length, current: have };
  if (preview) return json(200, { ok: true, preview: true, ...summary });
  if (!good) return fail(400, "no_rows", { message: "None of the rows can be added. Fix them in your file and upload it again.", ...summary });
  const after = mode === "replace" ? good : have + good;
  if (after > MAX_ROWS) return tooMany(mode === "replace" ? 0 : have, good);
  const at = iso(ctx.now);
  // One batch is one transaction in D1: the log is replaced or added to completely, or not at all.
  await ctx.db.batch([
    ...(mode === "replace" ? [ctx.db.prepare("DELETE FROM import_rows WHERE user_id = ?").bind(s.userId)] : []),
    ...parsed.rows.map((r) => insertRow(ctx, s, r, at)),
  ]);
  return json(200, { ok: true, mode, added: good, replaced: mode === "replace" ? have : 0, ...summary });
}

/** Adds the calculator's fake sample rows (every description says "fake sample"), only to an empty log. */
async function addSample(ctx: Ctx, s: Session): Promise<Response> {
  await requireWrite(ctx, s, "Changing the log");
  if ((await rowCount(ctx, s)) > 0) return fail(409, "log_not_empty", { message: "Sample data goes only into an empty log." });
  const rows = sampleRows(() => "");
  const at = iso(ctx.now);
  await ctx.db.batch(rows.map(({ id: _id, sample: _s, ...r }) => insertRow(ctx, s, r, at)));
  return json(200, { ok: true, added: rows.length, as_of: "2028-03-01" });
}

function download(body: string, filename: string): Response {
  return csvResponse(body, filename);
}

async function exportLog(ctx: Ctx, s: Session): Promise<Response> {
  return download(toCsv(await loadRows(ctx, s), describe), `cbam-import-log-${ctx.today}.csv`);
}

// ---------- saved checks (the audit trail: insert only) ----------

interface CheckRow {
  id: number; saved_at: string; as_of: string; check_date: string | null; total_pence: number; reached: number; first_reached: string | null;
  row_count: number; counting_count: number; sentence: string | null; goods_list_checked: string;
}
const CHECK_COLS = "id, saved_at, as_of, check_date, total_pence, reached, first_reached, row_count, counting_count, sentence, goods_list_checked";

const checkView = (c: CheckRow) => ({
  ...c,
  reached: c.reached === 1,
  words: recordResultWords({ id: String(c.id), savedAt: c.saved_at, asOf: c.as_of, checkDate: c.check_date, totalPence: c.total_pence, reached: c.reached === 1, first: c.first_reached, rowCount: c.row_count, countingCount: c.counting_count, fwd: null }),
});

async function listChecks(ctx: Ctx, s: Session): Promise<Response> {
  const { results } = await ctx.db.prepare(`SELECT ${CHECK_COLS} FROM check_records WHERE user_id = ? ORDER BY id DESC`).bind(s.userId).all<CheckRow>();
  return json(200, { ok: true, checks: results.map(checkView), billing: planBody(ctx.env, await plan_(ctx, s)) });
}

/** "Record this check": stores the result as of `as_of` (default today) with the server's timestamp and the rows used. */
async function recordCheck(ctx: Ctx, s: Session): Promise<Response> {
  const body = await readJson(ctx.request);
  const asOf = asOfParam(ctx, body.as_of);
  await requireWrite(ctx, s, "Saving a new check");
  const rows = await loadRows(ctx, s);
  if (!rows.length) return fail(409, "empty_log", { message: "Add your imports to the log first. A check of an empty log isn't saved." });
  const r = result(rows, asOf);
  const rec = makeRecord(r, null, "", new Date(ctx.now));
  const ins = await ctx.db
    .prepare(
      `INSERT INTO check_records (user_id, saved_at, as_of, check_date, total_pence, reached, first_reached, row_count, counting_count, sentence, goods_list_checked, rows_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(s.userId, rec.savedAt, rec.asOf, rec.checkDate, rec.totalPence, rec.reached ? 1 : 0, rec.first, rec.rowCount, rec.countingCount, r.sentence, goodsListChecked(), JSON.stringify(rows))
    .run();
  const saved = await ctx.db.prepare(`SELECT ${CHECK_COLS} FROM check_records WHERE id = ? AND user_id = ?`).bind(Number(ins.meta.last_row_id), s.userId).first<CheckRow>();
  return json(201, { ok: true, check: checkView(saved!) });
}

const cell = (v: unknown) => {
  const t = v === null || v === undefined ? "" : String(v);
  const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

async function exportChecks(ctx: Ctx, s: Session): Promise<Response> {
  const { results } = await ctx.db.prepare(`SELECT ${CHECK_COLS} FROM check_records WHERE user_id = ? ORDER BY id`).bind(s.userId).all<CheckRow>();
  const head = ["saved_at", "as_of", "monthly_check", "rolling_12_month_total_gbp", "reached_50000", "date_total_reached_50000", "imports_in_log", "imports_counting", "result", "hmrc_goods_list_copied_on"];
  const lines = [head.join(",")];
  for (const c of results)
    lines.push([c.saved_at, c.as_of, c.check_date ?? "", (c.total_pence / 100).toFixed(2), c.reached ? "yes" : "no", c.first_reached ?? "", c.row_count, c.counting_count, c.sentence ?? "", c.goods_list_checked].map(cell).join(","));
  lines.push(cell(NOT_ADVICE));
  return download(lines.join("\r\n") + "\r\n", `cbam-saved-checks-${ctx.today}.csv`);
}

async function exportCheckRows(ctx: Ctx, s: Session, id: number): Promise<Response> {
  const c = await ctx.db.prepare("SELECT as_of, rows_json FROM check_records WHERE id = ? AND user_id = ?").bind(id, s.userId).first<{ as_of: string; rows_json: string }>();
  if (!c) return fail(404, "not_found");
  return download(toCsv(JSON.parse(c.rows_json) as Row[], describe), `cbam-check-${id}-rows-as-of-${c.as_of}.csv`);
}
