// CBAM Records sessions: the same design and helpers as RRA and Short-lets (random 256-bit cookie token,
// only its SHA-256 stored, a per-session CSRF token, shared lockout). Accounts live in the CBAM database.

import { randomToken, sha256Hex } from "../shared/crypto";
import { getCookie } from "../shared/http";
import { SESSION_TTL_MS } from "../rra/auth";

export { SESSION_TTL_MS, destroySession } from "../rra/auth";
export {
  attemptKey, openSigninGate, pruneAttempts, reserveAttempt, signinSucceeded, SIGNUP_LIMIT,
} from "../shared/lockout";

export const SESSION_COOKIE = "__Host-cbam_sid";

export interface Session {
  tokenHash: string;
  userId: number;
  csrf: string;
  email: string;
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
    .prepare("SELECT s.user_id, s.csrf_token, s.expires_at, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
    .bind(tokenHash)
    .first<{ user_id: number; csrf_token: string; expires_at: number; email: string }>();
  if (!row) return null;
  if (row.expires_at < now) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  return { tokenHash, userId: row.user_id, csrf: row.csrf_token, email: row.email };
}
