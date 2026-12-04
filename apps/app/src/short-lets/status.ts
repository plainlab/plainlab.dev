// Date status for licence and certificate dates the host typed in. Nothing here works out an expiry
// date: every date comes from the host. Words and an icon key go with every status (never colour alone).

import { daysBetween, isISODate, type ISODate } from "../shared/dates";

export const DUE_WINDOW_DAYS = 90;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type StatusKey = "passed" | "soon" | "later" | "none";
export interface Status {
  key: StatusKey;
  badge: string;
  detail: string;
  /** Days from today to the date; negative once it has passed. Null when there is no date. */
  days: number | null;
}

/** "18 Jan 2027" */
export function shortDate(d: ISODate): string {
  const [y, m, day] = d.split("-").map(Number);
  return `${day} ${MONTHS[m - 1]} ${y}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function statusFor(date: ISODate | null | undefined, today: ISODate): Status {
  if (!date || !isISODate(date)) return { key: "none", badge: "No date entered", detail: "", days: null };
  const n = daysBetween(today, date);
  if (n < 0) return { key: "passed", badge: "Date passed", detail: `Passed ${plural(-n, "day")} ago`, days: n };
  if (n === 0) return { key: "soon", badge: "Due in 90 days", detail: "Today", days: 0 };
  if (n <= DUE_WINDOW_DAYS) return { key: "soon", badge: "Due in 90 days", detail: `${plural(n, "day")} left`, days: n };
  return { key: "later", badge: "More than 90 days", detail: `${plural(n, "day")} left`, days: n };
}

export const CERT_KINDS = [
  { kind: "gas", label: "Gas safety certificate" },
  { kind: "eicr", label: "Electrical safety (EICR)" },
  { kind: "epc", label: "Energy performance certificate (EPC)" },
  { kind: "fire", label: "Fire risk assessment" },
  { kind: "insurance", label: "Insurance" },
] as const;
export type CertKind = (typeof CERT_KINDS)[number]["kind"];
export const isCertKind = (v: unknown): v is CertKind => CERT_KINDS.some((c) => c.kind === v);
export const certLabel = (k: CertKind) => CERT_KINDS.find((c) => c.kind === k)!.label;

export interface LicenceRow {
  status: "licensed" | "renewal" | "temporary" | "exemption";
  licence_number: string | null;
  issue_date: string | null;
  expiry_date: string | null;
  renewal_submitted_on: string | null;
}
export interface CertRow { kind: CertKind; due_date: string; note: string | null }
export interface PropertyDates { id: number; name: string; licence: LicenceRow | null; certificates: CertRow[] }

export interface DatedItem {
  /** "licence" or a certificate kind; stable, used in .ics UIDs. */
  item: "licence" | CertKind;
  what: string;
  date: ISODate;
  /** Extra words shown after the countdown, e.g. "Renewal submitted 28 Nov 2026". */
  extra: string;
  note: string;
}

/** Every date a property has, soonest first. */
export function datesFor(p: PropertyDates): DatedItem[] {
  const out: DatedItem[] = [];
  const L = p.licence;
  if (L?.expiry_date) {
    const renewal = L.status === "renewal" && L.renewal_submitted_on ? L.renewal_submitted_on : null;
    out.push({ item: "licence", what: "Licence", date: L.expiry_date, extra: renewal ? `Renewal submitted ${shortDate(renewal)}` : "", note: renewal ? `Renewal submitted ${renewal}` : "" });
  }
  for (const c of CERT_KINDS) {
    const row = p.certificates.find((x) => x.kind === c.kind);
    if (row?.due_date) out.push({ item: c.kind, what: c.label, date: row.due_date, extra: "", note: row.note ?? "" });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export const nextFor = (p: PropertyDates): DatedItem | null => datesFor(p)[0] ?? null;

/** True when the property's next date has passed or falls within the next 90 days. */
export function isDue(p: PropertyDates, today: ISODate): boolean {
  const n = nextFor(p);
  return !!n && daysBetween(today, n.date) <= DUE_WINDOW_DAYS;
}

/** Soonest next date first; properties with no date last; ties and no-date ones by name. */
export function sortProperties<T extends PropertyDates>(list: T[]): T[] {
  return list.slice().sort((a, b) => {
    const na = nextFor(a), nb = nextFor(b);
    if (na && nb && na.date !== nb.date) return na.date < nb.date ? -1 : 1;
    if (na && !nb) return -1;
    if (!na && nb) return 1;
    return a.name.localeCompare(b.name, "en-GB") || a.id - b.id;
  });
}

export function dashboardSummary(total: number, due: number): string {
  if (due === 0) return "Nothing has a date passed or due in the next 90 days.";
  const who = total === 1 ? "Your property has" : due === total ? `All ${total} properties have` : `${due} of ${total} properties ${due === 1 ? "has" : "have"}`;
  return `${who} a date passed or due in the next 90 days.`;
}
