// CSV import (landlords + properties, one property per row) and CSV export of the board.

import { csvCell, parseCsv, toCsv } from "./csv";
import { formatPounds, type BoardRow } from "./board";
import type { ISODate } from "./dates";
import { LET_STATUS_LABELS, STATUS_LABELS, STATUSES, validateLandlord, validateProperty, type Landlord, type Property, type Status } from "./validate";

export const IMPORT_COLUMNS = [
  "landlord_name",
  "landlord_email",
  "landlord_phone",
  "landlord_number",
  "address",
  "postcode",
  "council",
  "let_status",
  "status",
  "registered_on",
  "property_number",
  "record_completed_on",
  "notes",
] as const;
const REQUIRED = ["landlord_name", "landlord_email", "address", "postcode", "council"] as const;
export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_BYTES = 1024 * 1024;

export function importTemplate(): string {
  return toCsv([
    [...IMPORT_COLUMNS],
    ["Sam Patel", "sam@example.co.uk", "07700 900123", "", "12 Example Road", "B1 1AA", "Birmingham City Council", "let", "not_started", "", "", "", ""],
    ["Sam Patel", "sam@example.co.uk", "07700 900123", "", "Flat 2, 5 Sample Street", "CV1 2AB", "Coventry City Council", "let", "property_registered", "2026-12-20", "", "", "Record needs gas certificate"],
  ]);
}

export interface RowError {
  /** Line in the file, counting the header as line 1. */
  row: number;
  column: string;
  message: string;
}

export interface ImportRow {
  row: number;
  landlord: Landlord;
  property: Property;
}

export interface ImportResult {
  rows: ImportRow[];
  errors: RowError[];
}

// Landlord field names in validateLandlord → CSV column names.
const LANDLORD_COLS: Record<string, string> = { name: "landlord_name", email: "landlord_email", phone: "landlord_phone", landlord_number: "landlord_number" };

const STATUS_BY_LABEL = new Map<string, Status>(STATUSES.flatMap((s) => [[s, s], [STATUS_LABELS[s].toLowerCase(), s]] as [string, Status][]));
const LET_BY_LABEL = new Map<string, string>(Object.entries(LET_STATUS_LABELS).flatMap(([k, v]) => [[k, k], [v.toLowerCase(), k]]));

/** Validates every row; returns all rows that passed and every error found, with its line number. */
export function parseImport(text: string, today: ISODate): ImportResult {
  const errors: RowError[] = [];
  const table = parseCsv(text);
  if (!table.length) return { rows: [], errors: [{ row: 1, column: "", message: "The file is empty." }] };
  const header = table[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length) return { rows: [], errors: [{ row: 1, column: missing.join(", "), message: `Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Use the template.` }] };
  const unknown = header.filter((h) => h && !(IMPORT_COLUMNS as readonly string[]).includes(h));
  if (unknown.length) errors.push({ row: 1, column: unknown.join(", "), message: `Unknown column${unknown.length > 1 ? "s" : ""} ignored: ${unknown.join(", ")}.` });
  if (table.length - 1 > MAX_IMPORT_ROWS) return { rows: [], errors: [{ row: 1, column: "", message: `Import up to ${MAX_IMPORT_ROWS} rows at a time.` }] };

  const rows: ImportRow[] = [];
  const landlordByEmail = new Map<string, { name: string; row: number }>();
  const seen = new Map<string, number>();
  for (let i = 1; i < table.length; i++) {
    const line = i + 1;
    const cells = table[i];
    if (cells.length > header.length && cells.slice(header.length).some((c) => c.trim())) {
      errors.push({ row: line, column: "", message: `This row has ${cells.length} cells but the header has ${header.length}.` });
      continue;
    }
    const get = (col: string) => {
      const idx = header.indexOf(col);
      return idx >= 0 ? (cells[idx] ?? "").trim() : "";
    };
    const before = errors.length;
    const l = validateLandlord({ name: get("landlord_name"), email: get("landlord_email"), phone: get("landlord_phone"), landlord_number: get("landlord_number") });
    if (!l.ok) for (const [k, m] of Object.entries(l.errors)) errors.push({ row: line, column: LANDLORD_COLS[k] ?? k, message: m });

    const statusRaw = get("status").toLowerCase();
    const status = statusRaw ? STATUS_BY_LABEL.get(statusRaw) ?? STATUS_BY_LABEL.get(statusRaw.replace(/[\s-]+/g, "_")) ?? statusRaw : "";
    const letRaw = get("let_status").toLowerCase();
    const p = validateProperty(
      {
        address: get("address"),
        postcode: get("postcode"),
        council: get("council"),
        let_status: LET_BY_LABEL.get(letRaw) ?? letRaw,
        status,
        registered_on: get("registered_on"),
        property_number: get("property_number"),
        record_completed_on: get("record_completed_on"),
        notes: get("notes"),
      },
      today,
    );
    if (!p.ok) for (const [k, m] of Object.entries(p.errors)) errors.push({ row: line, column: k, message: m });
    if (errors.length > before || !l.ok || !p.ok) continue;

    const prev = landlordByEmail.get(l.value.email);
    if (prev && prev.name.toLowerCase() !== l.value.name.toLowerCase()) {
      errors.push({ row: line, column: "landlord_name", message: `Row ${prev.row} gives a different name for ${l.value.email} (${prev.name}).` });
      continue;
    }
    if (!prev) landlordByEmail.set(l.value.email, { name: l.value.name, row: line });
    const key = `${p.value.address.toLowerCase()}|${p.value.postcode}`;
    if (seen.has(key)) {
      errors.push({ row: line, column: "address", message: `Same address and postcode as row ${seen.get(key)}.` });
      continue;
    }
    seen.set(key, line);
    rows.push({ row: line, landlord: l.value, property: p.value });
  }
  if (table.length === 1) errors.push({ row: 1, column: "", message: "The file has a header but no rows." });
  return { rows, errors };
}

/** Errors that block an import (an ignored unknown column does not). */
export const blockingErrors = (errors: RowError[]) => errors.filter((e) => !e.message.startsWith("Unknown column"));

export const EXPORT_COLUMNS = [
  "landlord_name", "landlord_email", "address", "postcode", "council", "region", "let_status", "status",
  "window_opens", "window_closes", "window_days_left", "registered_on", "property_number", "record_due",
  "record_days_left", "record_completed_on", "renewal_date", "fee_estimate", "fee_basis", "notes",
] as const;

export function boardCsv(rows: BoardRow[]): string {
  const out: unknown[][] = [[...EXPORT_COLUMNS]];
  for (const r of rows) {
    const rec: Record<string, unknown> = { ...r, fee_estimate: formatPounds(r.fee_estimate_pence) };
    out.push(EXPORT_COLUMNS.map((c) => rec[c] ?? ""));
  }
  return toCsv(out);
}

export { csvCell };
