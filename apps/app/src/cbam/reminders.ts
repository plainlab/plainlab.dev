// CBAM Records reminder email: on the 1st of each month (UK date), one email per account with
// reminders on, giving that month's check worked out from the account's log. Run by the daily
// scheduled Worker (workers/reminders), which does nothing here on other days. Each month's email is
// claimed in reminder_log under cbam:<account>:<YYYY-MM> before it is sent, so a repeated run never
// sends it twice (shared/reminders.ts). Accounts in the 45-day free period or with a live plan only.
//
// Wording: "Based on what you entered…" and "General information, not tax advice." Never a liability
// or first-return date.

import type { BillingEnv, SubscriptionRow } from "../shared/billing";
import { formatShortDate, londonToday, type ISODate } from "../shared/dates";
import { dailyLimit, type MailEnv, type Mailer } from "../shared/mail";
import type { PolarEnv } from "../shared/polar";
import { sendDigests, type Digest, type RunSummary } from "../shared/reminders";
import { money, result, toRow, type DbRow } from "./engine";
import { vaultPlan } from "./plan";

export const PRODUCT = "CBAM Records";
export const DEFAULT_APP_URL = "https://app.plainlab.dev";
export const NOT_ADVICE = "General information, not tax advice.";

export interface CbamReminderEnv extends MailEnv, PolarEnv {
  CBAM_DB: D1Database;
  APP_URL?: string;
  POLAR_PRODUCT_CBAM_MONTHLY?: string;
}

/** The one line of a month's email, from the account's log as of `today` (a 1st of the month). */
export function monthLine(rows: DbRow[], today: ISODate): string {
  if (!rows.length) return "Your import log is empty. Add this month's imports to keep your monthly check up to date.";
  const r = result(rows.map(toRow), today);
  if (r.beforeStart || !r.check) return `Based on what you entered, there's no monthly check yet: the first one is on 1 January 2027. Your log has ${rows.length} import${rows.length === 1 ? "" : "s"}.`;
  const reached = r.check.reached ? `${money(r.check.totalPence)}, £50,000 or more` : `${money(r.check.totalPence)}, below £50,000`;
  return `Monthly check for ${formatShortDate(r.check.checkDate)}: based on what you entered, your rolling 12-month total is ${reached}.` +
    (r.first ? ` ${r.sentence}` : "");
}

interface UserRow { id: number; email: string; unsubscribe_token: string; trial_started_on: string }
type SubRow = SubscriptionRow & { account_id: number };
type LogRow = DbRow & { user_id: number };

export async function cbamDigests(db: D1Database, env: BillingEnv, today: ISODate): Promise<Digest[]> {
  if (!today.endsWith("-01")) return [];
  const on = "JOIN users u ON u.id = x.user_id AND u.reminders = 1";
  const [users, rows, subs] = await db.batch([
    db.prepare("SELECT id, email, unsubscribe_token, trial_started_on FROM users WHERE reminders = 1 ORDER BY id"),
    db.prepare(`SELECT x.user_id, x.id, x.date, x.code, x.description, x.value_pence, x.kg, x.origin, x.procedure, x.notes FROM import_rows x ${on}`),
    db.prepare("SELECT s.account_id, s.id, s.customer_id, s.product_id, s.status, s.current_period_end, s.cancel_at_period_end FROM subscriptions s JOIN users u ON u.id = s.account_id AND u.reminders = 1"),
  ]);
  const rowsBy = new Map<number, LogRow[]>();
  for (const r of rows.results as LogRow[]) rowsBy.set(r.user_id, [...(rowsBy.get(r.user_id) ?? []), r]);
  const subsBy = new Map<number, SubRow[]>();
  for (const s of subs.results as SubRow[]) subsBy.set(s.account_id, [...(subsBy.get(s.account_id) ?? []), s]);

  const digests: Digest[] = [];
  for (const u of users.results as UserRow[]) {
    if (!vaultPlan(env, u.trial_started_on, today, subsBy.get(u.id) ?? []).can_write) continue;
    digests.push({
      accountId: u.id, email: u.email, unsubscribeToken: u.unsubscribe_token,
      items: [{ key: `cbam:${u.id}:${today.slice(0, 7)}`, line: monthLine(rowsBy.get(u.id) ?? [], today) }],
    });
  }
  return digests;
}

export async function runCbamReminders(env: CbamReminderEnv, mailer: Mailer, now: number): Promise<RunSummary> {
  const today = londonToday(now);
  const base = env.APP_URL || DEFAULT_APP_URL;
  return sendDigests(env.CBAM_DB, mailer, await cbamDigests(env.CBAM_DB, env, today), {
    now,
    day: today,
    limit: dailyLimit(env, "reminder"),
    product: `PlainLab ${PRODUCT}`,
    intro: () => "It's the 1st of the month, the day for your monthly CBAM check. From the import log in CBAM Records:",
    outro: `Add any imports that are missing, then record this month's check in CBAM Records to keep it on file. ${NOT_ADVICE}`,
    appLink: `${base}/cbam/#/log`,
    unsubscribePage: (t) => `${base}/cbam/#/unsubscribe/${t}`,
    unsubscribeApi: (t) => `${base}/cbam/api/unsubscribe?t=${t}`,
  });
}
