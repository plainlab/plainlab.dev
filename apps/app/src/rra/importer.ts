// CSV import (landlords + properties, one property per row) and CSV export of the board.

import { csvCell, isBlankRow, parseCsv, toCsv } from "./csv";
import type { BoardRow } from "./board";
import { suggestCouncil } from "./regions";
import type { ISODate } from "../shared/dates";
import { LET_STATUS_LABELS, MSG, STATUS_LABELS, validateLandlord, validateProperty, type Landlord, type Property } from "./validate";

export const IMPORT_COLUMNS = [
  "landlord_name",
  "landlord_email",
  "landlord_phone",
  "landlord_number",
  "address",
  "postcode",
  "council",
  "let_status",
] as const;
const REQUIRED = ["landlord_name", "landlord_email", "address", "postcode", "council", "let_status"] as const;
export const MAX_IMPORT_ROWS = 1000;
export const MAX_IMPORT_BYTES = 1024 * 1024;

/** The header row only: every imported property starts as "Not started". */
export const importTemplate = (): string => toCsv([[...IMPORT_COLUMNS]]);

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
  /** Data rows in the file (not counting the header). */
  total: number;
  /** Rows that passed every check. */
  rows: ImportRow[];
  /** Row problems (those rows are skipped) and file-level warnings (row 1). */
  errors: RowError[];
  /** Rows that are imported but where some cells are not used (a repeated landlord's different details). */
  warnings: RowError[];
  /** Set when the whole file can't be imported (empty, missing columns, too many rows). */
  fatal?: string;
}

const LET_BY_LABEL = new Map<string, string>(Object.entries(LET_STATUS_LABELS).flatMap(([k, v]) => [[k, k], [v.toLowerCase(), k]]));
const q = (v: string) => `"${v.length > 60 ? `${v.slice(0, 57)}...` : v}"`;

/** The import's own wording (design flows.md, section 10), which quotes the cell that is wrong. */
function landlordMessage(field: string, raw: Record<string, string>, fallback: string): [string, string] {
  switch (field) {
    case "name": return ["landlord_name", !raw.landlord_name ? "Landlord name is required." : fallback === MSG.govukLink ? fallback : "Landlord name is too long (150 characters at most)."];
    case "email": return ["landlord_email", raw.landlord_email ? `${q(raw.landlord_email)} is not a valid email address.` : "Landlord email is required."];
    case "phone": return ["landlord_phone", "Phone number can only use digits, spaces and + ( ) -."];
    default: return ["landlord_number", `${q(raw.landlord_number)} is not in the format L-1234-5678.`];
  }
}
function propertyMessage(field: string, raw: Record<string, string>, fallback: string): [string, string] {
  switch (field) {
    case "address": return ["address", raw.address ? fallback : "Address is required."];
    case "postcode": return ["postcode", raw.postcode ? `${q(raw.postcode)} is not a full UK postcode, like AB1 2CD.` : "Postcode is required."];
    case "council": {
      if (!raw.council) return ["council", "Council is required."];
      const guess = suggestCouncil(raw.council);
      return ["council", `${q(raw.council)} is not in the council list. ${guess ? `Did you mean ${guess.name}?` : "Check the name on GOV.UK Find your local council."}`];
    }
    case "let_status": return ["let_status", "Let status must be let, becoming let or not let."];
    default: return [field, fallback];
  }
}

export const propertyKey = (address: string, postcode: string) => `${address.toLowerCase().replace(/\s+/g, " ").trim()}|${postcode.replace(/\s+/g, "").toUpperCase()}`;

/**
 * Checks every row. Rows with problems are reported and skipped; the rest can be imported.
 * `existing` holds propertyKey()s already on the agency's board (archived ones included): those rows
 * are reported as duplicates, so an import never changes a property that is already there.
 */
