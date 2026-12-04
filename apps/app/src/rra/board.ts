// The board: one row per property with its region window, days left, 28-day clock, landlord renewal
// date, fee estimate and chase reasons. Pure functions of the stored rows and "today".
//
// Facts used (GOV.UK landlord guidance, published 29 Oct 2026 —
// https://www.gov.uk/guidance/register-your-rental-property-service-guidance-for-landlords):
//   Windows: "Table: region registration periods (Region | Start date | End date (before midnight))".
//   28 days: "As a landlord you are responsible for ensuring that the property record is completed
//   within 28 days of registering it"; "If you do not provide outstanding information within 28 days,
//   your property registration may be deactivated."
//   Renewal: "Your renewal date for all properties that you register will be 1 year from when you
//   registered your first property."
// The app shows dates and the statuses the agent entered; it never says a landlord is (non-)compliant.

import { addYears, daysBetween, formatLongDate, type ISODate } from "./dates";
import { FEE_SOURCE_URL, formatPounds, proRatedFee } from "./fee";
import { regionWindow } from "./regions";
import { recordDueDate, statusRank, STATUS_LABELS, type LetStatus, type Status } from "./validate";

export interface PropertyRow {
  id: number;
  landlord_id: number;
  landlord_name: string;
  landlord_email: string;
  address: string;
  postcode: string;
  council: string;
  region: string;
  let_status: LetStatus;
  status: Status;
  registered_on: ISODate | null;
  record_completed_on: ISODate | null;
  property_number: string | null;
  notes: string | null;
}

export type WindowState = "not_open" | "open" | "closed";
export type ClockState = "none" | "running" | "overdue" | "done";
export type ChaseReason = "window_closing" | "window_closed" | "record_due";

export interface BoardRow extends PropertyRow {
  window_opens: ISODate | null;
  window_closes: ISODate | null;
  window_state: WindowState | null;
  /** Days from today to the window's last day (0 = today is the last day; negative = closed). */
  window_days_left: number | null;
  /** Property registered (or later) */
  registered: boolean;
  record_due: ISODate | null;
  record_days_left: number | null;
  clock: ClockState;
  /** One year from this landlord's first property registration; null until one is registered. */
  renewal_date: ISODate | null;
  /** GOV.UK formula, using the registration date, or today when not registered yet. */
  fee_estimate_pence: number;
  fee_basis: "registered" | "if_registered_today";
  chase: ChaseReason[];
}

export const CHASE_WINDOW_DAYS = 30;
export const CHASE_RECORD_DAYS = 7;

/** Earliest registration date per landlord (the anchor for their shared renewal date). */
export function firstRegistrations(rows: PropertyRow[]): Map<number, ISODate> {
  const out = new Map<number, ISODate>();
  for (const r of rows) {
    if (!r.registered_on) continue;
    const prev = out.get(r.landlord_id);
    if (!prev || r.registered_on < prev) out.set(r.landlord_id, r.registered_on);
  }
  return out;
}

export function computeBoard(rows: PropertyRow[], today: ISODate): BoardRow[] {
  const firsts = firstRegistrations(rows);
  return rows.map((r) => {
    const w = regionWindow(r.region);
    const registered = statusRank(r.status) >= statusRank("property_registered") && !!r.registered_on;
    const window_days_left = w ? daysBetween(today, w.closes) : null;
    const window_state: WindowState | null = !w ? null : today < w.opens ? "not_open" : today > w.closes ? "closed" : "open";

    let clock: ClockState = "none";
    let record_due: ISODate | null = null;
    let record_days_left: number | null = null;
    if (registered && r.registered_on) {
      record_due = recordDueDate(r.registered_on);
      if (r.status === "record_complete") clock = "done";
      else {
        record_days_left = daysBetween(today, record_due);
        clock = record_days_left < 0 ? "overdue" : "running";
      }
    }

    const first = firsts.get(r.landlord_id) ?? null;
    const feeDate = registered && r.registered_on ? r.registered_on : today;
    const fee = proRatedFee(feeDate, first ?? feeDate);

    const chase: ChaseReason[] = [];
    // During rollout only properties that are let or becoming let must be registered (GOV.UK), so
    // "not let" properties are never chased.
    if (!registered && r.let_status !== "not_let" && window_days_left !== null) {
      if (window_days_left < 0) chase.push("window_closed");
      else if (window_days_left <= CHASE_WINDOW_DAYS) chase.push("window_closing");
    }
    if (record_days_left !== null && record_days_left < CHASE_RECORD_DAYS) chase.push("record_due");

    return {
      ...r,
      window_opens: w?.opens ?? null,
      window_closes: w?.closes ?? null,
      window_state,
      window_days_left,
      registered,
      record_due,
      record_days_left,
      clock,
      renewal_date: first ? addYears(first, 1) : null,
      fee_estimate_pence: fee.pence,
      fee_basis: registered ? "registered" : "if_registered_today",
      chase,
    };
  });
}

