// RFC 4180 CSV reading and writing, enough for spreadsheets saved from Excel, Numbers and Sheets.

/**
 * Parses CSV text into rows of cells. Handles quotes, doubled quotes, CRLF/LF/CR and a UTF-8 BOM.
 * Blank lines are dropped unless `keepBlank` is set (the importer keeps them so row numbers match
 * the spreadsheet).
 */
export function parseCsv(text: string, keepBlank = false): string[][] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === "") { quoted = true; i++; continue; }
    if (c === ",") { row.push(cell); cell = ""; i++; continue; }
    if (c === "\r" || c === "\n") {
      row.push(cell); rows.push(row); row = []; cell = "";
      i += c === "\r" && s[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    cell += c; i++;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  // Drop blank lines (a row with one empty cell), common at the end of saved files.
  return keepBlank ? rows : rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

/**
 * Quotes a cell when needed. Text cells starting with = + - @ (or tab/CR) get a leading apostrophe so
 * spreadsheet apps show them as text instead of running them as formulas (CSV injection).
 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  // Numbers (e.g. -3 days left) are written as numbers; only text is guarded.
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const toCsv = (rows: unknown[][]): string => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

export const isBlankRow = (r: string[]) => r.every((c) => c.trim() === "");
