// .ics and CSV exports of every date the host entered. The .ics has one all-day event per date with
// reminders 90, 30 and 7 days before; PlainLab sends no email.

import { toCsv } from "../rra/csv";
import type { ISODate } from "../shared/dates";
import { datesFor, sortProperties, statusFor, type DatedItem, type PropertyDates } from "./status";

export interface ExportProperty extends PropertyDates { nation: "england" | "scotland"; council: string | null }
export interface ExportRow { p: ExportProperty; d: DatedItem }

export const nationName = (n: string) => (n === "england" ? "England" : "Scotland");

export function exportRows(props: ExportProperty[]): ExportRow[] {
  return sortProperties(props).flatMap((p) => datesFor(p).map((d) => ({ p, d })));
}

export const exportFilename = (today: ISODate, ext: "ics" | "csv") => `plainlab-short-lets-${today}.${ext}`;

/** RFC 5545 TEXT escaping. */
export const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds a content line at 75 octets (UTF-8), never splitting a character. */
export function foldLine(line: string): string {
  const enc = new TextEncoder();
  const parts: string[] = [];
  let cur = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > limit) {
      parts.push(cur);
      cur = "";
      bytes = 0;
      limit = 74; // continuation lines start with a space
    }
    cur += ch;
    bytes += n;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}

const stamp = (now: number) => new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function buildIcs(props: ExportProperty[], now: number): string {
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PlainLab//Short-lets//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:PlainLab short-let dates"];
  for (const { p, d } of exportRows(props)) {
    const day = d.date.replace(/-/g, "");
    const title = `${p.name}: ${d.what} date`;
    L.push(
      "BEGIN:VEVENT",
      `UID:short-lets-${p.id}-${d.item}@app.plainlab.dev`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART;VALUE=DATE:${day}`,
      `SUMMARY:${icsText(title)}`,
      `DESCRIPTION:${icsText(`Date you entered in PlainLab for ${p.name}.`)}`,
      "TRANSP:TRANSPARENT",
    );
    for (const n of [90, 30, 7]) L.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(`${title} in ${n} days`)}`, `TRIGGER:-P${n}D`, "END:VALARM");
    L.push("END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.map(foldLine).join("\r\n") + "\r\n";
}

export const CSV_HEADER = ["Property", "Nation", "Council", "Item", "Date you entered", "Days left on export date", "Status", "Note"];

/** UTF-8 BOM so Excel reads the pound sign and accents; formula-looking text is neutralised by csvCell. */
export function buildCsv(props: ExportProperty[], today: ISODate): string {
  const rows: unknown[][] = [CSV_HEADER];
  for (const { p, d } of exportRows(props)) {
    const st = statusFor(d.date, today);
    rows.push([p.name, nationName(p.nation), p.council ?? "", d.what, d.date, st.days, st.badge, d.note]);
  }
  return "\ufeff" + toCsv(rows);
}