export interface BoardFilter {
  region?: string;
  status?: Status;
  /** Not registered and the window closes in 0–30 days. */
  due30?: boolean;
  /** Registered, record not complete, and past the 28-day date. */
  overdue28?: boolean;
}

export function filterBoard(rows: BoardRow[], f: BoardFilter): BoardRow[] {
  return rows.filter(
    (r) =>
      (!f.region || r.region === f.region) &&
      (!f.status || r.status === f.status) &&
      (!f.due30 || (!r.registered && r.window_days_left !== null && r.window_days_left >= 0 && r.window_days_left <= CHASE_WINDOW_DAYS)) &&
      (!f.overdue28 || r.clock === "overdue"),
  );
}

export const SORT_KEYS = ["window_closes", "window_days_left", "record_days_left", "region", "status", "landlord_name", "address", "renewal_date", "fee_estimate_pence"] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export const isSortKey = (v: unknown): v is SortKey => typeof v === "string" && (SORT_KEYS as readonly string[]).includes(v);

/** Stable sort; empty values always go last. */
export function sortBoard(rows: BoardRow[], key: SortKey = "window_closes", dir: "asc" | "desc" = "asc"): BoardRow[] {
  const val = (r: BoardRow): string | number | null => (key === "status" ? statusRank(r.status) : r[key]);
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const x = val(a.r), y = val(b.r);
      if (x === null || y === null) return x === y ? a.i - b.i : x === null ? 1 : -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en-GB");
      return (dir === "asc" ? c : -c) || a.i - b.i;
    })
    .map(({ r }) => r);
}

export const totalFeePence = (rows: BoardRow[]) => rows.reduce((n, r) => n + r.fee_estimate_pence, 0);

export interface ChaseRow extends BoardRow {
  message: string;
}

/** Window rows first (closest deadline first), then 28-day clocks (least time first). */
export function chaseList(rows: BoardRow[], agencyName: string): ChaseRow[] {
  const urgency = (r: BoardRow) => Math.min(r.chase.includes("record_due") ? (r.record_days_left ?? 0) : Infinity, r.chase.some((c) => c !== "record_due") ? (r.window_days_left ?? 0) : Infinity);
  return rows
    .filter((r) => r.chase.length)
    .sort((a, b) => urgency(a) - urgency(b) || a.id - b.id)
    .map((r) => ({ ...r, message: chaserMessage(r, agencyName) }));
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** A ready-to-copy message to the landlord. Never sent by the app. */
export function chaserMessage(r: BoardRow, agencyName: string): string {
  const firstName = r.landlord_name.split(/\s+/)[0] || r.landlord_name;
  const lines = [`Hi ${firstName},`, ""];
  const where = `${r.address}, ${r.postcode}`;
  if (r.chase.includes("window_closing") && r.window_closes && r.window_days_left !== null) {
    const left = r.window_days_left === 0 ? "today is the last day" : `${days(r.window_days_left)} left`;
    lines.push(
      `${where} is in the ${r.region} registration period for the Register your rental property service, which ends on ${formatLongDate(r.window_closes)} (${left}).`,
      `Our records show: ${STATUS_LABELS[r.status]}. Please register the property and add us as your agent so we can help complete the property record.`,
    );
  } else if (r.chase.includes("window_closed") && r.window_closes) {
    lines.push(
      `${where} was in the ${r.region} registration period for the Register your rental property service, which ended on ${formatLongDate(r.window_closes)}.`,
      `Our records show: ${STATUS_LABELS[r.status]}. Please register the property as soon as you can and add us as your agent.`,
    );
  }
  if (r.chase.includes("record_due") && r.record_due && r.registered_on && r.record_days_left !== null) {
    const when = r.record_days_left < 0 ? `that date passed ${days(-r.record_days_left)} ago` : r.record_days_left === 0 ? "that is today" : `${days(r.record_days_left)} left`;
    lines.push(
      `${where} was registered on ${formatLongDate(r.registered_on)}. GOV.UK says the property record must be completed within 28 days of registering, so by ${formatLongDate(r.record_due)} (${when}).`,
      "Please send us anything still missing so the record can be completed.",
    );
  }
  lines.push("", `GOV.UK guidance: ${FEE_SOURCE_URL}`, "", "Thanks,", agencyName);
  return lines.join("\n");
}

export { formatPounds };
