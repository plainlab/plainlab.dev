// Sign-in with a one-time code sent by email: the fallback for people who don't use Google.
//
// A code rather than a magic link, because:
//   - work email often passes through link scanners (Microsoft 365 Safe Links and the like) that open
//     every link in a message, which would use up a one-time link before the person clicks it;
//   - the person may read the email on their phone and sign in on their computer, and a code works
//     across devices, whereas a link signs in whichever browser opens it;
//   - the session lands in the browser that asked for it.
//
// Six digits, valid for 10 minutes, used once. Each (email, network) that asks gets its own code, and
// a new request from the same network replaces that network's code; any unexpired code for the
// address signs in, from any network. All limits are in shared/lockout: wrong codes lock only the
// (email, network) pair that made them, so a stranger can't burn someone else's code (QA 2026-12-04 M1).

import { EMAIL_RE } from "../../../../server/waitlist";
import { safeEqualString, sha256Hex } from "../shared/crypto";
import {
  attemptKey, CODE_EMAIL_DAILY_LIMIT, CODE_EMAIL_LIMIT, CODE_IP_DAILY_LIMIT, CODE_IP_LIMIT, CODE_PAIR_LIMIT, DAY_MS, HOUR_MS,
  openSigninGate, pruneAttempts, releaseAttempts, reserveAll, signinSucceeded,
} from "../shared/lockout";
import { sendWithBudget, textToHtml, type Mailer } from "../shared/mail";

export const CODE_TTL_MS = 10 * 60 * 1000;

export const normEmail = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
export const validEmail = (email: string) => !!email && email.length <= 254 && EMAIL_RE.test(email);

/** Six random digits, without modulo bias. */
export function newCode(): string {
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < 4_294_000_000) return String(buf[0] % 1_000_000).padStart(6, "0");
  }
}

const codeHash = (email: string, code: string) => sha256Hex(`email-code|${email}|${code}`);

export type StartResult = { ok: true } | { ok: false; reason: "rate_limited" | "email_limit" | "mail_capped" | "mail_failed" };

/**
 * Sends a new code. Limits, in order: this network (per 15 minutes and per day), then this address
 * from this network (per hour), then this address from all networks (safety caps). The first two
 * answer "rate_limited", the others "email_limit". "mail_capped" means today's sign-in mail budget,
 * or Resend's own quota, is used up.
 */
export async function startEmailCode(
  db: D1Database,
  mailer: Mailer,
  email: string,
  ip: string,
  now: number,
  mail: { limit: number },
): Promise<StartResult> {
  await pruneAttempts(db, now);
  await db.prepare("DELETE FROM email_codes WHERE expires_at < ?").bind(now).run();
  const requester = await attemptKey("code-pair", `${email}|${ip}`);
  const net = await reserveAll(db, [
    { key: await attemptKey("code-ip", ip), limit: CODE_IP_LIMIT },
    { key: await attemptKey("code-ip-day", ip), limit: CODE_IP_DAILY_LIMIT, windowMs: DAY_MS },
  ], now);
  if (!net.ok) return { ok: false, reason: "rate_limited" };
  const addr = await reserveAll(db, [
    { key: requester, limit: CODE_PAIR_LIMIT, windowMs: HOUR_MS },
    { key: await attemptKey("code-email", email), limit: CODE_EMAIL_LIMIT, windowMs: HOUR_MS },
    { key: await attemptKey("code-email-day", email), limit: CODE_EMAIL_DAILY_LIMIT, windowMs: DAY_MS },
  ], now);
  if (!addr.ok) {
    await releaseAttempts(db, net.ids);
    return { ok: false, reason: addr.full === 0 ? "rate_limited" : "email_limit" };
  }
  const code = newCode();
  await db
    .prepare(
      `INSERT INTO email_codes (email, requester_hash, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (email, requester_hash) DO UPDATE SET code_hash = excluded.code_hash, created_at = excluded.created_at, expires_at = excluded.expires_at`,
    )
    .bind(email, requester, await codeHash(email, code), now, now + CODE_TTL_MS)
    .run();
  const text = `Your PlainLab sign-in code is ${code}

Enter it on the sign-in page within 10 minutes. It works once.

If you didn't ask to sign in, you can ignore this email. Nobody can sign in without the code.

PlainLab, https://plainlab.dev`;
  const sent = await sendWithBudget(db, mailer, { to: email, subject: `${code} is your PlainLab sign-in code`, text, html: textToHtml(text), kind: "signin_code" }, { now, limit: mail.limit });
  if (!sent.ok) {
    await db.prepare("DELETE FROM email_codes WHERE email = ? AND requester_hash = ?").bind(email, requester).run();
    // An email that wasn't sent doesn't count against the address; the network's slots stay taken.
    await releaseAttempts(db, addr.ids);
    return { ok: false, reason: sent.reason === "capped" ? "mail_capped" : "mail_failed" };
  }
  return { ok: true };
}

export type VerifyResult = { ok: true } | { ok: false; reason: "rate_limited" | "code_invalid" };

/** Checks a code against every unexpired code for the address. A right one is used up, with the rest. */
export async function verifyEmailCode(db: D1Database, email: string, code: string, ip: string, now: number): Promise<VerifyResult> {
  const gate = await openSigninGate(db, email, ip, now);
  if (!gate.ok) return { ok: false, reason: "rate_limited" };
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: "code_invalid" };
  const hash = await codeHash(email, code);
  const { results } = await db
    .prepare("SELECT requester_hash, code_hash FROM email_codes WHERE email = ? AND expires_at >= ?")
    .bind(email, now)
    .all<{ requester_hash: string; code_hash: string }>();
  const hit = results.find((r) => safeEqualString(hash, r.code_hash));
  // Claim it in one statement, so the same code can't sign in twice in parallel.
  const claimed = hit && (await db.prepare("DELETE FROM email_codes WHERE email = ? AND requester_hash = ? RETURNING 1 AS ok").bind(email, hit.requester_hash).first());
  if (!claimed) return { ok: false, reason: "code_invalid" };
  await db.prepare("DELETE FROM email_codes WHERE email = ?").bind(email).run();
  await signinSucceeded(db, gate);
  return { ok: true };
}
