// The calculator page's logic, outside the browser: CSV import/export, browser storage, the result the
// page shows (HMRC's £70,000 worked example), row reasons, the code check and the add-import form.
import { describe, expect, it } from "vitest";
import goodsFile from "../src/cbam/data/cbam-goods.json";
import countriesFile from "../src/cbam/data/countries.json";
import { EU_EEA_CH, EXCLUSIONS_URL, WORK_OUT_URL, buildGoodsIndex, type GoodsFile } from "../src/cbam/calc.js";
import { buildCountries } from "../src/cbam/countries.js";
import {
  INFERRED_7204, SAMPLE_AS_OF, codeCheckView, computeResult, describeRow, makeRecord, money, parseDateText, parseMoney,
  ORIGIN_ERROR, hasFullMonthlyCheck, isOverMaxMoney, needsFullCodeText, runForward, sampleRows, validateForm, type Row,
} from "../src/cbam/logic.js";
import { MAX_ROWS, TEMPLATE_CSV, csvCell, parseCsv, readCsv, toCsv } from "../src/cbam/csv.js";
import { KEYS, cleanRow, createStore } from "../src/cbam/store.js";

const index = buildGoodsIndex(goodsFile as GoodsFile);
const countries = buildCountries(countriesFile as Parameters<typeof buildCountries>[0]);
const known = (c: string) => countries.all.some((x) => x.code === c);
let n = 0;
const newId = () => `id-${++n}`;
const row = (date: string, pounds: number, extra: Partial<Row> = {}): Row => ({
  id: newId(), date, code: "73181590", desc: "", valuePence: pounds * 100, kg: null, origin: "CN", procedure: "normal", notes: "", ...extra,
});
const describe_ = (r: Row) => describeRow(r, index, countries);

// HMRC, Work out the date you'll need to register for CBAM: "The CBAM goods were imported on 5 May 2027,
// 3 June 2027 and 1 January 2028. The total value of those CBAM goods on 1 January 2028 is £70,000."
const hmrcRows = () => [row("2027-05-05", 20_000), row("2027-06-03", 20_000), row("2028-01-01", 30_000)];

describe("countries", () => {
  it("has every ISO country plus XI, with EU/EEA/CH matching the calculator's rule list", () => {
    expect(countries.all.length).toBe(250);
    const marked = countries.all.filter((c) => c.group === "EU" || c.group === "EEA" || c.group === "CH").map((c) => c.code).sort();
    expect(marked).toEqual(Object.keys(EU_EEA_CH).sort());
    expect(countries.find("UK")).toBe("GB");
    expect(countries.find("germany")).toBe("DE");
    expect(countries.find("in")).toBe("IN");
    expect(countries.find("Narnia")).toBeNull();
    expect(countries.find("EL")).toBe("GR");
    for (const t of ["EU", "eu", "Europe", "European Union", "EEA", "ZZ"]) expect(countries.find(t)).toBeNull();
    expect(countries.name("XI")).toMatch(/Northern Ireland/);
  });
});

