// Signs a test person in to the shared PlainLab account directly in the accounts database (the sign-in
// flows themselves are tested in accounts.test.ts) and returns the session cookie and CSRF token.
import { linkIdentity } from "../src/accounts/link";
import { createSession, SESSION_COOKIE } from "../src/accounts/session";
import { createD1 } from "./d1-sqlite.mjs";

export const accountsDb = () => createD1("apps/app/migrations/accounts");

export type Auth = { cookie: string; csrf: string; userId: number };

export async function signIn(db: D1Database, email: string, now: number, name: string | null = null): Promise<Auth> {
  const e = email.trim().toLowerCase();
  const userId = await linkIdentity(db, { provider: "email", subject: e, email: e, emailVerified: true, name }, now);
  const { token, csrf } = await createSession(db, userId, now);
  return { cookie: `${SESSION_COOKIE}=${token}`, csrf, userId };
}
