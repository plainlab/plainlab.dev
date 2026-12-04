// Outgoing email: a small Mailer interface, a fake that records messages (tests and local dev), and
// a sender that calls Resend's HTTP API with fetch (https://resend.com/docs/api-reference/emails/send-email).
//
// Sending never throws and never blocks the request that asked for it: a failure is logged (without
// the recipient or any link) and reported as { ok: false }. Sign-in codes and each app's reminders
// keep separate daily budgets in D1 (see dailyLimit), so we stop calling Resend before its daily cap
// and reminders can't use up the sends that sign-in needs.

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Extra headers, e.g. List-Unsubscribe. */
  headers?: Record<string, string>;
  /** Resend keeps this for 24 hours, so a retried send with the same key isn't delivered twice. */
  idempotencyKey?: string;
  /** Short label for logs and Resend tags: "signin_code", "reminder". */
  kind: string;
}

export type SendResult =
  | { ok: true; id?: string }
  | { ok: false; reason: "not_configured" | "capped" | "rate_limited" | "error"; status?: number };

export interface Mailer {
  send(message: MailMessage): Promise<SendResult>;
}

/** Records every message instead of sending it. `next` makes the following sends fail, for tests. */
export class FakeMailer implements Mailer {
  sent: MailMessage[] = [];
  next: SendResult[] = [];
  async send(message: MailMessage): Promise<SendResult> {
    const result = this.next.shift() ?? { ok: true, id: `fake-${this.sent.length + 1}` };
    if (result.ok) this.sent.push(message);
    return result;
  }
}

export const RESEND_ENDPOINT = "https://api.resend.com/emails";
export const DEFAULT_FROM = "PlainLab <no-reply@mail.plainlab.dev>";
const USER_AGENT = "plainlab-app/1.0";

/** Sends through Resend. The API key comes from the RESEND_API_KEY secret and is never logged. */
export function resendMailer(apiKey: string, from = DEFAULT_FROM, fetcher: typeof fetch = (...a) => fetch(...a)): Mailer {
  return {
    async send(m) {
      const headers: Record<string, string> = {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        // Resend answers 403 to requests without a User-Agent.
        "user-agent": USER_AGENT,
      };
      if (m.idempotencyKey) headers["idempotency-key"] = m.idempotencyKey.slice(0, 256);
      const body = { from, to: [m.to], subject: m.subject, text: m.text, html: m.html, headers: m.headers, tags: [{ name: "kind", value: m.kind }] };
      let res: Response;
      try {
        res = await fetcher(RESEND_ENDPOINT, { method: "POST", headers, body: JSON.stringify(body) });
      } catch (e) {
        console.error("mail send failed", { kind: m.kind, error: String(e).slice(0, 200) });
        return { ok: false, reason: "error" };
      }
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { id?: string };
        return { ok: true, id: data.id };
      }
      const text = await res.text().catch(() => "");
      const name = /"name"\s*:\s*"([a-z_]+)"/.exec(text)?.[1] ?? "";
      console.error("mail send failed", { kind: m.kind, status: res.status, name });
      // daily_quota_exceeded / monthly_quota_exceeded: stop for the day. rate_limit_exceeded: try later.
      if (res.status === 429) return { ok: false, reason: /quota/.test(name) ? "capped" : "rate_limited", status: 429 };
      return { ok: false, reason: "error", status: res.status };
    },
  };
}

/**
 * Used when RESEND_API_KEY isn't set. On localhost it prints the message to the console so a
 * developer can follow a reset link; anywhere else it only logs that mail isn't configured.
 */
export function consoleMailer(local: boolean): Mailer {
  return {
    async send(m) {
      if (local) console.log(`[mail:${m.kind}] to ${m.to}: ${m.subject}\n${m.text}`);
      else console.warn("mail not configured: RESEND_API_KEY is not set", { kind: m.kind });
      return local ? { ok: true, id: "console" } : { ok: false, reason: "not_configured" };
    },
  };
}

export interface MailEnv {
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  /** Sign-in codes per UTC day (accounts database). Default 40. */
  SIGNIN_MAIL_DAILY_LIMIT?: string;
  /** Reminder emails per UTC day for each app's database. Default 20. */
  REMINDER_MAIL_DAILY_LIMIT?: string;
}

export function mailerFromEnv(env: MailEnv, local: boolean): Mailer {
  return env.RESEND_API_KEY ? resendMailer(env.RESEND_API_KEY, env.MAIL_FROM || DEFAULT_FROM) : consoleMailer(local);
}

/**
 * Two separate budgets (QA 2026-12-04 M2), so reminders can never use up the sends that sign-in needs:
 * sign-in codes count in the accounts database, reminders in each app's own database. The defaults
 * add up to Resend's free plan, 100 a day: 40 for sign-in codes and 20 for each app's reminders.
 */
export const DEFAULT_DAILY_LIMITS = { signin: 40, reminder: 20 } as const;
export type MailBudget = keyof typeof DEFAULT_DAILY_LIMITS;

export function dailyLimit(env: MailEnv, budget: MailBudget): number {
  const n = Number(budget === "signin" ? env.SIGNIN_MAIL_DAILY_LIMIT : env.REMINDER_MAIL_DAILY_LIMIT);
  return Number.isInteger(n) && n > 0 && n <= 100_000 ? n : DEFAULT_DAILY_LIMITS[budget];
}

/** Resend's daily quota resets at midnight UTC, so the budget is per UTC day. */
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

/**
 * Takes one send from today's budget in this database (atomically), sends, and gives the slot back
 * if the send failed. A quota answer from Resend marks the day as capped, so later sends that day
 * skip the call; both come back as { reason: "capped" }. Never throws.
 */
export async function sendWithBudget(
  db: D1Database,
  mailer: Mailer,
  message: MailMessage,
  opts: { now: number; limit: number },
): Promise<SendResult> {
  const day = utcDay(opts.now);
  const cap = opts.limit;
  try {
    const slot = await db
      .prepare(
        `INSERT INTO mail_daily (day, sent, capped) SELECT ?, 1, 0 WHERE ? > 0
         ON CONFLICT (day) DO UPDATE SET sent = sent + 1 WHERE capped = 0 AND sent < ? RETURNING sent`,
      )
      .bind(day, cap, cap)
      .first<{ sent: number }>();
    if (!slot) {
      console.warn("mail skipped: daily budget used", { kind: message.kind, day });
      return { ok: false, reason: "capped" };
    }
    const result = await mailer.send(message);
    if (!result.ok) {
      await db.prepare("UPDATE mail_daily SET sent = MAX(sent - 1, 0), capped = MAX(capped, ?) WHERE day = ?").bind(result.reason === "capped" ? 1 : 0, day).run();
    }
    return result;
  } catch (e) {
    console.error("mail send failed", { kind: message.kind, error: String(e).slice(0, 200) });
    return { ok: false, reason: "error" };
  }
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A plain, single-column HTML version of a text email: paragraphs, with bare URLs made into links. */
export function textToHtml(text: string): string {
  const paras = text.trim().split(/\n{2,}/).map((p) =>
    `<p style="margin:0 0 16px">${escapeHtml(p).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, "<br>")}</p>`,
  );
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a;max-width:560px">${paras.join("")}</div>`;
}
