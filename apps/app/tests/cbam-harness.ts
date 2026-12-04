// Calls the CBAM Records API in-process against a fresh SQLite-backed D1 with the CBAM migrations.
// Mail goes to a FakeMailer; deferred work is awaited before each call returns. People sign in to a
// shared PlainLab accounts database (see accounts-helper) and press Start.
import { expect } from "vitest";
import { handleApi, type Env } from "../src/cbam/api";
import { FakeMailer } from "../src/shared/mail";
import { accountsDb, signIn } from "./accounts-helper";
import { createD1 } from "./d1-sqlite.mjs";

export const BASE = "https://app.plainlab.dev";
export const DAY = 24 * 3600 * 1000;
/** Sign-up day in these tests: 10:00 UK time on 4 January 2027. */
export const NOW = Date.parse("2027-01-04T10:00:00Z");
/** Day 46 (4 + 45 = 18 February 2027): the first day after the 45 free days. */
export const DAY46 = NOW + 45 * DAY;

export interface Opts { method?: string; body?: unknown; cookie?: string; csrf?: string; origin?: string | null; ip?: string; now?: number; headers?: Record<string, string>; raw?: string; type?: string }
export type Auth = { cookie: string; csrf: string };

export function harness(extra: Partial<Env> = {}) {
  const db = createD1("apps/app/migrations/cbam");
  const accounts = accountsDb();
  const env: Env = { CBAM_DB: db, ACCOUNTS_DB: accounts, ALLOWED_ORIGINS: "", ...extra };
  const mailer = new FakeMailer();
  async function call(path: string, o: Opts = {}) {
    const headers: Record<string, string> = { "cf-connecting-ip": o.ip ?? "203.0.113.1", ...o.headers };
    if (o.origin !== null) headers.origin = o.origin ?? BASE;
    if (o.cookie) headers.cookie = o.cookie;
    if (o.csrf) headers["x-csrf-token"] = o.csrf;
    let body: string | undefined = o.raw;
    if (o.raw !== undefined) headers["content-type"] = o.type ?? "text/csv";
    if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
    const deferred: Promise<unknown>[] = [];
    const res = await handleApi(new Request(BASE + "/cbam/api" + path, { method: o.method ?? (body !== undefined ? "POST" : "GET"), headers, body }), env, o.now ?? NOW, {
      mailer,
      waitUntil: (p) => deferred.push(p),
    });
    await Promise.all(deferred);
    const text = await res.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch {}
    return { status: res.status, data, headers: res.headers, text };
  }
  /** Signs in to the PlainLab account and presses Start for CBAM Records. */
  async function signup(email = "importer@example.com", now = NOW): Promise<Auth> {
    const a = await signIn(accounts, email, now);
    const r = await call("/start", { cookie: a.cookie, csrf: a.csrf, body: { terms: true }, now });
    expect(r.status).toBe(201);
    return { cookie: a.cookie, csrf: a.csrf };
  }
  /** Signs in again (a new session) for an account that has already started. */
  const signinOn = (now: number, email = "importer@example.com") => signIn(accounts, email, now);
  const as = (a: Auth, o: Opts = {}): Opts => ({ cookie: a.cookie, csrf: a.csrf, ...o });
  return { db, accounts, env, mailer, call, signup, signinOn, as };
}
