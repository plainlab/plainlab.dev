// Rate limits for email sign-in codes, stored in the accounts database's `auth_attempts` table
// (key, ts). Keys are SHA-256 hashes, so the table never holds an email or IP address.
//
// Everything that could hurt the owner of an address is counted per (email + network address)
// pair, so a stranger on another network can't lock them out or use up their code requests
// (QA 2026-12-04 M1). Per-network caps stop one network trying many addresses, and per-address
// caps sit well above normal use, as a safety net against an attack spread over many networks.

import { sha256Hex } from "./crypto";

export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

// Checking codes
/** Wrong codes allowed per (email, network) pair per 15 minutes; then that pair is locked. */
export const PAIR_FAILURE_LIMIT = 5;
/** Wrong codes allowed per network per 15 minutes, across all emails. */
export const IP_FAILURE_LIMIT = 20;
/** Safety cap: wrong codes for one address per 15 minutes, from all networks together. */
export const EMAIL_FAILURE_LIMIT = 20;

// Requesting codes
/** Codes sent per (email, network) pair per hour: the limit a person meets in normal use. */
export const CODE_PAIR_LIMIT = 3;
/** Codes requested per network per 15 minutes, and per day. */
export const CODE_IP_LIMIT = 5;
export const CODE_IP_DAILY_LIMIT = 10;
/** Safety caps: codes sent to one address per hour and per day, from all networks together. */
export const CODE_EMAIL_LIMIT = 10;
export const CODE_EMAIL_DAILY_LIMIT = 20;

/** Rows older than this are pruned; it must be at least the longest window above. */
const KEEP_MS = DAY_MS;

export type AttemptKind = "pair" | "ip" | "email-fail" | "code-pair" | "code-ip" | "code-ip-day" | "code-email" | "code-email-day";

export const attemptKey = (kind: AttemptKind, value: string) => sha256Hex(`${kind}|${value.toLowerCase()}`);
export const pairKey = (email: string, ip: string) => attemptKey("pair", `${email}|${ip}`);

/**
 * Takes one slot under `limit` for `key`, or returns null when the limit is already reached. The
 * count and the insert are one SQL statement, so concurrent requests can't all see "under the limit".
 * Returns the new row's id so a caller can give the slot back.
 */
export async function reserveAttempt(db: D1Database, key: string, limit: number, now: number, windowMs = ATTEMPT_WINDOW_MS): Promise<number | null> {
  const row = await db
    .prepare("INSERT INTO auth_attempts (key, ts) SELECT ?, ? WHERE (SELECT COUNT(*) FROM auth_attempts WHERE key = ? AND ts > ?) < ? RETURNING rowid AS id")
    .bind(key, now, key, now - windowMs, limit)
    .first<{ id: number }>();
  return row ? Number(row.id) : null;
}

/**
 * Takes one slot from each limit in order. If any is full, gives back what it took and returns the
 * index of the full one; otherwise returns the slot ids.
 */
export async function reserveAll(
  db: D1Database,
  limits: { key: string; limit: number; windowMs?: number }[],
  now: number,
): Promise<{ ok: true; ids: number[] } | { ok: false; full: number }> {
  const ids: number[] = [];
  for (const [i, l] of limits.entries()) {
    const id = await reserveAttempt(db, l.key, l.limit, now, l.windowMs);
    if (id === null) {
      await releaseAttempts(db, ids);
      return { ok: false, full: i };
    }
    ids.push(id);
  }
  return { ok: true, ids };
}

/** Gives back slots taken by reserveAttempt (for a request that turned out not to count). */
export async function releaseAttempts(db: D1Database, ids: number[]): Promise<void> {
  if (ids.length) await db.prepare(`DELETE FROM auth_attempts WHERE rowid IN (${ids.map(() => "?").join(", ")})`).bind(...ids).run();
}

export const pruneAttempts = (db: D1Database, now: number) => db.prepare("DELETE FROM auth_attempts WHERE ts < ?").bind(now - KEEP_MS).run();

export const clearAttempts = (db: D1Database, key: string) => db.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(key).run();

export type SigninGate = { ok: true; pair: string; slots: number[] } | { ok: false };

/**
 * Every code check takes a slot for its (email, network) pair, its network and its address before
 * the code is compared, so a burst of concurrent requests gets at most PAIR_FAILURE_LIMIT checks per
 * pair, IP_FAILURE_LIMIT per network and EMAIL_FAILURE_LIMIT per address. A refused request gives
 * back what it took. A wrong code keeps the slots; call signinSucceeded after a right one.
 */
export async function openSigninGate(db: D1Database, email: string, ip: string, now: number): Promise<SigninGate> {
  await pruneAttempts(db, now);
  const pair = await pairKey(email, ip);
  const r = await reserveAll(db, [
    { key: pair, limit: PAIR_FAILURE_LIMIT },
    { key: await attemptKey("ip", ip), limit: IP_FAILURE_LIMIT },
    { key: await attemptKey("email-fail", email), limit: EMAIL_FAILURE_LIMIT },
  ], now);
  return r.ok ? { ok: true, pair, slots: r.ids } : { ok: false };
}

/** A right code clears the pair's failures and gives back this attempt's other slots. */
export async function signinSucceeded(db: D1Database, gate: { pair: string; slots: number[] }): Promise<void> {
  await clearAttempts(db, gate.pair);
  await releaseAttempts(db, gate.slots);
}
