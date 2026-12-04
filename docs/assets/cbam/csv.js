// @ts-check
// CSV import and export for the CBAM calculator. Runs in the browser (the file is read there and never
// uploaded) and in Node for tests. Ported from Iris's prototype (design/prototype/assets/calc-core.js).
import { isOverMaxMoney, parseDateText, parseKg, parseMoney, parseProcedure } from "./logic.js?v=5e3a0a68";

/**
 * @typedef {import("./countries.js").Countries} Countries
 * @typedef {import("./logic.js").Row} Row
 * @typedef {Omit<Row, "id">} NewRow
 */

export const TEMPLATE_COLUMNS = ["tax_point_date", "commodity_code", "description", "value_gbp", "net_kg", "origin_country", "procedure", "notes"];
export const REQUIRED_COLUMNS = ["tax_point_date", "commodity_code", "value_gbp", "origin_country", "procedure"];
export const MAX_ROWS = 2000;
export const MAX_BYTES = 1024 * 1024;
export const TEMPLATE_CSV =
  TEMPLATE_COLUMNS.join(",") + "\r\n" +
  "2027-02-09,73181590,Example: hex bolts (fake sample row),9800,1900,IN,normal,Delete this row before importing\r\n" +
  "2027-03-22,76042100,Example: aluminium bars (fake sample row),14200,3600,VN,normal,\r\n";

/**
 * Parses CSV text into rows of cells. Handles quotes, doubled quotes, CRLF, a BOM, and ";" as the
 * separator (Excel in many European locales). Blank lines are dropped.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = !first.includes(",") && first.includes(";") ? ";" : ",";
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = ""; rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * One CSV cell: quoted when needed, and a leading = + - @ tab or CR is defused with an apostrophe so a
 * spreadsheet shows it as text instead of running it as a formula.
 * @param {unknown} v
 */
export function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const q = (/** @type {string} */ s) => `“${s}”`;

/**
 * Checks one CSV row. Row numbers are spreadsheet row numbers (the header is row 1).
 * @param {{ date: string, code: string, desc: string, value: string, kg: string, country: string, procedure: string, notes: string }} f
 * @param {number} n
 * @param {Countries} countries
 * @returns {{ row: NewRow } | { errors: string[] }}
 */
export function validateCsvRow(f, n, countries) {
  /** @type {string[]} */
  const errors = [];
  const pre = `Row ${n}: `;
  const date = parseDateText(f.date);
  if (!f.date.trim()) errors.push(pre + "the tax-point date is empty.");
  else if (!date) errors.push(pre + `the date ${q(f.date)} isn't a real date. Use YYYY-MM-DD or DD/MM/YYYY.`);
  const code = f.code.replace(/[\s.-]/g, "");
  if (!code) errors.push(pre + "the commodity code is empty.");
  else if (!/^\d+$/.test(code)) errors.push(pre + `the commodity code ${q(f.code)} isn't a number. Use 8 to 10 digits, like 7318 1590.`);
  else if (code.length < 8 || code.length > 10) errors.push(pre + `the commodity code ${q(f.code)} has ${code.length} digits. Use 8 to 10 digits.`);
  const valuePence = parseMoney(f.value);
  if (!f.value.trim()) errors.push(pre + "the value is empty.");
  else if (valuePence === null && isOverMaxMoney(f.value)) errors.push(pre + `the value ${q(f.value)} is over £1,000,000,000. Check it's in pounds, not pence.`);
  else if (valuePence === null) errors.push(pre + `the value ${q(f.value)} isn't an amount above £0. Enter pounds, like 12500 or 12,500.50.`);
  const kg = parseKg(f.kg);
  if (kg === undefined) errors.push(pre + `the weight ${q(f.kg)} isn't a number. Use kilograms, like 1900, or leave it empty.`);
  const origin = countries.find(f.country);
  if (!f.country.trim()) errors.push(pre + "the country of origin is empty.");
  else if (!origin) errors.push(pre + `we don't recognise the country ${q(f.country)}. Use the country name or its 2-letter code, like DE.`);
  const procedure = parseProcedure(f.procedure);
  if (!f.procedure.trim()) errors.push(pre + "the procedure is empty. Use normal or special.");
  else if (!procedure) errors.push(pre + `the procedure ${q(f.procedure)} isn't recognised. Use normal, or special for temporary admission or another special procedure.`);
  const desc = f.desc.trim();
  const notes = f.notes.trim();
  if (desc.length > 200) errors.push(pre + "the description is longer than 200 characters.");
  if (notes.length > 300) errors.push(pre + "the notes are longer than 300 characters.");
  if (errors.length) return { errors };
  return {
    row: {
      date: /** @type {string} */ (date), code, desc, valuePence: /** @type {number} */ (valuePence), kg: /** @type {number | null} */ (kg),
      origin: /** @type {string} */ (origin), procedure: /** @type {import("./logic.js").Procedure} */ (procedure), notes,
    },
  };
}

