// The Resend sender (stubbed fetch, no network) and the daily budget.
import { describe, expect, it } from "vitest";
import { consoleMailer, dailyLimit, FakeMailer, RESEND_ENDPOINT, resendMailer, sendWithBudget, textToHtml } from "../src/shared/mail";
import { createD1 } from "./d1-sqlite.mjs";

const msg = { to: "a@example.com", subject: "Hi", text: "Hello\n\nhttps://app.plainlab.dev/x?a=1&b=2", kind: "password_reset", idempotencyKey: "k1" };

describe("resendMailer", () => {
  it("posts to Resend with the key, a User-Agent and the idempotency key", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const m = resendMailer("re_test", "PlainLab <no-reply@mail.plainlab.dev>", (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
    }) as typeof fetch);
    expect(await m.send(msg)).toEqual({ ok: true, id: "email_1" });
    expect(seen!.url).toBe(RESEND_ENDPOINT);
    const h = seen!.init.headers as Record<string, string>;
    expect(h).toMatchObject({ authorization: "Bearer re_test", "user-agent": "plainlab-app/1.0", "idempotency-key": "k1" });
    expect(JSON.parse(seen!.init.body as string)).toMatchObject({ from: "PlainLab <no-reply@mail.plainlab.dev>", to: ["a@example.com"], subject: "Hi", tags: [{ name: "kind", value: "password_reset" }] });
  });
  it("maps quota errors to capped, rate limits to rate_limited, and never throws", async () => {
    const reply = (status: number, name: string) => resendMailer("k", undefined, (async () => new Response(JSON.stringify({ statusCode: status, name, message: "x" }), { status })) as typeof fetch);
    expect(await reply(429, "daily_quota_exceeded").send(msg)).toEqual({ ok: false, reason: "capped", status: 429 });
    expect(await reply(429, "monthly_quota_exceeded").send(msg)).toEqual({ ok: false, reason: "capped", status: 429 });
    expect(await reply(429, "rate_limit_exceeded").send(msg)).toEqual({ ok: false, reason: "rate_limited", status: 429 });
    expect(await reply(422, "validation_error").send(msg)).toEqual({ ok: false, reason: "error", status: 422 });
    const down = resendMailer("k", undefined, (async () => { throw new Error("network down"); }) as typeof fetch);
    expect(await down.send(msg)).toEqual({ ok: false, reason: "error" });
  });
  it("without a key, prints locally and reports not_configured elsewhere", async () => {
    expect((await consoleMailer(false).send(msg)).ok).toBe(false);
  });
});

describe("sendWithBudget", () => {
  it("stops at the daily limit and gives back failed sends", async () => {
    const db = createD1("apps/app/migrations/rra");
    const mailer = new FakeMailer();
    const now = Date.parse("2027-02-20T23:00:00Z");
    const send = () => sendWithBudget(db, mailer, msg, { now, limit: 3 });
    expect((await send()).ok).toBe(true);
    mailer.next.push({ ok: false, reason: "error", status: 500 });
    expect((await send()).ok).toBe(false);
    expect(db.raw.prepare("SELECT sent FROM mail_daily").get()).toEqual({ sent: 1 });
    expect((await send()).ok).toBe(true);
    expect((await send()).ok).toBe(true);
    expect(await send()).toEqual({ ok: false, reason: "capped" });
    // A new UTC day starts a new budget.
    expect((await sendWithBudget(db, mailer, msg, { now: now + 3600_000, limit: 3 })).ok).toBe(true);
  });
  it("reports Resend's own quota answer as capped", async () => {
    const db = createD1("apps/app/migrations/rra");
    const mailer = new FakeMailer();
    mailer.next.push({ ok: false, reason: "capped", status: 429 });
    expect(await sendWithBudget(db, mailer, msg, { now: Date.parse("2027-02-20T10:00:00Z"), limit: 3 })).toMatchObject({ ok: false, reason: "capped" });
  });
  it("keeps separate budgets for sign-in codes and reminders that add up to Resend's free 100 a day", () => {
    expect([dailyLimit({}, "signin"), dailyLimit({}, "reminder")]).toEqual([40, 20]);
    expect(dailyLimit({}, "signin") + 3 * dailyLimit({}, "reminder")).toBe(100);
    expect([dailyLimit({ SIGNIN_MAIL_DAILY_LIMIT: "80" }, "signin"), dailyLimit({ SIGNIN_MAIL_DAILY_LIMIT: "80" }, "reminder")]).toEqual([80, 20]);
    expect([dailyLimit({ REMINDER_MAIL_DAILY_LIMIT: "-1" }, "reminder"), dailyLimit({ REMINDER_MAIL_DAILY_LIMIT: "x" }, "reminder")]).toEqual([20, 20]);
  });
});

it("textToHtml escapes text and links URLs", () => {
  expect(textToHtml("a <b>\n\nhttps://x.dev/?a=1&b=2")).toContain('<a href="https://x.dev/?a=1&amp;b=2">https://x.dev/?a=1&amp;b=2</a>');
  expect(textToHtml("a <b>")).toContain("a &lt;b&gt;");
});