describe("the result the page shows", () => {
  it("reproduces HMRC's £70,000 worked example", () => {
    const r = computeResult(hmrcRows(), index, "2028-01-01");
    expect(r.check).toMatchObject({ checkDate: "2028-01-01", totalPence: 7_000_000, reached: true });
    expect(r.first).toMatchObject({ checkDate: "2028-01-01", reachedOn: "2028-01-01" });
    expect(r.sentence).toBe("Based on what you entered, your total reached £50,000 on 1 January 2028.");
    expect(r.shortfallPence).toBe(0);
    expect(r.countingCount).toBe(3);
    // A month earlier, £40,000: below the threshold, £10,000 short.
    const before = computeResult(hmrcRows(), index, "2027-12-15");
    expect(before.check).toMatchObject({ checkDate: "2027-12-01", totalPence: 4_000_000, reached: false });
    expect(before.first).toBeNull();
    expect(before.shortfallPence).toBe(1_000_000);
    expect(before.sentence).toMatch(/^Based on what you entered, your total hasn't reached £50,000/);
  });

  it("never says 'liable' and never gives a liability or return date", () => {
    for (const asOf of ["2026-12-04", "2027-12-01", "2028-01-01", "2029-01-01"]) {
      const r = computeResult(hmrcRows(), index, asOf);
      expect(r.sentence ?? "").not.toMatch(/liab|return|must register/i);
    }
  });

  it("has no total before monthly checks start, and nothing with no rows", () => {
    const r = computeResult(hmrcRows(), index, "2026-12-04");
    expect(r.beforeStart).toBe(true);
    expect(r.check).toBeNull();
    expect(computeResult([], index, "2028-01-01")).toMatchObject({ rowCount: 0, sentence: null });
  });

  it("gives the earlier date only when both tests are met", () => {
    const fw = runForward("60,000", "2027-11-20");
    if (!("forward" in fw)) throw new Error("forward test should run");
    expect(fw.forward).toMatchObject({ amountPence: 6_000_000, reached: true });
    const r = computeResult(hmrcRows(), index, "2028-01-01", fw.forward);
    expect(r.earliest?.date).toBe("2027-11-20");
    const below = runForward("49999.99", "2027-11-20");
    if (!("forward" in below)) throw new Error("forward test should run");
    expect(computeResult(hmrcRows(), index, "2028-01-01", below.forward).earliest).toBeNull();
    expect(runForward("", "2026-12-01")).toEqual({ errors: [
      ["amount", "Enter the amount you expect to import, in pounds."],
      ["from", "HMRC's forward test applies on or after 1 January 2027. Choose a start date from 1 January 2027."],
    ] });
  });

  it("works through the fake sample data", () => {
    const rows = sampleRows(newId);
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.sample && r.notes === "Sample data")).toBe(true);
    const r = computeResult(rows, index, SAMPLE_AS_OF);
    expect(r.sentence).toBe("Based on what you entered, your total reached £50,000 on 14 September 2027.");
    expect(r.check).toMatchObject({ checkDate: "2028-03-01", totalPence: 4_260_000, reached: false });
    expect(r.shortfallPence).toBe(740_000);
  });

  it("keeps a record's figures as they were", () => {
    const r = computeResult(hmrcRows(), index, "2028-01-01");
    const rec = makeRecord(r, null, "rec-1", new Date("2028-01-01T09:30:00Z"));
    expect(rec).toMatchObject({ id: "rec-1", asOf: "2028-01-01", checkDate: "2028-01-01", totalPence: 7_000_000, reached: true, first: "2028-01-01", rowCount: 3, countingCount: 3, fwd: null });
  });
});

