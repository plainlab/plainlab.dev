// Rate limits for email sign-in codes, stored in the accounts database's `auth_attempts` table
// (key, ts). Keys are SHA-256 hashes, so the table never holds an email or IP address.
//
// Wrong codes are counted per (email + network address) pair, plus a cap per address. There is no
// email-only lock: a stranger on another network can't lock an account out by guessing its email.

import { sha256Hex } from "./crypto";

export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
/** Failed code checks allowed per (email, IP) pair per 15 minutes. */
export const PAIR_FAILURE_LIMIT = 5;
/** Failed code checks allowed per IP address per 15 minutes, across all emails. */
export const IP_FAILURE_LIMIT = 20;
/** Sign-in codes requested per IP address per 15 minutes. */
export const CODE_IP_LIMIT = 5;
/** Sign-in codes sent per email address per hour (protects the inbox and the daily mail cap). */
export const CODE_EMAIL_LIMIT = 3;
export const CODE_EMAIL_WINDOW_MS = 60 * 60 * 1000;
/** Rows older than this are pruned; it must be at least the longest window above. */
const KEEP_MS = 2 * 60 * 60 * 1000;

export type AttemptKind = "pair" | "ip" | "code-ip" | "code-email";

export const attemptKey = (kind: AttemptKind, value: string) => sha256Hex(`${kind}|${value.toLowerCase()}`);
export const pairKey = (email: string, ip: string) => attemptKey("pair", `${email}|${ip}`);

/**
 * Takes one slot under `limit` for `key`, or returns null when the limit is already reached. The
 * count and the insert are one SQL statement, so concurrent requests can't all see "under the limit"
 * (QA 2026-12-04 M-1). Returns the new row's id so a caller can give the slot back.
 */
export async function reserveAttempt(db: D1Database, key: string, limit: number, now: number, windowMs = ATTEMPT_WINDOW_MS): Promise<number | null> {
  const row = await db
    .prepare("INSERT INTO auth_attempts (key, ts) SELECT ?, ? WHERE (SELECT COUNT(*) FROM auth_attempts WHERE key = ? AND ts > ?) < ? RETURNING rowid AS id")
    .bind(key, now, key, now - windowMs, limit)
    .first<{ id: number }>();
  return row ? Number(row.id) : null;
}

/** Gives back slots taken by reserveAttempt (for a request that turned out not to count). */
export async function releaseAttempts(db: D1Database, ids: number[]): Promise<void> {
  if (ids.length) await db.prepare(`DELETE FROM auth_attempts WHERE rowid IN (${ids.map(() => "?").join(", ")})`).bind(...ids).run();
}

export const pruneAttempts = (db: D1Database, now: number) => db.prepare("DELETE FROM auth_attempts WHERE ts < ?").bind(now - KEEP_MS).run();

export const clearAttempts = (db: D1Database, key: string) => db.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(key).run();

export type SigninGate = { ok: true; pair: string; ipSlot: number } | { ok: false };

/**
 * Every code check takes a pair slot, then an IP slot, before the code is compared, so a burst of
 * concurrent requests gets at most PAIR_FAILURE_LIMIT checks per (email, IP) pair and
 * IP_FAILURE_LIMIT per IP. A refused request gives back what it took. A wrong code keeps both
 * slots; call signinSucceeded after a right one.
 */
export async function openSigninGate(db: D1Database, email: string, ip: string, now: number): Promise<SigninGate> {
  await pruneAttempts(db, now);
  const pair = await pairKey(email, ip);
  const pairSlot = await reserveAttempt(db, pair, PAIR_FAILURE_LIMIT, now);
  if (pairSlot === null) return { ok: false };
  const ipSlot = await reserveAttempt(db, await attemptKey("ip", ip), IP_FAILURE_LIMIT, now);
  if (ipSlot === null) {
    await releaseAttempts(db, [pairSlot]);
    return { ok: false };
  }
  return { ok: true, pair, ipSlot };
}

/** A right code clears the pair's failures and gives back this attempt's IP slot. */
export async function signinSucceeded(db: D1Database, gate: { pair: string; ipSlot: number }): Promise<void> {
  await clearAttempts(db, gate.pair);
  await releaseAttempts(db, [gate.ipSlot]);
}
