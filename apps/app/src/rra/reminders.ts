// RRA reminder emails: registration windows closing, 30, 7 and 1 days before the region's last day,
// for active properties that are let (or becoming let) and not yet registered. One digest per agency,
// sent to its account email, only while the agency has reminders on. Run daily by workers/reminders.

import { computeBoard, type PropertyRow } from "./board";
import { formatShortDate, londonToday, type ISODate } from "../shared/dates";
import { dailyLimit, type MailEnv, type Mailer } from "../shared/mail";
import { sendDigests, stage, type Digest, type RunSummary } from "../shared/reminders";

export const WINDOW_THRESHOLDS = [30, 7, 1];
export const DEFAULT_APP_URL = "https://app.plainlab.dev";

export interface RraReminderEnv extends MailEnv {
  RRA_DB: D1Database;
  APP_URL?: string;
}

type Row = PropertyRow & { agency_id: number; owner_email: string; unsubscribe_token: string };

export async function rraDigests(db: D1Database, today: ISODate): Promise<Digest[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.agency_id, p.landlord_id, l.name AS landlord_name, l.email AS landlord_email, p.address, p.postcode, p.council, p.region,
              p.let_status, p.status, p.registered_on, p.record_completed_on, p.property_number, p.notes,
              a.unsubscribe_token, (SELECT u.email FROM users u WHERE u.agency_id = a.id ORDER BY u.id LIMIT 1) AS owner_email
       FROM properties p JOIN agencies a ON a.id = p.agency_id JOIN landlords l ON l.id = p.landlord_id AND l.agency_id = p.agency_id
       WHERE a.reminders = 1 AND p.archived_at IS NULL AND p.let_status != 'not_let' ORDER BY p.agency_id, p.id`,
    )
    .all<Row>();
  const byAgency = new Map<number, Digest>();
  for (const r of computeBoard(results, today) as (ReturnType<typeof computeBoard>[number] & Row)[]) {
    if (r.registered || r.window_closes === null || r.window_days_left === null || !r.owner_email) continue;
    const t = stage(r.window_days_left, WINDOW_THRESHOLDS);
    if (t === null) continue;
    const left = r.window_days_left === 0 ? "today is the last day" : `${r.window_days_left} day${r.window_days_left === 1 ? "" : "s"} left`;
    const d = byAgency.get(r.agency_id) ?? { accountId: r.agency_id, email: r.owner_email, unsubscribeToken: r.unsubscribe_token, items: [] };
    d.items.push({ key: `win:${r.id}:${r.window_closes}:${t}`, line: `${r.address}, ${r.postcode} (${r.landlord_name}): the ${r.region} window closes ${formatShortDate(r.window_closes)}, ${left}.` });
    byAgency.set(r.agency_id, d);
  }
  return [...byAgency.values()];
}

export async function runRraReminders(env: RraReminderEnv, mailer: Mailer, now: number): Promise<RunSummary> {
  const today = londonToday(now);
  const base = env.APP_URL || DEFAULT_APP_URL;
  return sendDigests(env.RRA_DB, mailer, await rraDigests(env.RRA_DB, today), {
    now,
    day: today,
    limit: dailyLimit(env, "reminder"),
    product: "RRA Register Tracker",
    intro: (n) => `${n === 1 ? "This property's" : "These properties'"} registration window${n === 1 ? " closes" : "s close"} soon and ${n === 1 ? "isn't" : "aren't"} marked as registered yet:`,
    appLink: `${base}/rra/chase`,
    unsubscribePage: (t) => `${base}/rra/unsubscribe?t=${t}`,
    unsubscribeApi: (t) => `${base}/rra/api/unsubscribe?t=${t}`,
  });
}
