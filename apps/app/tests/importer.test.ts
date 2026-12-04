import { describe, expect, it } from "vitest";
import { computeBoard } from "../src/rra/board";
import { parseCsv } from "../src/rra/csv";
import { blockingErrors, boardCsv, EXPORT_COLUMNS, IMPORT_COLUMNS, importTemplate, parseImport } from "../src/rra/importer";

const TODAY = "2027-01-20";
const HEAD = IMPORT_COLUMNS.join(",");

describe("import template", () => {
  it("has every column and imports cleanly", () => {
    const t = importTemplate();
    expect(parseCsv(t)[0]).toEqual([...IMPORT_COLUMNS]);
    const r = parseImport(t, TODAY);
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[1].property).toMatchObject({ region: "West Midlands", status: "property_registered", registered_on: "2026-12-20" });
  });
});

describe("parseImport", () => {
  it("reports row-level errors with the file's line number and column", () => {
    const csv = [
      HEAD,
      "Sam,sam@example.co.uk,,,1 A Road,B1 1AA,Birmingham,let,,,,,",
      "Jo,not-an-email,,L-12,2 B Road,XX,Nowhere Council,let,,,,,",
      "Kim,kim@example.co.uk,,,3 C Road,B2 2BB,Birmingham,let,property_registered,,,,",
    ].join("\n");
    const r = parseImport(csv, TODAY);
    expect(r.rows.map((x) => x.row)).toEqual([2]);
    expect(r.errors).toEqual([
      { row: 3, column: "landlord_email", message: expect.any(String) },
      { row: 3, column: "landlord_number", message: expect.any(String) },
      { row: 3, column: "postcode", message: expect.any(String) },
      { row: 3, column: "council", message: expect.any(String) },
      { row: 4, column: "registered_on", message: "Enter the date the property was registered." },
    ]);
  });
  it("accepts status and let-status labels as well as codes, and header case/spaces", () => {
    const csv = ["Landlord Name,Landlord Email,Address,Postcode,Council,Let Status,Status,Registered On", "Sam,sam@x.co.uk,1 A Road,B1 1AA,Coventry,Becoming let,Property registered,01/01/2027"].join("\n");
    const r = parseImport(csv, TODAY);
    expect(r.errors).toEqual([]);
    expect(r.rows[0].property).toMatchObject({ let_status: "becoming_let", status: "property_registered", registered_on: "2027-01-01" });
  });
  it("needs the required columns", () => {
    const r = parseImport("landlord_name,address\nSam,1 A Road", TODAY);
    expect(r.rows).toEqual([]);
    expect(r.errors[0]).toMatchObject({ row: 1, column: "landlord_email, postcode, council" });
  });
  it("warns about unknown columns without blocking", () => {
    const r = parseImport(`${HEAD},colour\nSam,sam@x.co.uk,,,1 A Road,B1 1AA,Coventry,let,,,,,,blue`, TODAY);
    expect(r.rows).toHaveLength(1);
    expect(blockingErrors(r.errors)).toEqual([]);
    expect(r.errors[0].message).toMatch(/Unknown column ignored: colour/);
  });
  it("catches a landlord email with two different names, and duplicate properties", () => {
    const csv = [HEAD, "Sam,sam@x.co.uk,,,1 A Road,B1 1AA,Coventry,let,,,,,", "Samuel,sam@x.co.uk,,,2 A Road,B1 1AA,Coventry,let,,,,,", "sam,SAM@x.co.uk,,,1 a road,b11aa,Coventry,let,,,,,"].join("\n");
    const r = parseImport(csv, TODAY);
    expect(r.rows.map((x) => x.row)).toEqual([2]);
    expect(r.errors.map((e) => [e.row, e.column])).toEqual([[3, "landlord_name"], [4, "address"]]);
  });
  it("rejects empty files, header-only files and rows with extra cells", () => {
    expect(parseImport("", TODAY).errors[0].message).toBe("The file is empty.");
    expect(parseImport(HEAD, TODAY).errors[0].message).toBe("The file has a header but no rows.");
    expect(parseImport(`${HEAD}\nSam,sam@x.co.uk,,,1 A Road,B1 1AA,Coventry,let,,,,,,extra`, TODAY).errors[0]).toMatchObject({ row: 2 });
  });
});

describe("boardCsv", () => {
  it("exports the board with pounds and neutralised formulas", () => {
    const rows = computeBoard(
      [{ id: 1, landlord_id: 1, landlord_name: "=cmd", landlord_email: "a@b.co", address: "1 A Road", postcode: "B1 1AA", council: "Coventry City Council", region: "West Midlands", let_status: "let", status: "not_started", registered_on: null, record_completed_on: null, property_number: null, notes: "a, b" }],
      "2027-06-25",
    );
    const table = parseCsv(boardCsv(rows));
    expect(table[0]).toEqual([...EXPORT_COLUMNS]);
    const rec = Object.fromEntries(EXPORT_COLUMNS.map((c, i) => [c, table[1][i]]));
    expect(rec).toMatchObject({ landlord_name: "'=cmd", window_closes: "2027-03-14", window_days_left: "-103", fee_estimate: "£39.60", fee_basis: "if_registered_today", notes: "a, b", renewal_date: "" });
  });
});
