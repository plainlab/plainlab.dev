import { describe, expect, it } from "vitest";
import goodsFile from "../src/cbam/data/cbam-goods.json";
import countriesFile from "../src/cbam/data/countries.json";
import {
  THRESHOLD_PENCE,
  buildGoodsIndex,
  checkCode,
  checkDates,
  classifyRow,
  earliestDate,
  firstReached,
  formatPounds,
  forwardTest,
  lookbackWindow,
  monthlyChecks,
  normaliseCode,
  ISO_ALPHA2,
  LAST_CHECK_DATE,
  normaliseOrigin,
  parseDate,
  parsePounds,
  resultSentence,
  type GoodsFile,
  type ImportRow,
} from "../src/cbam/calc.js";

const index = buildGoodsIndex(goodsFile as GoodsFile);
const row = (date: string, pounds: number, extra: Partial<ImportRow> = {}): ImportRow => ({
  date,
  code: "73181500",
  valuePence: pounds * 100,
  origin: "CN",
  procedure: "normal",
  ...extra,
});

describe("goods data", () => {
  it("loads Vega's file with its source block", () => {
    expect(goodsFile.source.checked).toBe("2026-12-04");
    expect(index.goods).toHaveLength(41);
    expect(index.exceptions).toHaveLength(13);
    expect(new Set(index.goods.map((g) => g.sector))).toEqual(new Set(["aluminium", "cement", "fertiliser", "hydrogen", "iron and steel"]));
  });

  it("reads exception codes from HMRC's wording", () => {
    expect(index.exceptions.map((e) => e.code)).toEqual([
      "310560", "720221", "720230", "720250", "720270", "720280", "720291", "720292", "720293", "72029910", "72029930", "72029980", "7204",
    ]);
    expect(index.exceptions.filter((e) => e.inferred).map((e) => e.code)).toEqual(["7204"]);
  });
});

describe("normaliseCode", () => {
  it("strips spaces, dots and dashes and needs 4 to 10 digits", () => {
    expect(normaliseCode("7318 15 00")).toBe("73181500");
    expect(normaliseCode("7601.10.90.00")).toBe("7601109000");
    expect(normaliseCode(7601)).toBe("7601");
    expect(normaliseCode("760")).toBeNull();
    expect(normaliseCode("76011090001")).toBeNull();
    expect(normaliseCode("76O1")).toBeNull();
    expect(normaliseCode(undefined)).toBeNull();
  });
});

describe("checkCode", () => {
  it("follows HMRC's examples: sub-headings under a listed heading are in scope", () => {
    // "7601 1090 00 is not listed but is in scope for CBAM, as it falls under 7601."
    const a = checkCode("7601 1090 00", index);
    expect(a.status).toBe("in_scope");
    expect(a.good?.code).toBe("7601");
    expect(a.good?.sector).toBe("aluminium");
    // "7201 1011 10 is not listed but is in scope for CBAM, as it falls under 72."
    const b = checkCode("7201 1011 10", index);
    expect(b.status).toBe("in_scope");
    expect(b.good?.code).toBe("72");
    expect(b.good?.sector).toBe("iron and steel");
  });

  it("matches fasteners, cement and fertiliser codes", () => {
    expect(checkCode("7318150090", index).good?.code).toBe("7318");
    expect(checkCode("25232900", index)).toMatchObject({ status: "in_scope", good: { code: "252329", sector: "cement" } });
    expect(checkCode("2507008000", index)).toMatchObject({ status: "in_scope", good: { code: "25070080" } });
    expect(checkCode("3105 20 10", index)).toMatchObject({ status: "in_scope", good: { code: "3105" } });
  });

  it("applies the Except rows", () => {
    expect(checkCode("7202 21 00", index)).toMatchObject({ status: "excepted", exception: { code: "720221", withinCode: "72" }, good: { code: "72" } });
    expect(checkCode("7202 99 30", index)).toMatchObject({ status: "excepted", exception: { code: "72029930" } });
    expect(checkCode("3105 60 00", index)).toMatchObject({ status: "excepted", exception: { code: "310560", withinCode: "3105" } });
    // Not excepted: 7202 11 (ferro-manganese) and 7202 41 (ferro-chromium) have no Except row.
    expect(checkCode("7202 11 20", index).status).toBe("in_scope");
    expect(checkCode("7202 41", index).status).toBe("in_scope");
    // 7202 99 has excepted 8-digit codes under it, but HMRC lists only those three.
    expect(checkCode("72029990", index).status).toBe("in_scope");
  });

  it("flags the inferred 7204 exception", () => {
    const r = checkCode("7204 41 10", index);
    expect(r.status).toBe("excepted");
    expect(r.exception?.inferred).toBe(true);
  });

  it("asks for the full code when sub-codes differ", () => {
    expect(checkCode("7202", index)).toMatchObject({ status: "check_full_code", good: { code: "72" } });
    expect(checkCode("720299", index).related).toEqual(["72029910", "72029930", "72029980"]);
    expect(checkCode("3105", index)).toMatchObject({ status: "check_full_code", related: ["310560"] });
    expect(checkCode("2523", index)).toMatchObject({ status: "check_full_code", good: null, related: ["252310", "252321", "252329", "252330", "252390"] });
    expect(checkCode("2808", index).related).toEqual(["280800"]);
  });

  it("reports codes not on the list, with the date the list was checked", () => {
    expect(checkCode("7615 10 10", index)).toMatchObject({ status: "not_listed", checked: "2026-12-04" });
    expect(checkCode("7602", index).status).toBe("not_listed"); // aluminium waste and scrap is not listed
    expect(checkCode("2804 29", index).status).toBe("not_listed");
    expect(checkCode("hello", index).status).toBe("invalid");
  });
});

