import { describe, expect, it } from "vitest";
import { computeBoard } from "../src/rra/board";
import { parseCsv } from "../src/rra/csv";
import { boardCsv, EXPORT_COLUMNS, IMPORT_COLUMNS, importTemplate, parseImport, propertyKey, skippedRows } from "../src/rra/importer";

const TODAY = "2027-01-20";
const HEAD = IMPORT_COLUMNS.join(",");

describe("import template", () => {
  it("is the header row only, and a filled-in copy imports cleanly", () => {
    const t = importTemplate();
    expect(parseCsv(t)).toEqual([[...IMPORT_COLUMNS]]);
    expect(parseImport(t, TODAY).fatal).toBe("The file has a header but no rows.");
    const r = parseImport(`${t}Sam,sam@x.co.uk,07700 900123,L-1234-5678,1 A Road,B1 1AA,Birmingham,let\r\n`, TODAY);
    expect(r.errors).toEqual([]);
    expect(r.rows[0].property).toMatchObject({ region: "West Midlands", status: "not_started", registered_on: null });
  });
});

describe("parseImport", () => {
  it("reports problems with the file's line number and column, quoting the cell, and keeps the good rows", () => {
    const csv = [
      HEAD,
      "Sam,sam@example.co.uk,,,1 A Road,B1 1AA,Birmingham,let",
      "",
      "Jo,not-an-email,,L-12,2 B Road,ZZ3,Leeds Town,let",
      "Kim,kim@example.co.uk,,,3 C Road,B2 2BB,Birmingham,maybe",
    ].join("\n");
    const r = parseImport(csv, TODAY);
    expect(r.total).toBe(3);
    expect(r.rows.map((x) => x.row)).toEqual([2]);
    expect(r.errors).toEqual([
      { row: 4, column: "landlord_email", message: '"not-an-email" is not a valid email address.' },
      { row: 4, column: "landlord_number", message: '"L-12" is not in the format L-1234-5678.' },
      { row: 4, column: "postcode", message: '"ZZ3" is not a full UK postcode, like AB1 2CD.' },
      { row: 4, column: "council", message: '"Leeds Town" is not in the council list. Did you mean Leeds City Council?' },
      { row: 5, column: "let_status", message: "Let status must be let, becoming let or not let." },
    ]);
    expect([...skippedRows(r.errors)]).toEqual([4, 5]);
  });
  it("accepts let-status labels as well as codes, and header case and spaces", () => {
    const csv = ["Landlord Name,Landlord Email,Address,Postcode,Council,Let Status", "Sam,sam@x.co.uk,1 A Road,B1 1AA,Coventry,Becoming let"].join("\n");
    const r = parseImport(csv, TODAY);
    expect(r.errors).toEqual([]);
    expect(r.rows[0].property).toMatchObject({ let_status: "becoming_let", status: "not_started" });
  });
  it("refuses a file that is missing required columns", () => {
    const r = parseImport("landlord_name,address\nSam,1 A Road", TODAY);
    expect(r.rows).toEqual([]);
    expect(r.fatal).toBe("The file is missing these columns: landlord_email, postcode, council, let_status. Download the template to see the columns.");
  });
  it("ignores status columns and other unknown columns, with a warning on row 1", () => {
    const r = parseImport(`${HEAD},status,registered_on\nSam,sam@x.co.uk,,,1 A Road,B1 1AA,Coventry,let,property_registered,2027-01-01`, TODAY);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].property).toMatchObject({ status: "not_started", registered_on: null });
    expect(r.errors).toEqual([{ row: 1, column: "status, registered_on", message: "These columns are not imported: status, registered_on. Every imported property starts as Not started." }]);
    expect(skippedRows(r.errors).size).toBe(0);
  });
  it("catches a landlord email with two different names, duplicates in the file and ones already on the board", () => {
    const csv = [
      HEAD,
      "Sam,sam@x.co.uk,,,1 A Road,B1 1AA,Coventry,let",
      "Samuel,sam@x.co.uk,,,2 A Road,B1 1AA,Coventry,let",
      "sam,SAM@x.co.uk,,,1 a road,b11aa,Coventry,let",
      "Sam,sam@x.co.uk,,,9 Old Road,B1 1AA,Coventry,let",
    ].join("\n");
    const r = parseImport(csv, TODAY, new Set([propertyKey("9 OLD ROAD", "b1 1aa")]));
    expect(r.rows.map((x) => x.row)).toEqual([2]);
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [3, "landlord_name", "Row 2 gives a different name for sam@x.co.uk (Sam)."],
      [4, "address", "This address and postcode appears twice in the file (first on row 2)."],
      [5, "address", "This address and postcode is already on your board."],
    ]);
  });
  it("refuses empty files, header-only files and files over 1,000 rows, and flags rows with extra cells", () => {
    expect(parseImport("", TODAY).fatal).toBe("This file is empty. Download the template and fill it in.");
    expect(parseImport(`${HEAD}\n\n`, TODAY).fatal).toBe("The file has a header but no rows.");
    const big = [HEAD, ...Array.from({ length: 1001 }, (_, i) => `Sam,sam@x.co.uk,,,${i} A Road,B1 1AA,Coventry,let`)].join("\n");
    expect(parseImport(big, TODAY).fatal).toMatch(/more than 1,000 rows/);
    expect(parseImport(`${HEAD}\nSam,sam@x.co.uk,,,1 A Road,B1 1AA,Coventry,let,extra`, TODAY).errors[0]).toMatchObject({ row: 2, message: "This row has 9 cells but the header has 8." });
  });
});

describe("boardCsv", () => {
  const base = { id: 1, landlord_id: 1, landlord_name: "=cmd", landlord_email: "a@b.co", address: "1 A Road", postcode: "B1 1AA", council: "Coventry City Council", region: "West Midlands", let_status: "let" as const, status: "not_started" as const, registered_on: null, record_completed_on: null, property_number: null, notes: "a, b" };
  const exported = (rows: Parameters<typeof computeBoard>[0], today: string) => {
    const table = parseCsv(boardCsv(computeBoard(rows, today)));
    expect(table[0]).toEqual([...EXPORT_COLUMNS]);
    return table.slice(1).map((r) => Object.fromEntries(EXPORT_COLUMNS.map((c, i) => [c, r[i]])));
  };
  it("uses readable labels, ISO dates and neutralised formulas, and leaves the fee blank until registered", () => {
    const [rec] = exported([base], "2027-06-25");
    expect(rec).toMatchObject({ Landlord: "'=cmd", "Let status": "Let", Status: "Not started", "Window closes": "2027-03-14", "Days left in window": "-103", "Fee estimate (GBP)": "", Note: "a, b", "Landlord renewal date": "" });
  });
  it("exports the fee estimate in pounds for registered properties", () => {
    const [rec] = exported([{ ...base, status: "property_registered", registered_on: "2027-06-25" }], "2027-06-30");
    expect(rec).toMatchObject({ Status: "Property registered", "Registered on": "2027-06-25", "Days left in window": "", "Fee estimate (GBP)": "39.60", "Record due (28 days)": "2027-07-23" });
  });
});
