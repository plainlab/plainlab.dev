// Sign-in with a one-time code sent by email: the fallback for people who don't use Google.
//
// A code rather than a magic link, because:
//   - work email often passes through link scanners (Microsoft 365 Safe Links and the like) that open
//     every link in a message, which would use up a one-time link before the person clicks it;
//   - the person may read the email on their phone and sign in on their computer, and a code works
//     across devices, whereas a link signs in whichever browser opens it;
//   - the session lands in the browser that asked for it.
//
// Six digits, valid for 10 minutes, 5 tries per code, and only the latest code for an address works.
// Requests are limited per network address and per email address; wrong codes count under the same
// (email + network address) lockout the password sign-in used (see shared/lockout).

import { EMAIL_RE } from "../../../../server/waitlist";
import { safeEqualString, sha256Hex } from "../shared/crypto";
import {
  attemptKey, openSigninGate, pruneAttempts, releaseAttempts, reserveAttempt, signinSucceeded, CODE_EMAIL_LIMIT, CODE_EMAIL_WINDOW_MS, CODE_IP_LIMIT,
} from "../shared/lockout";
import { sendWithBudget, textToHtml, type Mailer } from "../shared/mail";

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_TRIES = 5;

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

export type StartResult = { ok: true } | { ok: false; reason: "rate_limited" | "email_limit" | "mail_failed" };

export async function startEmailCode(
  db: D1Database,
  mailer: Mailer,
  email: string,
  ip: string,
  now: number,
  mail: { limit: number },
): Promise<StartResult> {
  await pruneAttempts(db, now);
  const ipSlot = await reserveAttempt(db, await attemptKey("code-ip", ip), CODE_IP_LIMIT, now);
  if (ipSlot === null) return { ok: false, reason: "rate_limited" };
  const emailSlot = await reserveAttempt(db, await attemptKey("code-email", email), CODE_EMAIL_LIMIT, now, CODE_EMAIL_WINDOW_MS);
  if (emailSlot === null) {
    await releaseAttempts(db, [ipSlot]);
    return { ok: false, reason: "email_limit" };
  }
  const code = newCode();
  await db
    .prepare(
      `INSERT INTO email_codes (email, code_hash, attempts, created_at, expires_at) VALUES (?, ?, 0, ?, ?)
       ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, attempts = 0, created_at = excluded.created_at, expires_at = excluded.expires_at`,
    )
    .bind(email, await codeHash(email, code), now, now + CODE_TTL_MS)
    .run();
  const text = `Your PlainLab sign-in code is ${code}

Enter it on the sign-in page within 10 minutes. It works once.

If you didn't ask to sign in, you can ignore this email. Nobody can sign in without the code.

PlainLab, https://plainlab.dev`;
  const sent = await sendWithBudget(db, mailer, { to: email, subject: `${code} is your PlainLab sign-in code`, text, html: textToHtml(text), kind: "signin_code" }, { now, limit: mail.limit, priority: "reset" });
  if (!sent.ok) {
    await db.prepare("DELETE FROM email_codes WHERE email = ?").bind(email).run();
    await releaseAttempts(db, [emailSlot]);
    return { ok: false, reason: "mail_failed" };
  }
  return { ok: true };
}

export type VerifyResult = { ok: true } | { ok: false; reason: "rate_limited" | "code_invalid" };

/** Checks a code. A right one is used up; a wrong one counts against the code and the lockout. */
export async function verifyEmailCode(db: D1Database, email: string, code: string, ip: string, now: number): Promise<VerifyResult> {
  const gate = await openSigninGate(db, email, ip, now);
  if (!gate.ok) return { ok: false, reason: "rate_limited" };
  // Count the try first (one statement), so parallel guesses can't all slip under CODE_MAX_TRIES.
  const row = await db
    .prepare("UPDATE email_codes SET attempts = attempts + 1 WHERE email = ? AND expires_at >= ? AND attempts < ? RETURNING code_hash")
    .bind(email, now, CODE_MAX_TRIES)
    .first<{ code_hash: string }>();
  if (!row || !/^\d{6}$/.test(code) || !safeEqualString(await codeHash(email, code), row.code_hash)) return { ok: false, reason: "code_invalid" };
  await db.prepare("DELETE FROM email_codes WHERE email = ?").bind(email).run();
  await signinSucceeded(db, gate);
  return { ok: true };
}