/**
 * Reads a whole CSV file's text.
 * @param {string} text
 * @param {Countries} countries
 * @returns {{ fileError: string } | { rows: NewRow[], errors: string[], total: number }}
 */
export function readCsv(text, countries) {
  const table = parseCsv(text);
  if (!table.length) return { fileError: "That file is empty. Download the template to see the layout." };
  const head = table[0].map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const missing = REQUIRED_COLUMNS.filter((c) => !head.includes(c));
  if (missing.length) {
    return { fileError: `Your file is missing ${missing.length === 1 ? "this column" : "these columns"}: ${missing.join(", ")}. Download the template to see the layout.` };
  }
  const total = table.length - 1;
  if (!total) return { fileError: "Your file has a header row but no imports. Add one row per import and try again." };
  if (total > MAX_ROWS) return { fileError: `That file has ${total.toLocaleString("en-GB")} rows. The calculator takes up to ${MAX_ROWS.toLocaleString("en-GB")} at a time.` };
  const col = (/** @type {string[]} */ r, /** @type {string} */ name) => {
    const i = head.indexOf(name);
    return i === -1 ? "" : r[i] ?? "";
  };
  /** @type {NewRow[]} */
  const rows = [];
  /** @type {string[]} */
  const errors = [];
  table.slice(1).forEach((r, i) => {
    const res = validateCsvRow({
      date: col(r, "tax_point_date"), code: col(r, "commodity_code"), desc: col(r, "description"), value: col(r, "value_gbp"),
      kg: col(r, "net_kg"), country: col(r, "origin_country"), procedure: col(r, "procedure"), notes: col(r, "notes"),
    }, i + 2, countries);
    if ("row" in res) rows.push(res.row);
    else errors.push(...res.errors);
  });
  return { rows, errors, total };
}

/** 980050 → "9800.50"; 980000 → "9800" @param {number} pence */
const pounds = (pence) => (pence % 100 === 0 ? String(pence / 100) : (pence / 100).toFixed(2));

/**
 * The export: the template columns (so the file imports again), sorted by date, then two extra columns
 * the importer ignores: whether the row counts, and why not.
 * @param {Row[]} rows
 * @param {(row: Row) => { counts: boolean, reasons: Array<{ text: string }> }} describe
 */
export function toCsv(rows, describe) {
  const out = [[...TEMPLATE_COLUMNS, "counts_toward_threshold", "reason_if_not"].join(",")];
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const r of sorted) {
    const d = describe(r);
    out.push([
      r.date, r.code, r.desc, pounds(r.valuePence), r.kg ?? "", r.origin, r.procedure === "normal" ? "normal" : "special", r.notes,
      d.counts ? "yes" : "no", d.reasons.map((x) => x.text).join("; "),
    ].map(csvCell).join(","));
  }
  return out.join("\r\n") + "\r\n";
}