export function parseImport(text: string, today: ISODate, existing: Set<string> = new Set()): ImportResult {
  const errors: RowError[] = [];
  const table = parseCsv(text, true);
  while (table.length && isBlankRow(table[table.length - 1])) table.pop();
  if (!table.length || isBlankRow(table[0])) return { total: 0, rows: [], errors, warnings: [], fatal: "This file is empty. Download the template and fill it in." };
  const header = table[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length)
    return { total: table.length - 1, rows: [], errors, warnings: [], fatal: `The file is missing ${missing.length === 1 ? "this column" : "these columns"}: ${missing.join(", ")}. Download the template to see the columns.` };
  if (table.length - 1 > MAX_IMPORT_ROWS)
    return { total: table.length - 1, rows: [], errors, warnings: [], fatal: "This file has more than 1,000 rows. Split it into smaller files and import them one at a time." };
  const total = table.slice(1).filter((r) => !isBlankRow(r)).length;
  if (!total) return { total: 0, rows: [], errors, warnings: [], fatal: "The file has a header but no rows." };
  const unknown = header.filter((h) => h && !(IMPORT_COLUMNS as readonly string[]).includes(h));
  if (unknown.length)
    errors.push({ row: 1, column: unknown.join(", "), message: `${unknown.length > 1 ? "These columns are" : "This column is"} not imported: ${unknown.join(", ")}. Every imported property starts as Not started.` });

  const rows: ImportRow[] = [];
  const warnings: RowError[] = [];
  const landlordByEmail = new Map<string, { name: string; row: number; landlord: Landlord }>();
  const seen = new Map<string, number>();
  for (let i = 1; i < table.length; i++) {
    const line = i + 1;
    const cells = table[i];
    if (isBlankRow(cells)) continue;
    if (cells.length > header.length && cells.slice(header.length).some((c) => c.trim())) {
      errors.push({ row: line, column: "", message: `This row has ${cells.length} cells but the header has ${header.length}.` });
      continue;
    }
    const raw: Record<string, string> = {};
    for (const c of IMPORT_COLUMNS) {
      const idx = header.indexOf(c);
      raw[c] = idx >= 0 ? (cells[idx] ?? "").trim() : "";
    }
    const rowErrors: RowError[] = [];
    const l = validateLandlord({ name: raw.landlord_name, email: raw.landlord_email, phone: raw.landlord_phone, landlord_number: raw.landlord_number });
    if (!l.ok) for (const [k, m] of Object.entries(l.errors)) { const [column, message] = landlordMessage(k, raw, m); rowErrors.push({ row: line, column, message }); }
    const letRaw = raw.let_status.toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ");
    const p = validateProperty(
      { address: raw.address, postcode: raw.postcode, council: raw.council, let_status: LET_BY_LABEL.get(letRaw) ?? letRaw, status: "not_started" },
      today,
    );
    if (!p.ok) for (const [k, m] of Object.entries(p.errors)) { const [column, message] = propertyMessage(k, raw, m); rowErrors.push({ row: line, column, message }); }
    if (p.ok) {
      const key = propertyKey(p.value.address, p.value.postcode);
      if (existing.has(key)) rowErrors.push({ row: line, column: "address", message: "This address and postcode is already on your board." });
      else if (seen.has(key)) rowErrors.push({ row: line, column: "address", message: `This address and postcode appears twice in the file (first on row ${seen.get(key)}).` });
    }
    if (l.ok) {
      const prev = landlordByEmail.get(l.value.email);
      if (prev && prev.name.toLowerCase() !== l.value.name.toLowerCase())
        rowErrors.push({ row: line, column: "landlord_name", message: `Row ${prev.row} gives a different name for ${l.value.email} (${prev.name}).` });
    }
    if (rowErrors.length || !l.ok || !p.ok) {
      errors.push(...rowErrors);
      continue;
    }
    const first = landlordByEmail.get(l.value.email);
    if (!first) landlordByEmail.set(l.value.email, { name: l.value.name, row: line, landlord: l.value });
    else warnings.push(...landlordDifferences(line, l.value, first.landlord, `row ${first.row}`));
    seen.set(propertyKey(p.value.address, p.value.postcode), line);
    rows.push({ row: line, landlord: l.value, property: p.value });
  }
  return { total, rows, errors, warnings };
}

/**
 * Warnings for a row whose landlord is already known (from an earlier row, or already saved) with a
 * different phone or landlord number. The known details are kept, so the row's cells are not used.
 */
export function landlordDifferences(row: number, given: Landlord, known: Pick<Landlord, "phone" | "landlord_number">, where: string): RowError[] {
  const out: RowError[] = [];
  const digits = (p: string | null) => (p ?? "").replace(/\D/g, "");
  if (given.phone && digits(given.phone) !== digits(known.phone))
    out.push({ row, column: "landlord_phone", message: `${given.email} already has ${known.phone ? `phone ${known.phone}` : "no phone"} (${where}). This row's phone was not used. Edit the landlord to change it.` });
  if (given.landlord_number && given.landlord_number !== known.landlord_number)
    out.push({ row, column: "landlord_number", message: `${given.email} already has ${known.landlord_number ? `landlord number ${known.landlord_number}` : "no landlord number"} (${where}). This row's number was not used. Edit the landlord to change it.` });
  return out;
}

/** Rows (line numbers) that have at least one problem; row 1 warnings don't count. */
export const skippedRows = (errors: RowError[]) => new Set(errors.filter((e) => e.row > 1).map((e) => e.row));

/** Human-readable export (design flows.md, section 11). Dates are ISO so spreadsheets sort them. */
export const EXPORT_COLUMNS = [
  "Address", "Postcode", "Landlord", "Landlord email", "Landlord number", "Council", "Region", "Let status",
  "Window opens", "Window closes", "Days left in window", "Status", "Registered on", "Property number",
  "Record completed on", "Record due (28 days)", "Days left on 28-day clock", "Landlord renewal date", "Fee estimate (GBP)", "Note",
] as const;

export interface ExportRow extends BoardRow {
  landlord_number?: string | null;
}

export function boardCsv(rows: ExportRow[]): string {
  const out: unknown[][] = [[...EXPORT_COLUMNS]];
  for (const r of rows) {
    const windowMatters = !r.registered && r.let_status !== "not_let";
    out.push([
      r.address, r.postcode, r.landlord_name, r.landlord_email, r.landlord_number ?? "", r.council, r.region, LET_STATUS_LABELS[r.let_status],
      r.window_opens ?? "", r.window_closes ?? "", windowMatters ? r.window_days_left ?? "" : "", STATUS_LABELS[r.status], r.registered_on ?? "", r.property_number ?? "",
      r.record_completed_on ?? "", r.record_due ?? "", r.record_days_left ?? "", r.renewal_date ?? "",
      r.fee_basis === "registered" ? (r.fee_estimate_pence / 100).toFixed(2) : "", r.notes ?? "",
    ]);
  }
  return toCsv(out);
}

export { csvCell };
