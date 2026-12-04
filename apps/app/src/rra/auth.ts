// Who is signed in, for the RRA app. Sign-in itself belongs to the shared PlainLab account
// (src/accounts): this reads the account session, then the agency of the person with that account id.
// An account that hasn't pressed "Start" for this app yet has no row here (started: false).

import { readSession, type AccountSession } from "../accounts/session";

export interface Session {
  account: AccountSession;
  tokenHash: string;
  userId: number;
  agencyId: number;
  csrf: string;
  email: string;
  agencyName: string;
  chaserEmail: string | null;
}

export async function getSession(accounts: D1Database, db: D1Database, request: Request, now: number): Promise<{ account: AccountSession | null; session: Session | null }> {
  const account = await readSession(accounts, request, now);
  if (!account) return { account: null, session: null };
  const row = await db
    .prepare("SELECT u.agency_id, a.name AS agency_name, a.chaser_email FROM users u JOIN agencies a ON a.id = u.agency_id WHERE u.id = ?")
    .bind(account.userId)
    .first<{ agency_id: number; agency_name: string; chaser_email: string | null }>();
  if (!row) return { account, session: null };
  return {
    account,
    session: {
      account,
      tokenHash: account.tokenHash,
      userId: account.userId,
      agencyId: Number(row.agency_id),
      csrf: account.csrf,
      email: account.email,
      agencyName: row.agency_name,
      chaserEmail: row.chaser_email,
    },
  };
}
