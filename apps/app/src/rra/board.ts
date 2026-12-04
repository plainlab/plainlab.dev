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

import { addYears, daysBetween, formatShortDate, type ISODate } from "../shared/dates";
import { FEE_SOURCE_URL, formatPounds, proRatedFee } from "./fee";
import { regionWindow } from "./regions";
import { recordDueDate, statusRank, type LetStatus, type Status } from "./validate";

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
  /**
   * The same rows as chase group 1: let or becoming let, not registered, and the window closes within
   * 30 days or has already closed (closed windows are the most urgent, so they are never left out).
   */
  due30?: boolean;
  /** Registered, record not complete, and past the 28-day date. */
  overdue28?: boolean;
}

/** Chase group 1 ("Registration window closing or closed"). The board's due30 chip shows exactly these. */
export const isWindowChase = (r: Pick<BoardRow, "chase">) => r.chase.includes("window_closing") || r.chase.includes("window_closed");

export function filterBoard(rows: BoardRow[], f: BoardFilter): BoardRow[] {
  return rows.filter(
    (r) =>
      (!f.region || r.region === f.region) &&
      (!f.status || r.status === f.status) &&
      (!f.due30 || isWindowChase(r)) &&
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
  /** "window" (registration window closing or closed) or "clock" (28-day record clock). */
  group: "window" | "clock";
  message: string;
}

export interface ChaserAgency {
  name: string;
  /** The email landlords give GOV.UK as their agent's; "[agency email]" when not set. */
  chaser_email?: string | null;
}

/** Window rows first (closest deadline first), then 28-day clocks (least time first). */
export function chaseList(rows: BoardRow[], agency: ChaserAgency): ChaseRow[] {
  const group = (r: BoardRow): ChaseRow["group"] => (r.chase.includes("record_due") ? "clock" : "window");
  const left = (r: BoardRow) => (group(r) === "clock" ? r.record_days_left : r.window_days_left) ?? 0;
  return rows
    .filter((r) => r.chase.length)
    .sort((a, b) => (group(a) === group(b) ? 0 : group(a) === "window" ? -1 : 1) || left(a) - left(b) || a.id - b.id)
    .map((r) => ({ ...r, group: group(r), message: chaserMessage(r, agency) }));
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/**
 * A ready-to-copy message to the landlord (templates A–D in the design's flows.md). Never sent by the
 * app, never says the landlord is compliant or not, never contains a GOV.UK password or agent link.
 */
export function chaserMessage(r: BoardRow, agency: ChaserAgency): string {
  return [greeting(r), ...chaserBody(r, agency), signOff(agency)].join("\n\n");
}

const greeting = (r: BoardRow) => `Hello ${r.landlord_name.trim() || "there"},`;
const signOff = (agency: ChaserAgency) => `Source: ${FEE_SOURCE_URL}\n\nThank you,\n${agency.name}`;

/** The paragraphs between the greeting and the sign-off, for one property. */
function chaserBody(r: BoardRow, agency: ChaserAgency): string[] {
  const email = agency.chaser_email?.trim() || "[agency email]";
  const addr = `${r.address}, ${r.postcode}`;
  if (r.chase.includes("record_due") && r.registered_on && r.record_due && r.record_days_left !== null) {
    const when = r.record_days_left < 0 ? "that date has passed" : r.record_days_left === 0 ? "today" : `${days(r.record_days_left)} left`;
    return [
      `${addr} was registered on ${formatShortDate(r.registered_on)}. GOV.UK says the property record must be completed within 28 days of registering, so the record is due by ${formatShortDate(r.record_due)} (${when}).`,
      "Please send us anything we still need for the record, or tell us if you have already completed it.",
    ];
  }
  const closes = !r.window_closes || r.window_days_left === null
    ? "has no published dates yet"
    : r.window_days_left < 0
      ? `closed on ${formatShortDate(r.window_closes)}`
      : `closes on ${formatShortDate(r.window_closes)} (${r.window_days_left === 0 ? "today" : `${days(r.window_days_left)} from now`})`;
  const ask =
    r.status === "landlord_registered"
      ? `Our records show you have registered as a landlord. Please now register this property and give ${email} as the agent's email address, so GOV.UK sends us a link for it.`
      : r.status === "agent_link_received"
        ? "We have the link GOV.UK sent us for this property. Please let us know once the property is registered on GOV.UK and we will update our records."
        : `As the landlord, you start the registration and pay the fee on GOV.UK. When it asks for an agent's email address, please give ${email}. GOV.UK then sends us a link for this property so we can help with the property record.`;
  return [`A reminder about ${addr}. It needs to be registered on GOV.UK's Register your rental property service. The registration window for ${r.region} ${closes}.`, ask];
}

export interface ChaseLandlord {
  landlord_id: number;
  name: string;
  email: string;
  /** The chase rows for this landlord's properties, most urgent first. */
  property_ids: number[];
  /** One message covering every property: one greeting and sign-off, each property's paragraphs once. */
  message: string;
}

/**
 * The chase list as one entry per landlord, in the order each landlord first appears in `rows` (so the
 * most urgent first). A landlord with one property gets that property's message unchanged; with several,
 * the paragraphs are joined under one greeting, and a paragraph that would repeat word for word (the same
 * ask for two properties) is said once.
 */
export function chaseByLandlord(rows: ChaseRow[], agency: ChaserAgency): ChaseLandlord[] {
  const by = new Map<number, ChaseRow[]>();
  for (const r of rows) by.set(r.landlord_id, [...(by.get(r.landlord_id) ?? []), r]);
  return [...by.values()].map((list) => {
    const first = list[0];
    const body: string[] = [];
    for (const r of list) for (const p of chaserBody(r, agency)) if (!body.includes(p)) body.push(p);
    return {
      landlord_id: first.landlord_id,
      name: first.landlord_name,
      email: first.landlord_email,
      property_ids: list.map((r) => r.id),
      message: list.length === 1 ? first.message : [greeting(first), ...body, signOff(agency)].join("\n\n"),
    };
  });
}

export { formatPounds };
