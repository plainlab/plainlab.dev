// Short-lets sessions. Same design as the RRA app (random 256-bit cookie token, only its SHA-256 in
// the database, a per-session CSRF token) and the same helpers, from src/rra and src/shared. The tables live
// in the short-lets database, so accounts are separate from RRA's; there is no agency here.

import { randomToken, sha256Hex } from "../shared/crypto";
import { getCookie } from "../shared/http";
import { SESSION_TTL_MS } from "../rra/auth";

export { SESSION_TTL_MS, destroySession } from "../rra/auth";
export {
  ATTEMPT_WINDOW_MS, IP_FAILURE_LIMIT, PAIR_FAILURE_LIMIT, SIGNUP_LIMIT,
  attemptKey, clearAttempts, openSigninGate, pruneAttempts, releaseAttempts, reserveAttempt, signinSucceeded,
} from "../shared/lockout";

export const SESSION_COOKIE = "__Host-sl_sid";

export interface Session {
  tokenHash: string;
  userId: number;
  csrf: string;
  email: string;
  registerAlerts: boolean;
}

export async function createSession(db: D1Database, userId: number, now: number): Promise<{ token: string; csrf: string }> {
  const token = randomToken();
  const csrf = randomToken();
  await db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now).run();
  await db
    .prepare("INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, csrf, now, now + SESSION_TTL_MS)
    .run();
  return { token, csrf };
}

export async function getSession(db: D1Database, request: Request, now: number): Promise<Session | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.user_id, s.csrf_token, s.expires_at, u.email, u.register_alerts
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<{ user_id: number; csrf_token: string; expires_at: number; email: string; register_alerts: number }>();
  if (!row) return null;
  if (row.expires_at < now) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  return { tokenHash, userId: row.user_id, csrf: row.csrf_token, email: row.email, registerAlerts: row.register_alerts === 1 };
}