describe("dates and money", () => {
  it("parses ISO and UK dates", () => {
    expect(parseDate("2027-05-05")).toBe("2027-05-05");
    expect(parseDate("5/5/2027")).toBe("2027-05-05");
    expect(parseDate("31/02/2027")).toBeNull();
    expect(parseDate("2027-13-01")).toBeNull();
    expect(parseDate("")).toBeNull();
  });

  it("parses pounds into pence", () => {
    expect(parsePounds("£12,345.67")).toBe(1234567);
    expect(parsePounds("50000")).toBe(THRESHOLD_PENCE);
    expect(parsePounds("10.5")).toBe(1050);
    expect(parsePounds(" £ 1,000 ")).toBe(100000);
    expect(parsePounds("-5")).toBeNull();
    expect(parsePounds("1.234")).toBeNull();
    expect(parsePounds("12,34")).toBeNull();
    // A comma counts only as a thousands separator in groups of three (Rigel minor 4).
    expect(parsePounds("1234,567")).toBeNull();
    expect(parsePounds("1,2345")).toBeNull();
    expect(parsePounds("12,500,0")).toBeNull();
    expect(parsePounds("1,234,567")).toBe(123_456_700);
    expect(parsePounds("£12,345.6")).toBe(1_234_560);
    expect(parsePounds("")).toBeNull();
    expect(formatPounds(THRESHOLD_PENCE)).toBe("£50,000.00");
  });

  it("lists first-of-month check dates from January 2027", () => {
    expect(checkDates("2027-04-15")).toEqual(["2027-01-01", "2027-02-01", "2027-03-01", "2027-04-01"]);
    expect(checkDates("2027-01-01", "2026-06-01")).toEqual(["2027-01-01"]);
    expect(checkDates("2026-12-31")).toEqual([]);
    // A typo like year 9999 is capped, so it can't build tens of thousands of checks (Rigel minor 1).
    const far = checkDates("9999-12-31");
    expect(far.length).toBe(888);
    expect(far.at(-1)).toBe(LAST_CHECK_DATE);
    expect(monthlyChecks([], index, "9999-12-31")).toHaveLength(888);
    expect(checkDates("2028-01-01", "2027-11-20")).toEqual(["2027-11-01", "2027-12-01", "2028-01-01"]);
  });
});

describe("lookbackWindow (HMRC's worked example)", () => {
  it('"from 31 March 2027 up to and including 1 April 2028" for the 1 April 2028 check', () => {
    expect(lookbackWindow("2028-04-01")).toEqual({ start: "2027-03-31", end: "2028-04-01", countFrom: "2027-03-31" });
  });

  it("never counts before 1 January 2027 and handles year and leap-day edges", () => {
    expect(lookbackWindow("2027-01-01")).toEqual({ start: "2025-12-31", end: "2027-01-01", countFrom: "2027-01-01" });
    expect(lookbackWindow("2028-01-01").start).toBe("2026-12-31");
    expect(lookbackWindow("2028-03-01").start).toBe("2027-02-28");
    expect(lookbackWindow("2029-03-01").start).toBe("2028-02-29");
  });

  it("runs only on the first of a month", () => {
    expect(() => lookbackWindow("2028-04-02")).toThrow(RangeError);
  });
});

