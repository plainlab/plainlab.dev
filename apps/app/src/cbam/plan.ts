// The CBAM Records paywall (projects/cbam/mvp-spec.md, "Paywall rule", and Orion's launch brief):
//
// - Every feature is free for 45 days from vault sign-up, with the note "You're on the free plan:
//   N days left". Nothing is blocked before the line.
// - After that the log and the saved checks stay readable and exportable, and deleting rows or the
//   whole log still works. Adding or editing rows, saving a new check and the monthly reminder email
//   need the £19/month plan (Polar).
//
// The API enforces it (writeRequired, a 402 with the plan and its checkout); the page only shows it.

import { addDays, formatShortDate, type ISODate } from "../shared/dates";
import { CBAM_BILLING, entitlement, formatPrice, planList, type BillingEnv, type Entitlement, type SubscriptionRow } from "../shared/billing";
import { fail } from "../shared/http";
import { LIVE_STATUSES } from "../shared/polar";

export const PLAN = CBAM_BILLING.plans[0];
export const PRICE = formatPrice(PLAN);

export interface VaultPlan {
  entitlement: Entitlement;
  /** True during the 45 free days and on a live plan. */
  can_write: boolean;
  note: string | null;
}

/**
 * The account's plan today. This database only ever holds CBAM Records subscriptions (the webhook
 * ignores other apps'), so a live subscription unlocks writing even when this environment doesn't
 * know the product ID: a paying customer never loses access to a config gap.
 */
export function vaultPlan(env: BillingEnv, trialStartedOn: ISODate, today: ISODate, subs: SubscriptionRow[]): VaultPlan {
  const e = entitlement(CBAM_BILLING, env, trialStartedOn, today, subs);
  const can_write = e.phase !== "free" || subs.some((s) => LIVE_STATUSES.has(s.status));
  return { entitlement: e, can_write, note: planNote(e, can_write) };
}

export function planNote(e: Entitlement, canWrite: boolean): string | null {
  if (e.phase === "paid" || (e.phase === "free" && canWrite)) return null;
  const n = e.trial_days_left;
  if (e.phase === "trial")
    return `You're on the free plan: ${n} day${n === 1 ? "" : "s"} left. Every feature is unlocked until the end of ${formatShortDate(addDays(e.trial_ends_on, -1))}. After that your log and saved checks stay readable and exportable, and changing the log, saving new checks and the monthly reminder need the ${PRICE} plan.`;
  return `Your 45 free days ended on ${formatShortDate(addDays(e.trial_ends_on, -1))}. Your log and saved checks stay readable and exportable. To change the log, save new checks or get the monthly reminder, choose the ${PRICE} plan.`;
}

export function planBody(env: BillingEnv, p: VaultPlan) {
  return { entitlement: p.entitlement, can_write: p.can_write, note: p.note, plans: planList(CBAM_BILLING, env) };
}

/** The answer to a write after the line without a plan: 402 with the plan, so the page can offer checkout. */
export function writeRequired(env: BillingEnv, p: VaultPlan, what: string): Response {
  return fail(402, "plan_required", {
    message: `${what} needs the ${PRICE} plan. Your log and saved checks stay readable and exportable.`,
    billing: planBody(env, p),
  });
}
