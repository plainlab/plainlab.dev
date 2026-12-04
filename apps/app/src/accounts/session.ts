// The PlainLab account session, shared by the launcher and every app on app.plainlab.dev.
// One host-only cookie (__Host- prefix: Secure, Path=/, no Domain) holds a random 256-bit token; the
// accounts database keeps only its SHA-256. Each session has its own CSRF token, which every app
// requires in the X-CSRF-Token header on state-changing requests. Ending the session signs the
// browser out of every app at once, because they all read this one row.

import { randomToken, safeEqualString, sha256Hex } from "../shared/crypto";
import { getCookie, json, setCookie } from "../shared/http";

export const SESSION_COOKIE = "__Host-plainlab_sid";
export const SESSION_TTL_MS = 14 * 24 * 3600 * 1000;

export interface AccountSession {
  tokenHash: string;
  userId: number;
  csrf: string;
  email: string;
  name: string | null;
}

export const sessionCookie = (token: string) => setCookie(SESSION_COOKIE, token, Math.floor(SESSION_TTL_MS / 1000));
export const clearSessionCookie = () => setCookie(SESSION_COOKIE, "", 0);

export async function createSession(db: D1Database, userId: number, now: number): Promise<{ token: string; csrf: string }> {
  const token = randomToken();
  const csrf = randomToken();
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    db.prepare("INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").bind(await sha256Hex(token), userId, csrf, now, now + SESSION_TTL_MS),
    db.prepare("UPDATE users SET last_sign_in_at = ? WHERE id = ?").bind(new Date(now).toISOString(), userId),
  ]);
  return { token, csrf };
}

/** The signed-in account for this request, or null (no cookie, unknown token or expired). */
export async function readSession(db: D1Database, request: Request, now: number): Promise<AccountSession | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare("SELECT s.user_id, s.csrf_token, s.expires_at, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
    .bind(tokenHash)
    .first<{ user_id: number; csrf_token: string; expires_at: number; email: string; name: string | null }>();
  if (!row) return null;
  if (row.expires_at < now) {
    await endSession(db, tokenHash);
    return null;
  }
  return { tokenHash, userId: Number(row.user_id), csrf: row.csrf_token, email: row.email, name: row.name };
}

/** True when the request carries this session's CSRF token. */
export const csrfOk = (request: Request, s: AccountSession) => safeEqualString(request.headers.get("x-csrf-token") ?? "", s.csrf);

export const endSession = (db: D1Database, tokenHash: string) => db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();

/**
 * Ends the session named by the request's cookie, if any. Called on every sign-in, so when someone
 * else signs in on the same browser the previous person's token stops working at once rather than
 * living on until it expires (QA 2026-12-04 L7).
 */
export async function endIncomingSession(db: D1Database, request: Request): Promise<void> {
  const token = getCookie(request, SESSION_COOKIE);
  if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) await endSession(db, await sha256Hex(token));
}

/** Signs the account out on every device. */
export const endAllSessions = (db: D1Database, userId: number) => db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();

/** Ends this browser's session, which signs it out of every app; `everywhere` ends every session of the account. */
export async function signOut(db: D1Database, s: AccountSession, everywhere = false): Promise<Response> {
  if (everywhere) await endAllSessions(db, s.userId);
  else await endSession(db, s.tokenHash);
  return json(200, { ok: true }, { "set-cookie": clearSessionCookie() });
}