describe("classifyRow (counting rules)", () => {
  it("counts an in-scope normal import from outside the EU/EEA/Switzerland on or after 1 Jan 2027", () => {
    const r = classifyRow(row("2027-01-01", 100), index);
    expect(r).toMatchObject({ counts: true, excludedBy: [], warnings: [], date: "2027-01-01", valuePence: 10000, origin: "CN" });
  });

  it("excludes imports before 1 January 2027", () => {
    expect(classifyRow(row("2026-12-31", 100), index).excludedBy).toEqual(["before_start"]);
  });

  it("excludes goods originating in the EU, EEA or Switzerland, but not goods from elsewhere", () => {
    for (const o of ["DE", "ie", "Norway", "IS", "LI", "CH", "Republic of Cyprus"]) {
      expect(classifyRow(row("2027-02-01", 100, { origin: o }), index).excludedBy).toEqual(["origin_eu_eea_ch"]);
    }
    for (const o of ["TR", "IN", "US", "UA"]) expect(classifyRow(row("2027-02-01", 100, { origin: o }), index).counts).toBe(true);
  });

  it("excludes goods of UK origin", () => {
    for (const o of ["GB", "UK", "United Kingdom", "XI"]) {
      expect(classifyRow(row("2027-02-01", 100, { origin: o }), index).excludedBy).toEqual(["origin_uk"]);
    }
  });

  it("excludes temporary admission / special procedure rows and unknown procedures", () => {
    expect(classifyRow(row("2027-02-01", 100, { procedure: "temporary_or_special" }), index).excludedBy).toEqual(["procedure_relief"]);
    expect(classifyRow(row("2027-02-01", 100, { procedure: "bonded" }), index).excludedBy).toEqual(["procedure_unknown"]);
    expect(classifyRow(row("2027-02-01", 100, { procedure: undefined }), index).counts).toBe(true);
  });

  it("excludes codes that are not listed, excepted or too short", () => {
    expect(classifyRow(row("2027-02-01", 100, { code: "76151010" }), index).excludedBy).toEqual(["code_not_listed"]);
    expect(classifyRow(row("2027-02-01", 100, { code: "72022100" }), index).excludedBy).toEqual(["code_excepted"]);
    expect(classifyRow(row("2027-02-01", 100, { code: "72044110" }), index)).toMatchObject({ excludedBy: ["code_excepted"], warnings: ["inferred_exception"] });
    expect(classifyRow(row("2027-02-01", 100, { code: "7202" }), index).excludedBy).toEqual(["code_check_full"]);
    expect(classifyRow(row("2027-02-01", 100, { code: "12" }), index).excludedBy).toEqual(["code_invalid"]);
  });

  it("never counts a row with a missing or unrecognised origin (Rigel M-1)", () => {
    expect(classifyRow(row("2027-02-01", 100, { origin: "" }), index)).toMatchObject({ counts: false, excludedBy: ["origin_missing"] });
    expect(classifyRow(row("2027-02-01", 100, { origin: undefined }), index)).toMatchObject({ counts: false, excludedBy: ["origin_missing"] });
    for (const o of ["EU", "eu", "EEA", "Europe", "European Union", "Atlantis", "ZZ", "XX", "Deutschland"]) {
      expect(classifyRow(row("2027-02-01", 100, { origin: o }), index)).toMatchObject({ counts: false, excludedBy: ["origin_unknown"] });
    }
    // EL is the EU's code for Greece, so it's excluded as EU origin rather than counted.
    for (const o of ["EL", "el", "Holland", "The Netherlands", "Republic of Ireland", "Slovak Republic"]) {
      expect(classifyRow(row("2027-02-01", 100, { origin: o }), index).excludedBy).toEqual(["origin_eu_eea_ch"]);
    }
    // An unrecognised origin never adds to the monthly total.
    const checks = monthlyChecks([row("2027-02-01", 60_000, { origin: "EU" }), row("2027-02-02", 60_000, { origin: "ZZ" })], index, "2027-03-01");
    expect(checks.map((c) => c.totalPence)).toEqual([0, 0, 0]);
  });

  it("reads the procedure whatever its case, and treats a missing one as normal", () => {
    for (const p of ["Normal", " NORMAL ", "", null, undefined]) {
      expect(classifyRow(row("2027-02-01", 100, { procedure: p as string }), index).counts).toBe(true);
    }
    expect(classifyRow(row("2027-02-01", 100, { procedure: " Temporary_Or_Special " }), index).excludedBy).toEqual(["procedure_relief"]);
    expect(classifyRow(row("2027-02-01", 100, { procedure: 5 as unknown as string }), index).excludedBy).toEqual(["procedure_unknown"]);
  });

  it("doesn't throw on a missing row", () => {
    for (const bad of [null, undefined, 7, "row"]) {
      expect(classifyRow(bad as unknown as ImportRow, index)).toMatchObject({ counts: false, excludedBy: expect.arrayContaining(["invalid_date", "invalid_value", "origin_missing"]) });
    }
    expect(monthlyChecks([null, undefined] as unknown as ImportRow[], index, "2027-02-01").map((c) => c.totalPence)).toEqual([0, 0]);
  });

  it("reports every problem at once and rejects bad dates and values", () => {
    const r = classifyRow({ date: "soon", code: "x", valuePence: -1, origin: "FR", procedure: "temporary_or_special" }, index);
    expect(r.counts).toBe(false);
    expect(r.excludedBy).toEqual(["invalid_date", "invalid_value", "code_invalid", "origin_eu_eea_ch", "procedure_relief"]);
    expect(classifyRow(row("2027-02-01", 0.005), index).excludedBy).toEqual(["invalid_value"]); // not whole pence
  });
});

