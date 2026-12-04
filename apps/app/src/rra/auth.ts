// Sessions and sign-in rate limiting, stored in D1.
// The session cookie holds a random 256-bit token; the database keeps only its SHA-256, so a copy of
// the database can't be used to sign in. Each session has its own CSRF token, sent back by the API
// and required in the X-CSRF-Token header on every state-changing request.

import { randomToken, sha256Hex } from "./crypto";
import { getCookie } from "./http";

export const SESSION_COOKIE = "__Host-rra_sid";
export const SESSION_TTL_MS = 14 * 24 * 3600 * 1000;
export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
/** Failed sign-ins allowed per email address per 15 minutes. */
export const EMAIL_FAILURE_LIMIT = 5;
/** Failed sign-ins allowed per IP address per 15 minutes. */
export const IP_FAILURE_LIMIT = 20;
/** Agency sign-ups allowed per IP address per 15 minutes. */
export const SIGNUP_LIMIT = 5;

export interface Session {
  tokenHash: string;
  userId: number;
  agencyId: number;
  csrf: string;
  email: string;
  agencyName: string;
  chaserEmail: string | null;
}

export async function createSession(db: D1Database, userId: number, agencyId: number, now: number): Promise<{ token: string; csrf: string }> {
  const token = randomToken();
  const csrf = randomToken();
  await db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now).run();
  await db
    .prepare("INSERT INTO sessions (token_hash, user_id, agency_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, agencyId, csrf, now, now + SESSION_TTL_MS)
    .run();
  return { token, csrf };
}

export async function getSession(db: D1Database, request: Request, now: number): Promise<Session | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.user_id, s.agency_id, s.csrf_token, s.expires_at, u.email, a.name AS agency_name, a.chaser_email
       FROM sessions s JOIN users u ON u.id = s.user_id AND u.agency_id = s.agency_id JOIN agencies a ON a.id = s.agency_id
       WHERE s.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<{ user_id: number; agency_id: number; csrf_token: string; expires_at: number; email: string; agency_name: string; chaser_email: string | null }>();
  if (!row) return null;
  if (row.expires_at < now) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  return { tokenHash, userId: row.user_id, agencyId: row.agency_id, csrf: row.csrf_token, email: row.email, agencyName: row.agency_name, chaserEmail: row.chaser_email };
}

export const destroySession = (db: D1Database, tokenHash: string) => db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();

/** Keys are hashed so the table never holds an IP or email address. */
export const attemptKey = (kind: "ip" | "email" | "signup", value: string) => sha256Hex(`${kind}|${value.toLowerCase()}`);

/**
 * Takes one slot under `limit` for `key`, or returns null when the limit is already reached. The
 * count and the insert are one SQL statement, so concurrent requests can't all see "under the limit"
 * (QA 2026-12-04 M-1). Returns the new row's id so a caller can give the slot back.
 */
export async function reserveAttempt(db: D1Database, key: string, limit: number, now: number): Promise<number | null> {
  const row = await db
    .prepare("INSERT INTO auth_attempts (key, ts) SELECT ?, ? WHERE (SELECT COUNT(*) FROM auth_attempts WHERE key = ? AND ts > ?) < ? RETURNING rowid AS id")
    .bind(key, now, key, now - ATTEMPT_WINDOW_MS, limit)
    .first<{ id: number }>();
  return row ? Number(row.id) : null;
}

/** Gives back slots taken by reserveAttempt (for a request that turned out not to count). */
export async function releaseAttempts(db: D1Database, ids: number[]): Promise<void> {
  if (ids.length) await db.prepare(`DELETE FROM auth_attempts WHERE rowid IN (${ids.map(() => "?").join(", ")})`).bind(...ids).run();
}

export const pruneAttempts = (db: D1Database, now: number) => db.prepare("DELETE FROM auth_attempts WHERE ts < ?").bind(now - 4 * ATTEMPT_WINDOW_MS).run();

export const clearAttempts = (db: D1Database, key: string) => db.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(key).run();