describe("why a row doesn't count", () => {
  it("names the rule and links the HMRC page that states it", () => {
    expect(describe_(row("2027-03-01", 100, { origin: "DE" }))).toEqual({ counts: false, warnings: [], reasons: [{ text: "goods originate in the EU (Germany)", url: EXCLUSIONS_URL }] });
    expect(describe_(row("2027-03-01", 100, { origin: "NO" })).reasons[0].text).toBe("goods originate in the EEA (Norway)");
    expect(describe_(row("2027-03-01", 100, { origin: "CH" })).reasons[0].text).toBe("goods originate in Switzerland");
    expect(describe_(row("2027-03-01", 100, { origin: "XI" })).reasons[0].text).toBe("goods are of UK origin");
    expect(describe_(row("2026-12-31", 100)).reasons).toEqual([{ text: "dated before 1 January 2027", url: WORK_OUT_URL }]);
    expect(describe_(row("2027-03-01", 100, { procedure: "temporary_or_special" })).reasons[0].text).toBe("temporary admission or another special procedure");
    expect(describe_(row("2027-03-01", 100, { code: "84713000" })).reasons[0].text).toBe("commodity code isn't on HMRC's CBAM goods list");
    expect(describe_(row("2027-03-01", 100, { code: "31056000" })).reasons[0].text).toMatch(/^commodity code is an exception on HMRC's list \(Except 3105 60: /);
    expect(describe_(row("2027-03-01", 100))).toEqual({ counts: true, reasons: [], warnings: [] });
  });

  it("warns wherever HMRC's unanchored “Except 7204” row decides the result", () => {
    const d = describe_(row("2027-03-01", 100, { code: "72041000" }));
    expect(d.counts).toBe(false);
    expect(d.warnings).toEqual([INFERRED_7204]);
    expect(codeCheckView("7204 10", index).warning).toEqual(INFERRED_7204);
    expect(INFERRED_7204.url).toMatch(/^https:\/\/www\.gov\.uk\//);
  });
});

describe("commodity code check", () => {
  it("shows in scope, partial, exception, not listed and bad input", () => {
    expect(codeCheckView("7318", index)).toMatchObject({ tone: "in", title: "On HMRC's CBAM goods list" });
    expect(codeCheckView("3105", index).tone).toBe("partial");
    expect(codeCheckView("7202", index).tone).toBe("partial");
    expect(codeCheckView("8471 30 00", index)).toMatchObject({ tone: "out", notListed: true });
    expect(codeCheckView("", index)).toMatchObject({ tone: "bad", title: "Enter a commodity code to check." });
    expect(codeCheckView("73a8", index)).toMatchObject({ tone: "bad", title: "Use digits only. Spaces and dots are fine." });
    expect(codeCheckView("731", index)).toMatchObject({ tone: "bad", title: "Use 4 to 10 digits. You entered 3." });
  });
});

describe("the add-import form", () => {
  const ok = { date: "2027-02-09", code: "7318 15 90", desc: " Hex bolts ", value: "£9,800.50", kg: "1900", country: "IN", procedure: "normal", notes: "" };
  it("accepts a valid row and cleans it", () => {
    expect(validateForm(ok, countries)).toEqual({ row: { date: "2027-02-09", code: "73181590", desc: "Hex bolts", valuePence: 980_050, kg: 1900, origin: "IN", procedure: "normal", notes: "" } });
    const special = validateForm({ ...ok, procedure: "special", kg: "" }, countries);
    expect(special).toMatchObject({ row: { procedure: "temporary_or_special", kg: null } });
  });
  it("names every bad field", () => {
    const res = validateForm({ ...ok, date: "", code: "7318", value: "0", kg: "lots", country: "" }, countries);
    if (!("errors" in res)) throw new Error("should fail");
    expect(res.errors.map(([f]) => f)).toEqual(["date", "code", "value", "kg", "country"]);
  });
  it("rejects an origin that isn't a known country, in the form and in CSV, and never counts it (Rigel M-1)", () => {
    for (const country of ["EU", "Europe", "ZZ"]) {
      expect(validateForm({ ...ok, country }, countries)).toEqual({ errors: [["country", ORIGIN_ERROR]] });
    }
    expect(validateForm({ ...ok, country: "" }, countries)).toEqual({ errors: [["country", "Choose the country of origin."]] });
    expect(validateForm({ ...ok, country: "EL" }, countries)).toMatchObject({ row: { origin: "GR" } });
    const csv = [
      "tax_point_date,commodity_code,value_gbp,origin_country,procedure",
      "2027-02-09,73181590,60000,EU,normal",
      "2027-02-09,73181590,60000,Europe,normal",
      "2027-02-09,73181590,60000,ZZ,normal",
      "2027-02-09,73181590,60000,,normal",
      "2027-02-09,73181590,60000,EL,Normal",
    ].join("\n");
    const res = readCsv(csv, countries);
    if ("fileError" in res) throw new Error(res.fileError);
    expect(res.errors).toEqual([
      `Row 2: the country “EU” isn't recognised. ${ORIGIN_ERROR}`,
      `Row 3: the country “Europe” isn't recognised. ${ORIGIN_ERROR}`,
      `Row 4: the country “ZZ” isn't recognised. ${ORIGIN_ERROR}`,
      `Row 5: the country of origin is empty. ${ORIGIN_ERROR}`,
    ]);
    expect(res.rows).toEqual([expect.objectContaining({ origin: "GR", procedure: "normal" })]);
    // Greece is EU origin, so the one row that imported doesn't count either.
    expect(computeResult(res.rows.map((r) => ({ ...r, id: newId() })) as Row[], index, "2027-03-01")).toMatchObject({ countingCount: 0 });
  });

  it("counts the rows left out because their code needs the full code (Rigel minor 9)", () => {
    const rows = [row("2027-02-09", 9_800), row("2027-02-10", 1_200, { code: "7202" }), row("2027-02-11", 300, { code: "720299" })];
    const r = computeResult(rows, index, "2027-03-01");
    expect(r.needsFullCode).toEqual({ count: 2, pence: 150_000 });
    expect(needsFullCodeText(r)).toBe("2 imports worth £1,500 are left out because their commodity codes need the full 8 or 10 digits. Edit those rows to check them.");
    expect(needsFullCodeText(computeResult(rows.slice(0, 2), index, "2027-03-01"))).toBe("1 import worth £1,200 is left out because its commodity code needs the full 8 or 10 digits. Edit that row to check it.");
    expect(needsFullCodeText(computeResult(hmrcRows(), index, "2028-01-01"))).toBeNull();
  });

  it("counts a short-code row only when a full code could make it count (Rigel N-2)", () => {
    const short = { code: "7202" };
    const left = [
      row("2027-02-10", 1, { ...short, origin: "DE" }),          // EU origin
      row("2027-02-10", 2, { ...short, origin: "ZZ" }),          // unknown origin
      row("2027-02-10", 4, { ...short, origin: "" }),            // no origin
      row("2026-06-01", 9_800, short),                           // before 1 January 2027
      row("2027-02-10", 8, { ...short, procedure: "temporary_or_special" }),
      row("2027-04-01", 16, short),                              // after the as-of date
    ];
    const kept = row("2027-02-11", 300, short);
    const r = computeResult([...left, kept, row("2027-02-09", 9_800)], index, "2027-03-01");
    expect(r.needsFullCode).toEqual({ count: 1, pence: 30_000 });
    expect(needsFullCodeText(r)).toBe("1 import worth £300 is left out because its commodity code needs the full 8 or 10 digits. Edit that row to check it.");
    expect(computeResult(left, index, "2027-03-01").needsFullCode).toEqual({ count: 0, pence: 0 });
    // A row dated on the as-of date itself is included.
    expect(computeResult([row("2027-03-01", 5, short)], index, "2027-03-01").needsFullCode).toEqual({ count: 1, pence: 500 });
  });

  it("says when an amount is over £1bn instead of calling it not above £0", () => {
    expect(isOverMaxMoney("1,000,000,001")).toBe(true);
    expect(isOverMaxMoney("1000000000")).toBe(false);
    expect(isOverMaxMoney("99999999999999")).toBe(true);
    expect(isOverMaxMoney("abc")).toBe(false);
    const big = validateForm({ ...ok, value: "£2,000,000,000" }, countries);
    expect(big).toEqual({ errors: [["value", "Enter an amount up to £1,000,000,000."]] });
    expect(validateForm({ ...ok, value: "1000000000" }, countries)).toMatchObject({ row: { valuePence: 100_000_000_000 } });
    expect(runForward("5000000000", "2027-11-20")).toEqual({ errors: [["amount", "Enter an amount up to £1,000,000,000."]] });
    const res = readCsv("tax_point_date,commodity_code,value_gbp,origin_country,procedure\n2027-02-09,73181590,1500000000,IN,normal", countries);
    if ("fileError" in res) throw new Error(res.fileError);
    expect(res.errors).toEqual(["Row 2: the value “1500000000” is over £1,000,000,000. Check it's in pounds, not pence."]);
  });
  it("parses money and dates the way people type them", () => {
    expect(parseMoney("12,500")).toBe(1_250_000);
    expect(parseMoney("£ 12 500.5")).toBe(1_250_050);
    expect(parseMoney("-5")).toBeNull();
    expect(parseMoney("1000000001")).toBeNull();
    expect(parseDateText("09/02/2027")).toBe("2027-02-09");
    expect(parseDateText("31/02/2027")).toBeNull();
    expect(money(980_050)).toBe("£9,800.50");
    expect(money(5_000_000)).toBe("£50,000");
  });
});

describe("CSV import", () => {
  it("parses quotes, CRLF, a BOM, semicolons and blank lines", () => {
    expect(parseCsv('﻿a,b\r\n"x, ""y""",2\r\n\r\n')).toEqual([["a", "b"], ['x, "y"', "2"]]);
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv('a\n"line1\nline2"')).toEqual([["a"], ["line1\nline2"]]);
  });

  it("reads the template's two example rows", () => {
    const res = readCsv(TEMPLATE_CSV, countries);
    if ("fileError" in res) throw new Error(res.fileError);
    expect(res.total).toBe(2);
    expect(res.errors).toEqual([]);
    expect(res.rows[0]).toMatchObject({ date: "2027-02-09", code: "73181590", valuePence: 980_000, kg: 1900, origin: "IN", procedure: "normal" });
  });

  it("reports each bad row by its spreadsheet row number and keeps the good ones", () => {
    const csv = [
      "Tax point date,Commodity code,Value GBP,Origin country,Procedure",
      "09/02/2027,7318 15 90,\"9,800\",India,normal",
      "2027-02-30,7318,abc,Narnia,maybe",
      ",,,,",
      "2027-03-01,73181590,100,DE,temporary admission",
    ].join("\n");
    const res = readCsv(csv, countries);
    if ("fileError" in res) throw new Error(res.fileError);
    expect(res.total).toBe(3);
    expect(res.rows).toHaveLength(2);
    expect(res.rows[1]).toMatchObject({ origin: "DE", procedure: "temporary_or_special" });
    expect(res.errors).toEqual([
      "Row 3: the date “2027-02-30” isn't a real date. Use YYYY-MM-DD or DD/MM/YYYY.",
      "Row 3: the commodity code “7318” has 4 digits. Use 8 to 10 digits.",
      "Row 3: the value “abc” isn't an amount above £0. Enter pounds, like 12500 or 12,500.50.",
      "Row 3: the country “Narnia” isn't recognised. Enter the country of origin as a 2-letter code, for example DE.",
      "Row 3: the procedure “maybe” isn't recognised. Use normal, or special for temporary admission or another special procedure.",
    ]);
  });

  it("rejects files it can't use, with a reason", () => {
    expect(readCsv("", countries)).toEqual({ fileError: "That file is empty. Download the template to see the layout." });
    expect(readCsv("date,value\n1,2", countries)).toMatchObject({ fileError: expect.stringMatching(/^Your file is missing these columns: tax_point_date, commodity_code, value_gbp, origin_country, procedure\./) });
    expect(readCsv("tax_point_date,commodity_code,value_gbp,origin_country,procedure\n", countries)).toMatchObject({ fileError: expect.stringMatching(/no imports/) });
    const big = "tax_point_date,commodity_code,value_gbp,origin_country,procedure\n" + "2027-02-09,73181590,1,IN,normal\n".repeat(MAX_ROWS + 1);
    expect(readCsv(big, countries)).toMatchObject({ fileError: expect.stringMatching(/2,001 rows/) });
  });
});

describe("CSV export", () => {
  it("defuses spreadsheet formulas and quotes when needed", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("+44")).toBe("'+44");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@sum")).toBe("'@sum");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(1900)).toBe("1900");
  });

  it("round-trips through the importer, sorted by date, with why each row doesn't count", () => {
    const rows = [
      row("2027-06-03", 20_000, { desc: "Bolts, \"M8\"", notes: "=cmd", kg: 12.5 }),
      row("2027-05-05", 9_800.5, { origin: "DE", procedure: "temporary_or_special" }),
    ];
    const text = toCsv(rows, describe_);
    const lines = text.trim().split("\r\n");
    expect(lines[0]).toBe("tax_point_date,commodity_code,description,value_gbp,net_kg,origin_country,procedure,notes,counts_toward_threshold,reason_if_not");
    expect(lines[1]).toBe("2027-05-05,73181590,,9800.50,,DE,special,,no,goods originate in the EU (Germany); temporary admission or another special procedure");
    expect(lines[2]).toBe("2027-06-03,73181590,\"Bolts, \"\"M8\"\"\",20000,12.5,CN,normal,'=cmd,yes,");
    const back = readCsv(text, countries);
    if ("fileError" in back) throw new Error(back.fileError);
    expect(back.errors).toEqual([]);
    expect(back.rows).toEqual([
      { date: "2027-05-05", code: "73181590", desc: "", valuePence: 980_050, kg: null, origin: "DE", procedure: "temporary_or_special", notes: "" },
      { date: "2027-06-03", code: "73181590", desc: 'Bolts, "M8"', valuePence: 2_000_000, kg: 12.5, origin: "CN", procedure: "normal", notes: "'=cmd" },
    ]);
  });
});