describe("monthlyChecks (look-back test)", () => {
  // HMRC: "The CBAM goods were imported on 5 May 2027, 3 June 2027 and 1 January 2028.
  // The total value of those CBAM goods on 1 January 2028 is £70,000."
  const hmrc = [row("2027-05-05", 20_000), row("2027-06-03", 20_000), row("2028-01-01", 30_000)];

  it("reproduces HMRC's worked example: the total reached £50,000 on 1 January 2028", () => {
    const checks = monthlyChecks(hmrc, index, "2028-04-01");
    expect(checks).toHaveLength(16);
    const byDate = Object.fromEntries(checks.map((c) => [c.checkDate, c]));
    expect(byDate["2027-12-01"]).toMatchObject({ totalPence: 4_000_000, reached: false, reachedOn: null });
    expect(byDate["2028-01-01"]).toMatchObject({ totalPence: 7_000_000, rowCount: 3, reached: true, reachedOn: "2028-01-01" });
    expect(byDate["2028-04-01"]).toMatchObject({ windowStart: "2027-03-31", windowEnd: "2028-04-01", totalPence: 7_000_000, reachedOn: "2028-01-01" });
    expect(firstReached(checks)).toEqual({ checkDate: "2028-01-01", reachedOn: "2028-01-01", totalPence: 7_000_000 });
    expect(resultSentence(firstReached(checks))).toBe("Based on what you entered, your total reached £50,000 on 1 January 2028.");
  });

  it("includes both end days of the window and nothing outside it", () => {
    const rows = [row("2027-03-30", 1), row("2027-03-31", 10), row("2028-04-01", 100), row("2028-04-02", 1000)];
    const c = monthlyChecks(rows, index, "2028-04-01").at(-1)!;
    expect(c.checkDate).toBe("2028-04-01");
    expect(c.totalPence).toBe(11_000);
    expect(c.rowCount).toBe(2);
  });

  it("counts the threshold as reached at exactly £50,000", () => {
    const checks = monthlyChecks([row("2027-02-10", 25_000), row("2027-02-20", 25_000)], index, "2027-03-01");
    expect(checks.at(-1)).toMatchObject({ totalPence: THRESHOLD_PENCE, reached: true, reachedOn: "2027-02-20" });
    const under = monthlyChecks([row("2027-02-10", 25_000), { ...row("2027-02-20", 0), valuePence: 2_499_999 }], index, "2027-03-01");
    expect(under.at(-1)?.reached).toBe(false);
  });

  it("only counts rows that pass the counting rules, in date order", () => {
    const rows = [
      row("2027-03-01", 40_000, { origin: "DE" }), // EU origin
      row("2027-03-02", 40_000, { code: "72022100" }), // excepted
      row("2027-03-03", 40_000, { procedure: "temporary_or_special" }),
      row("2026-12-20", 40_000), // before 1 Jan 2027
      row("2027-03-20", 30_000),
      row("2027-03-05", 30_000),
    ];
    const c = monthlyChecks(rows, index, "2027-04-01").at(-1)!;
    expect(c).toMatchObject({ totalPence: 6_000_000, rowCount: 2, reachedOn: "2027-03-20" });
  });

  it("drops imports once they leave the window", () => {
    const checks = monthlyChecks([row("2027-01-10", 30_000), row("2027-12-15", 30_000)], index, "2028-03-01");
    const byDate = Object.fromEntries(checks.map((c) => [c.checkDate, c]));
    expect(byDate["2028-01-01"]).toMatchObject({ reached: true, reachedOn: "2027-12-15" });
    expect(byDate["2028-02-01"]).toMatchObject({ windowStart: "2027-01-31", totalPence: 3_000_000, reached: false });
    expect(firstReached(checks)?.checkDate).toBe("2028-01-01");
  });

  it("only looks at checks from January 2027 and reports nothing when the total stays under £50,000", () => {
    expect(monthlyChecks([row("2027-01-05", 10)], index, "2026-12-31")).toEqual([]);
    const checks = monthlyChecks([row("2027-01-05", 49_999)], index, "2027-06-01");
    expect(firstReached(checks)).toBeNull();
    expect(resultSentence(null)).toBe("Based on what you entered, your rolling 12-month total has not reached £50,000.");
  });
});

