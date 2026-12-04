// Reminder emails, shared by the apps and run once a day by the scheduled Worker in
// workers/reminders (Pages Functions can't run on a schedule). Each app works out what is due; this
// file sends one digest per account and makes the run safe to repeat:
//
//   1. Claim each item in `reminder_log` (INSERT OR IGNORE on its key, state "pending"). An item
//      already logged was sent before, or is being sent by an overlapping run, and is skipped.
//   2. Send the digest with a Resend Idempotency-Key, so a retry within 24 hours isn't delivered twice.
//   3. Mark the claims "sent". If the send fails (or the day's mail budget is used up), the claims are
//      removed so tomorrow's run tries again. A claim left "pending" by a crashed run is freed after an hour.

import { sha256Hex } from "./crypto";
import { sendWithBudget, textToHtml, type Mailer } from "./mail";

export interface ReminderItem {
  /** Unique per reminder, e.g. `win:<property>:<closes>:<days>`; logged so it is sent once. */
  key: string;
  line: string;
}

export interface Digest {
  accountId: number;
  email: string;
  unsubscribeToken: string;
  items: ReminderItem[];
}

export interface DigestOptions {
  now: number;
  day: string;
  limit: number;
  product: string;
  /** Opening paragraph, e.g. "These registration windows close soon:". */
  intro: (count: number) => string;
  /** Where to see everything, e.g. https://app.plainlab.dev/rra/board */
  appLink: string;
  /** Page that turns reminders off, given the account's token. */
  unsubscribePage: (token: string) => string;
  /** One-click (RFC 8058) unsubscribe endpoint for the List-Unsubscribe header. */
  unsubscribeApi: (token: string) => string;
  /** Optional closing paragraph, before the link to see everything. */
  outro?: string;
}

export interface RunSummary {
  accounts: number;
  sent: number;
  skipped: number;
  failed: number;
  capped: boolean;
}

const STALE_CLAIM_MS = 60 * 60 * 1000;

/** The thresholds an item has passed: the smallest T with daysLeft <= T, or null when none apply yet. */
export function stage(daysLeft: number, thresholds: number[]): number | null {
  if (daysLeft < 0) return null;
  const passed = thresholds.filter((t) => daysLeft <= t);
  return passed.length ? Math.min(...passed) : null;
}

export async function sendDigests(db: D1Database, mailer: Mailer, digests: Digest[], o: DigestOptions): Promise<RunSummary> {
  const summary: RunSummary = { accounts: 0, sent: 0, skipped: 0, failed: 0, capped: false };
  await db.prepare("DELETE FROM reminder_log WHERE state = 'pending' AND sent_at < ?").bind(o.now - STALE_CLAIM_MS).run();
  for (const d of digests) {
    if (!d.items.length) continue;
    summary.accounts++;
    if (summary.capped) {
      summary.skipped++;
      continue;
    }
    const claims = await db.batch(
      d.items.map((i) => db.prepare("INSERT OR IGNORE INTO reminder_log (key, account_id, state, sent_at) VALUES (?, ?, 'pending', ?) RETURNING key").bind(i.key, d.accountId, o.now)),
    );
    const claimed = new Set(claims.flatMap((r) => (r.results as { key: string }[]).map((x) => x.key)));
    const items = d.items.filter((i) => claimed.has(i.key));
    if (!items.length) {
      summary.skipped++;
      continue;
    }
    const keys = items.map((i) => i.key);
    const marks = (sql: string) => db.batch(keys.map((k) => db.prepare(sql).bind(k)));
    const text = [
      o.intro(items.length),
      items.map((i) => `- ${i.line}`).join("\n"),
      ...(o.outro ? [o.outro] : []),
      `See everything in ${o.product}: ${o.appLink}`,
      `You get these because reminders are on for your account. Turn them off: ${o.unsubscribePage(d.unsubscribeToken)}`,
      "PlainLab",
    ].join("\n\n");
    const result = await sendWithBudget(
      db,
      mailer,
      {
        to: d.email,
        subject: `${o.product}: ${items.length} reminder${items.length === 1 ? "" : "s"}`,
        text,
        html: textToHtml(text),
        headers: { "List-Unsubscribe": `<${o.unsubscribeApi(d.unsubscribeToken)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        idempotencyKey: `reminder:${o.product}:${d.accountId}:${o.day}:${(await sha256Hex(keys.join("|"))).slice(0, 32)}`,
        kind: "reminder",
      },
      { now: o.now, limit: o.limit, priority: "reminder" },
    );
    if (result.ok) {
      await marks("UPDATE reminder_log SET state = 'sent' WHERE key = ?");
      summary.sent++;
    } else {
      await marks("DELETE FROM reminder_log WHERE key = ? AND state = 'pending'");
      summary.failed++;
      if (result.reason === "capped") summary.capped = true;
    }
  }
  return summary;
}
