// Short-lets reminder emails: a Scottish licence's expiry date and each certificate's expiry or
// next-due date, 90, 30 and 7 days before (the dates the host typed in; nothing is worked out). One
// digest per host, sent to their account email, only while they have reminders on. A licence with a
// renewal submitted gets no expiry reminder. Run daily by workers/reminders.
//
// Plans: during the 14-day trial and on a plan that covers every property, all properties get
// reminders. On the free plan (1 property) or a plan smaller than the host's list, only the first
// properties added (lowest ids) up to the limit get them; the rest stay in the app and the exports.

import { entitlement, SHORTLETS_BILLING, type BillingEnv, type SubscriptionRow } from "../shared/billing";
import { daysBetween, formatShortDate, londonToday, type ISODate } from "../shared/dates";
import { dailyLimit, type MailEnv, type Mailer } from "../shared/mail";
import { LIVE_STATUSES, type PolarEnv } from "../shared/polar";
import { sendDigests, stage, type Digest, type RunSummary } from "../shared/reminders";
import { datesFor, type CertRow, type LicenceRow } from "./status";

export const EXPIRY_THRESHOLDS = [90, 30, 7];
export const DEFAULT_APP_URL = "https://app.plainlab.dev";
export const PRODUCT = "PlainLab Short-lets";

export interface ShortletsReminderEnv extends MailEnv, PolarEnv {
  SHORTLETS_DB: D1Database;
  APP_URL?: string;
  POLAR_PRODUCT_SL_5_MONTHLY?: string;
  POLAR_PRODUCT_SL_5_YEARLY?: string;
  POLAR_PRODUCT_SL_20_MONTHLY?: string;
}

/**
 * How many properties reminder emails cover (null = all). If a host has a live subscription whose
 * product this environment doesn't know (product IDs not set here), they get the largest plan's
 * allowance rather than the free one, so a paying host never loses reminders to a config gap.
 */
export function reminderLimit(env: BillingEnv, trialStartedOn: ISODate, today: ISODate, subs: SubscriptionRow[]): number | null {
  const e = entitlement(SHORTLETS_BILLING, env, trialStartedOn, today, subs);
  if (e.phase === "free" && subs.some((s) => LIVE_STATUSES.has(s.status))) return Math.max(...SHORTLETS_BILLING.plans.map((p) => p.limit));
  return e.limit;
}

/** The ids of the properties reminders cover: the first `limit` by id (all when limit is null). */
export function coveredIds(ids: number[], limit: number | null): Set<number> {
  const sorted = [...ids].sort((a, b) => a - b);
  return new Set(limit === null ? sorted : sorted.slice(0, limit));
}

interface UserRow { id: number; email: string; unsubscribe_token: string | null; trial_started_on: string | null; created_at: string }
interface PropRow { id: number; user_id: number; name: string }
type LicRow = LicenceRow & { property_id: number };
type CertRowP = CertRow & { property_id: number };
type SubRow = SubscriptionRow & { account_id: number };

const left = (days: number) => (days === 0 ? "that's today" : `${days} day${days === 1 ? "" : "s"} left`);

export async function shortletsDigests(db: D1Database, env: BillingEnv, today: ISODate): Promise<Digest[]> {
  const on = "JOIN users u ON u.id = x.user_id AND u.reminders = 1";
  const [users, props, lics, certs, subs] = await db.batch([
    db.prepare("SELECT id, email, unsubscribe_token, trial_started_on, created_at FROM users WHERE reminders = 1 ORDER BY id"),
    db.prepare(`SELECT x.id, x.user_id, x.name FROM properties x ${on} ORDER BY x.user_id, x.id`),
    db.prepare(`SELECT x.property_id, x.status, x.licence_number, x.issue_date, x.expiry_date, x.renewal_submitted_on FROM licences x ${on}`),
    db.prepare(`SELECT x.property_id, x.kind, x.due_date, x.note FROM certificates x ${on}`),
    db.prepare(
      "SELECT s.account_id, s.id, s.customer_id, s.product_id, s.status, s.current_period_end, s.cancel_at_period_end FROM subscriptions s JOIN users u ON u.id = s.account_id AND u.reminders = 1 ORDER BY s.modified_at DESC",
    ),
  ]);
  const licences = new Map((lics.results as LicRow[]).map((l) => [l.property_id, l]));
  const certsBy = new Map<number, CertRowP[]>();
  for (const c of certs.results as CertRowP[]) certsBy.set(c.property_id, [...(certsBy.get(c.property_id) ?? []), c]);
  const propsBy = new Map<number, PropRow[]>();
  for (const p of props.results as PropRow[]) propsBy.set(p.user_id, [...(propsBy.get(p.user_id) ?? []), p]);
  const subsBy = new Map<number, SubRow[]>();
  for (const s of subs.results as SubRow[]) subsBy.set(s.account_id, [...(subsBy.get(s.account_id) ?? []), s]);

  const digests: Digest[] = [];
  for (const u of users.results as UserRow[]) {
    const list = propsBy.get(u.id) ?? [];
    if (!list.length || !u.unsubscribe_token) continue;
    const limit = reminderLimit(env, u.trial_started_on ?? u.created_at.slice(0, 10), today, subsBy.get(u.id) ?? []);
    const covered = coveredIds(list.map((p) => p.id), limit);
    const d: Digest = { accountId: u.id, email: u.email, unsubscribeToken: u.unsubscribe_token, items: [] };
    for (const p of list) {
      if (!covered.has(p.id)) continue;
      const licence = licences.get(p.id) ?? null;
      for (const item of datesFor({ id: p.id, name: p.name, licence, certificates: certsBy.get(p.id) ?? [] })) {
        // A renewal already submitted (or an exemption) needs no expiry reminder.
        if (item.item === "licence" && (licence?.status === "renewal" || licence?.status === "exemption")) continue;
        const days = daysBetween(today, item.date);
        const t = stage(days, EXPIRY_THRESHOLDS);
        if (t === null) continue;
        const what = item.item === "licence" ? "licence expires" : `${item.what} due`;
        d.items.push({ key: `${item.item}:${p.id}:${item.date}:${t}`, line: `${p.name}: ${what} ${formatShortDate(item.date)} (${left(days)}).` });
      }
    }
    if (d.items.length) digests.push(d);
  }
  return digests;
}

export async function runShortletsReminders(env: ShortletsReminderEnv, mailer: Mailer, now: number): Promise<RunSummary> {
  const today = londonToday(now);
  const base = env.APP_URL || DEFAULT_APP_URL;
  return sendDigests(env.SHORTLETS_DB, mailer, await shortletsDigests(env.SHORTLETS_DB, env, today), {
    now,
    day: today,
    limit: dailyLimit(env, "reminder"),
    product: PRODUCT,
    intro: (n) => `${n === 1 ? "This date" : "These dates"} you entered ${n === 1 ? "is" : "are"} coming up. Check ${n === 1 ? "it" : "them"} against your licence, certificates and your council's own page:`,
    appLink: `${base}/short-lets/#/dashboard`,
    unsubscribePage: (t) => `${base}/short-lets/#/unsubscribe/${t}`,
    unsubscribeApi: (t) => `${base}/short-lets/api/unsubscribe?t=${t}`,
  });
}
