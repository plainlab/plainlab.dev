// Who is signed in, for Short-lets. Sign-in belongs to the shared PlainLab account (src/accounts):
// this reads the account session, then this app's user row with the same id. An account that hasn't
// pressed "Start" for Short-lets yet has no row here.

import { readSession, type AccountSession } from "../accounts/session";

export interface Session {
  account: AccountSession;
  tokenHash: string;
  userId: number;
  csrf: string;
  email: string;
  registerAlerts: boolean;
}

export async function getSession(accounts: D1Database, db: D1Database, request: Request, now: number): Promise<{ account: AccountSession | null; session: Session | null }> {
  const account = await readSession(accounts, request, now);
  if (!account) return { account: null, session: null };
  const row = await db.prepare("SELECT register_alerts FROM users WHERE id = ?").bind(account.userId).first<{ register_alerts: number }>();
  if (!row) return { account, session: null };
  return {
    account,
    session: { account, tokenHash: account.tokenHash, userId: account.userId, csrf: account.csrf, email: account.email, registerAlerts: row.register_alerts === 1 },
  };
}