describe("forwardTest and earliestDate", () => {
  it("reproduces HMRC's example: expecting £60,000 on 1 January 2027 for 14 January 2027", () => {
    expect(forwardTest("2027-01-01", 6_000_000)).toEqual({ applies: true, reached: true, date: "2027-01-01" });
  });

  it("applies only on or after 1 January 2027 and at £50,000 or more", () => {
    expect(forwardTest("2026-12-31", 6_000_000)).toEqual({ applies: false, reached: false, date: null });
    expect(forwardTest("2027-03-10", THRESHOLD_PENCE)).toMatchObject({ reached: true, date: "2027-03-10" });
    expect(forwardTest("2027-03-10", THRESHOLD_PENCE - 1)).toMatchObject({ applies: true, reached: false, date: null });
    expect(() => forwardTest("10/03/2027", 1)).toThrow(RangeError);
  });

  it("uses the earliest date when both tests are met", () => {
    expect(earliestDate("2028-01-01", "2027-06-15")).toEqual({ date: "2027-06-15", test: "forward" });
    expect(earliestDate("2027-02-20", "2027-06-15")).toEqual({ date: "2027-02-20", test: "look_back" });
    expect(earliestDate("2027-02-20", "2027-02-20")).toEqual({ date: "2027-02-20", test: "both" });
    expect(earliestDate(null, "2027-06-15")).toEqual({ date: "2027-06-15", test: "forward" });
    expect(earliestDate("2027-02-20", null)).toEqual({ date: "2027-02-20", test: "look_back" });
    expect(earliestDate(null, undefined)).toBeNull();
  });
});

describe("normaliseOrigin", () => {
  it("accepts 2-letter codes and EU/EEA/Swiss/UK names", () => {
    expect(normaliseOrigin(" cn ")).toBe("CN");
    expect(normaliseOrigin("Germany")).toBe("DE");
    expect(normaliseOrigin("czech  republic")).toBe("CZ");
    expect(normaliseOrigin("China")).toBeNull();
    expect(normaliseOrigin("EL")).toBe("GR");
    expect(normaliseOrigin("uk")).toBe("GB");
    expect(normaliseOrigin("xi")).toBe("XI");
    for (const o of ["EU", "eu", "EEA", "ZZ", "XX", "Europe", "European Union", ""]) expect(normaliseOrigin(o)).toBeNull();
  });

  it("knows exactly the ISO codes in the country list", () => {
    expect([...ISO_ALPHA2].sort()).toEqual(countriesFile.countries.map((c) => c.code).sort());
    expect(normaliseOrigin(3)).toBeNull();
  });
});
