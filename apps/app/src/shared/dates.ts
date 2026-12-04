// Calendar dates as "YYYY-MM-DD" strings. All arithmetic is done in whole UTC days so time zones
// and clock changes never move a date by one.

export type ISODate = string;

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UK_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAY_MS = 86_400_000;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const fmt = (y: number, m: number, d: number): ISODate => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

function valid(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** True for a real calendar date written YYYY-MM-DD. */
export function isISODate(s: unknown): s is ISODate {
  if (typeof s !== "string") return false;
  const m = ISO_RE.exec(s);
  return !!m && valid(+m[1], +m[2], +m[3]);
}

/** Reads a date typed by a person: YYYY-MM-DD or UK DD/MM/YYYY. Returns null when it is not a real date. */
export function parseUserDate(input: string): ISODate | null {
  const s = input.trim();
  if (isISODate(s)) return s;
  const m = UK_RE.exec(s);
  if (m && valid(+m[3], +m[2], +m[1])) return fmt(+m[3], +m[2], +m[1]);
  return null;
}

/** Reads GOV.UK's "15 December 2026" style. Throws on anything else (used only on bundled data). */
export function parseLongDate(s: string): ISODate {
  const m = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(s.trim());
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : 0;
  if (!m || !month || !valid(+m[3], month, +m[1])) throw new Error(`Not a long date: ${s}`);
  return fmt(+m[3], month, +m[1]);
}

/** "14 March 2027" */
export function formatLongDate(s: ISODate): string {
  const [y, m, d] = s.split("-").map(Number);
  const month = MONTHS[m - 1];
  return `${d} ${month[0].toUpperCase()}${month.slice(1)} ${y}`;
}

export const toDay = (s: ISODate): number => {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
};
export const fromDay = (n: number): ISODate => new Date(n * DAY_MS).toISOString().slice(0, 10);
export const addDays = (s: ISODate, n: number): ISODate => fromDay(toDay(s) + n);
/** Whole days from a to b (negative when b is earlier). */
export const daysBetween = (a: ISODate, b: ISODate): number => toDay(b) - toDay(a);

/**
 * Same day and month n years later. 29 February becomes 28 February in a non-leap year.
 * TODO: GOV.UK does not say how a renewal date falls for a first registration on 29 February;
 * confirm before 29 Feb 2028.
 */
export function addYears(s: ISODate, n: number): ISODate {
  const [y, m, d] = s.split("-").map(Number);
  const ty = y + n;
  return fmt(ty, m, Math.min(d, new Date(Date.UTC(ty, m, 0)).getUTCDate()));
}

/** Today's date in England (Europe/London), the calendar GOV.UK deadlines use. */
export function londonToday(now: number): ISODate {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "14 Mar 2027", the format the UI and chaser messages use. */
export function formatShortDate(s: ISODate): string {
  const [y, m, d] = s.split("-").map(Number);
  return `${d} ${SHORT_MONTHS[m - 1]} ${y}`;
}
