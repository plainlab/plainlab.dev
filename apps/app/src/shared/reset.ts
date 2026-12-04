// Password reset tokens, shared by both apps (each app's D1 has its own `password_resets` table).
// The emailed link carries a random 256-bit token in the URL fragment (never sent to a server log);
// the database keeps only its SHA-256. A token works once and for one hour, and asking for a new one
// cancels the older ones.

import { randomToken, sha256Hex } from "./crypto";

export const RESET_TTL_MS = 60 * 60 * 1000;
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Creates a token for the user, removing their older ones (and any expired ones). Returns the raw token for the link. */
export async function createResetToken(db: D1Database, userId: number, now: number): Promise<string> {
  const token = randomToken();
  await db.batch([
    db.prepare("DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?").bind(userId, now),
    db.prepare("INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(await sha256Hex(token), userId, now, now + RESET_TTL_MS),
  ]);
  return token;
}

/**
 * Marks the token used and returns its user, or null when it is unknown, expired or already used.
 * One UPDATE does the check and the marking, so two requests with the same token can't both win.
 */
export async function consumeResetToken(db: D1Database, token: string, now: number): Promise<number | null> {
  if (!TOKEN_RE.test(token)) return null;
  const row = await db
    .prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id")
    .bind(now, await sha256Hex(token), now)
    .first<{ user_id: number }>();
  return row ? Number(row.user_id) : null;
}

/** What /password/forgot always says, whether or not the email has an account. */
export const FORGOT_MESSAGE = "If an account uses that email, we've sent a link to reset the password. It works once, for one hour. Check your spam folder if it doesn't arrive.";
export const RESET_INVALID_MESSAGE = "This reset link has expired or was already used. Ask for a new one.";

export function resetEmail(product: string, link: string): { subject: string; text: string } {
  return {
    subject: `Reset your ${product} password`,
    text: [
      `Someone asked to reset the password for your ${product} account.`,
      `To choose a new password, open this link. It works once, for one hour:\n${link}`,
      "If you didn't ask for this, you can ignore this email. Your password stays the same.",
      "PlainLab",
    ].join("\n\n"),
  };
}

/** RRA asks for 10 characters, short-lets for 8 (each app's sign-up minimum). */
export function validateNewPassword(password: unknown, min = 10): string | null {
  if (typeof password !== "string" || password.length < min) return `Password must be at least ${min} characters.`;
  if (password.length > 256) return "Use 256 characters or fewer.";
  return null;
}
