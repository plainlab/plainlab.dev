// The calculator's own rules, run on the server. Everything that decides whether a row counts and what
// the monthly result is comes from the calculator modules in the repo root (src/cbam/*.js), unchanged,
// so the vault and plainlab.dev/cbam/calculator/ can't disagree (tests/cbam-engine.test.ts checks it).

import { buildGoodsIndex, LAST_CHECK_DATE, START_DATE, type GoodsFile } from "../../../../src/cbam/calc.js";
import { buildCountries, type CountriesFile } from "../../../../src/cbam/countries.js";
import { readCsv as readLogCsv, toCsv } from "../../../../src/cbam/csv.js";
import {
  computeResult, describeRow, makeRecord, money, needsFullCodeText, parseProcedure, recordResultWords, sampleRows, validateForm,
  type Result, type Row,
} from "../../../../src/cbam/logic.js";
import goodsData from "../../../../src/cbam/data/cbam-goods.json";
import countriesData from "../../../../src/cbam/data/countries.json";

export { MAX_BYTES as MAX_CSV_BYTES, MAX_ROWS, TEMPLATE_CSV } from "../../../../src/cbam/csv.js";
export { START_DATE, computeResult, makeRecord, money, recordResultWords, sampleRows, toCsv, type Result, type Row };

export const GOODS = buildGoodsIndex(goodsData as unknown as GoodsFile);
export const COUNTRIES = buildCountries(countriesData as unknown as CountriesFile);

/** The earliest and latest "as of" dates the vault accepts for a result or a saved check. */
export const AS_OF_MIN = "2026-01-01";
export const AS_OF_MAX = LAST_CHECK_DATE < "2035-12-31" ? LAST_CHECK_DATE : "2035-12-31";

/** One log row as the database stores it. */
export interface DbRow {
  id: number;
  date: string;
  code: string;
  description: string;
  value_pence: number;
  kg: number | null;
  origin: string;
  procedure: "normal" | "temporary_or_special";
  notes: string;
}

export const toRow = (r: DbRow): Row => ({
  id: String(r.id), date: r.date, code: r.code, desc: r.description, valuePence: r.value_pence, kg: r.kg, origin: r.origin, procedure: r.procedure, notes: r.notes,
});

export const describe = (r: Row) => describeRow(r, GOODS, COUNTRIES);

/** A row as the API returns it: the stored fields plus whether it counts and why not. */
export function rowView(r: Row) {
  const d = describe(r);
  return { ...r, id: Number(r.id), country: COUNTRIES.name(r.origin), value_label: money(r.valuePence), counts: d.counts, reasons: d.reasons, warnings: d.warnings };
}

export const result = (rows: Row[], asOf: string): Result => computeResult(rows, GOODS, asOf, null);

/** The result plus the words the page shows, all worked out here. */
export function resultView(r: Result) {
  return {
    ...r,
    labels: {
      total: r.check ? money(r.check.totalPence) : null,
      shortfall: money(r.shortfallPence),
      needs_full_code: needsFullCodeText(r),
    },
  };
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "").slice(0, max);

/**
 * Checks an add/edit body with the calculator's own form rules. Fields are the form's text fields:
 * date (YYYY-MM-DD), code, desc, value (pounds), kg, country (code or name), procedure, notes.
 */
export function validateRowInput(body: Record<string, unknown>): { row: Omit<Row, "id"> } | { errors: Record<string, string> } {
  const v = {
    date: text(body.date, 20).trim(), code: text(body.code, 40), desc: text(body.desc, 400), value: text(body.value, 40), kg: text(body.kg, 40),
    country: text(body.country, 80), procedure: text(body.procedure, 40), notes: text(body.notes, 600),
  };
  const errors: Record<string, string> = {};
  if (v.desc.trim().length > 200) errors.desc = "Use 200 characters or fewer for the description.";
  if (v.notes.trim().length > 300) errors.notes = "Use 300 characters or fewer for the notes.";
  // The calculator's form falls back to "normal" for an unknown value; here an unknown value is an error.
  if (v.procedure.trim() && parseProcedure(v.procedure) === null) errors.procedure = "Choose normal, or temporary admission / special procedure.";
  const res = validateForm(v, COUNTRIES);
  if ("errors" in res) for (const [k, m] of res.errors) errors[k] ??= m;
  if (Object.keys(errors).length || "errors" in res) return { errors };
  return { row: res.row };
}

/** Reads an uploaded CSV: the calculator's template, or its export (two extra columns, ignored). */
export const parseUpload = (csv: string) => readLogCsv(csv, COUNTRIES);

export const countryList = () => COUNTRIES.all.map((c) => ({ code: c.code, name: c.name }));
export const goodsListChecked = () => GOODS.checked;
export const isStartOrLater = (d: string) => d >= START_DATE;