describe("browser storage", () => {
  class FakeStorage {
    data = new Map<string, string>();
    getItem(k: string) { return this.data.get(k) ?? null; }
    setItem(k: string, v: string) { this.data.set(k, v); }
    removeItem(k: string) { this.data.delete(k); }
  }
  const failing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); }, removeItem() { throw new Error("denied"); } };

  it("saves, loads and deletes everything", () => {
    const s = new FakeStorage();
    const store = createStore(s, known);
    const rows = hmrcRows();
    const rec = makeRecord(computeResult(rows, index, "2028-01-01"), null, "rec-1", new Date("2028-01-01T09:00:00Z"));
    expect(store.saveRows(rows)).toBe(true);
    expect(store.saveRecords([rec])).toBe(true);
    expect([...s.data.keys()].sort()).toEqual([KEYS.records, KEYS.rows]);

    const again = createStore(s, known); // a fresh page load
    expect(again.loadRows()).toEqual(rows);
    expect(again.loadRecords()).toEqual([rec]);
    expect(again.blocked()).toBe(false);

    expect(again.deleteAll()).toBe(true);
    expect(s.data.size).toBe(0);
    expect(again.loadRows()).toEqual([]);
    expect(createStore(s, known).loadRecords()).toEqual([]);
  });

  it("drops stored rows it can't trust and survives corrupt JSON", () => {
    const s = new FakeStorage();
    const good = row("2027-02-01", 100);
    s.setItem(KEYS.rows, JSON.stringify([good, { ...good, id: "x", valuePence: -1 }, { ...good, id: "y", origin: "ZZ" }, "junk", null]));
    s.setItem(KEYS.records, "{not json");
    const store = createStore(s, known);
    expect(store.loadRows()).toEqual([good]);
    expect(store.loadRecords()).toEqual([]);
    expect(store.blocked()).toBe(true);
  });

  it("cleans each stored field", () => {
    const base = { id: "a", date: "2027-02-01", code: "73181590", valuePence: 100, origin: "IN", procedure: "normal" };
    expect(cleanRow(base, known)).toEqual({ ...base, desc: "", kg: null, notes: "" });
    expect(cleanRow({ ...base, desc: "x".repeat(500), kg: -1, sample: true }, known)).toMatchObject({ desc: "x".repeat(200), kg: null, sample: true });
    expect(cleanRow({ ...base, date: "2027-02-30" }, known)).toBeNull();
    expect(cleanRow({ ...base, code: "7318" }, known)).toBeNull();
    expect(cleanRow({ ...base, procedure: "other" }, known)).toBeNull();
    expect(cleanRow({ ...base, valuePence: 1.5 }, known)).toBeNull();
    expect(cleanRow({ ...base, id: "" }, known)).toBeNull();
  });

  it("keeps working from memory when the browser blocks storage", () => {
    const store = createStore(failing, known);
    expect(store.loadRows()).toEqual([]);
    const rows = hmrcRows();
    expect(store.saveRows(rows)).toBe(false);
    expect(store.loadRows()).toEqual(rows);
    expect(store.blocked()).toBe(true);
    expect(store.deleteAll()).toBe(false);
    expect(store.loadRows()).toEqual([]);

    const none = createStore(null, known);
    expect(none.blocked()).toBe(true);
    expect(none.saveRows(rows)).toBe(false);
    expect(none.loadRows()).toEqual(rows);
  });
});

describe("the records vault offer", () => {
  const rec = (rows: Row[], asOf: string) => makeRecord(computeResult(rows, index, asOf), null, newId(), new Date("2027-03-01T09:00:00Z"));
  it("waits until a full monthly check is recorded", () => {
    expect(hasFullMonthlyCheck([])).toBe(false);
    expect(hasFullMonthlyCheck(undefined as never)).toBe(false);
    // Recorded with no imports, or before the monthly checks start: not yet.
    expect(hasFullMonthlyCheck([rec([], "2027-03-01")])).toBe(false);
    expect(hasFullMonthlyCheck([rec(hmrcRows(), "2026-12-04")])).toBe(false);
    // The first recorded monthly check with imports, whether it's below or at £50,000.
    expect(hasFullMonthlyCheck([rec([row("2027-02-09", 9_800)], "2027-03-01")])).toBe(true);
    expect(hasFullMonthlyCheck([rec([], "2027-03-01"), rec(hmrcRows(), "2028-01-01")])).toBe(true);
    // A record whose imports all fail to count still had a full monthly check run.
    expect(hasFullMonthlyCheck([rec([row("2027-02-09", 9_800, { origin: "DE" })], "2027-03-01")])).toBe(true);
  });
});
