// What the launcher shows for each app: started or not, and the plan (trial day N, free, paid).

import { daysBetween, type ISODate } from "../shared/dates";
import { TRIAL_DAYS, type BillingApp, type Entitlement } from "../shared/billing";

export type AppId = "rra" | "short-lets" | "cbam";

export interface AppStatus {
  id: AppId;
  started: boolean;
  /** Where "Open" goes. */
  path: string;
  phase?: Entitlement["phase"];
  /** Day N of the trial (1 on the first day). */
  trial_day?: number;
  trial_days?: number;
  trial_ends_on?: ISODate;
  plan?: string | null;
}

export function appStatus(app: BillingApp, path: string, e: Entitlement | null, today: ISODate): AppStatus {
  if (!e) return { id: app.app, started: false, path };
  const days = app.trialDays ?? TRIAL_DAYS;
  return {
    id: app.app,
    started: true,
    path,
    phase: e.phase,
    trial_day: Math.min(days, Math.max(1, daysBetween(e.trial_started_on, today) + 1)),
    trial_days: days,
    trial_ends_on: e.trial_ends_on,
    plan: e.plan?.name ?? null,
  };
}
