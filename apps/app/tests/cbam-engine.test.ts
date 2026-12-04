// The vault and the calculator must give the same monthly result for the same rows. The calculator's
// side is worked out here straight from its modules (src/cbam/*.js) with its own goods index; the
// vault's side goes through the API: rows stored in D1 (by sample, CSV upload or the add form), read
// back, and the result returned by GET /log.
import { describe, expect, it } from "vitest";
import { buildGoodsIndex } from "../../../src/cbam/calc.js";
import { buildCountries } from "../../../src/cbam/countries.js";
import { readCsv, toCsv } from "../../../src/cbam/csv.js";
import { computeResult, describeRow, sampleRows, SAMPLE_AS_OF } from "../../../src/cbam/logic.js";
import goods from "../../../src/cbam/data/cbam-goods.json";
import countries from "../../../src/cbam/data/countries.json";
import { harness } from "./cbam-harness";

const index = buildGoodsIndex(goods as any);
const C = buildCountries(countries as any);
const calculator = (rows: any[], asOf: string) => computeResult(rows, index, asOf, null);
/** The parts of a result that the page and a saved check show. */
const core = (r: any) => ({
  rowCount: r.rowCount, countingCount: r.countingCount, asOf: r.asOf, beforeStart: r.beforeStart, check: r.check, checks: r.checks,
  first: r.first, sentence: r.sentence, shortfallPence: r.shortfallPence, needsFullCode: r.needsFullCode,
});
const AS_OF = ["2026-12-15", "2027-01-01", "2027-06-30", "2027-12-01", SAMPLE_AS_OF, "2029-01-01"];

describe("server and calculator agree", () => {
  it("on the calculator's sample rows, for every as-of date", async () => {
    const h = harness();
    const a = await h.signup();
    expect((await h.call("/log/sample", h.as(a, { method: "POST" }))).status).toBe(200);
    const rows = sampleRows(() => "x");
    for (const asOf of AS_OF) {
      const server = (await h.call(`/log?as_of=${asOf}`, { cookie: a.cookie })).data.result;
      expect(core(server)).toEqual(core(calculator(rows, asOf)));
    }
    // The sample reaches the threshold by the sample's own as-of date (a useful check that the test bites).
    expect((await h.call(`/log?as_of=${SAMPLE_AS_OF}`, { cookie: a.cookie })).data.result.first).not.toBeNull();
  });

  it("on a calculator export uploaded to the vault, including rows that don't count", async () => {
    const h = harness();
    const a = await h.signup();
    const extra = [
      { id: "e1", date: "2027-04-02", code: "73182200", desc: "Washers (fake)", valuePence: 500000, kg: null, origin: "CN", procedure: "normal", notes: "" },
      { id: "e2", date: "2027-05-10", code: "72104900", desc: "From Norway (fake)", valuePence: 2500000, kg: 4000, origin: "NO", procedure: "normal", notes: "" },
      { id: "e3", date: "2027-05-11", code: "76042100", desc: "Special procedure (fake)", valuePence: 1200000, kg: 900, origin: "VN", procedure: "temporary_or_special", notes: "" },
      { id: "e4", date: "2027-07-01", code: "01012100", desc: "Not CBAM goods (fake)", valuePence: 900000, kg: 10, origin: "TR", procedure: "normal", notes: "" },
    ];
    const rows = [...sampleRows(() => "s"), ...extra];
    const csv = toCsv(rows as any, (r: any) => describeRow(r, index, C));
    const parsed = readCsv(csv, C) as any;
    expect(parsed.errors).toEqual([]);
    const up = await h.call("/log/import?mode=replace", h.as(a, { raw: csv }));
    expect(up.status).toBe(200);
    expect(up.data.added).toBe(rows.length);
    for (const asOf of AS_OF) {
      const server = (await h.call(`/log?as_of=${asOf}`, { cookie: a.cookie })).data.result;
      expect(core(server)).toEqual(core(calculator(parsed.rows, asOf)));
      expect(core(server)).toEqual(core(calculator(rows, asOf)));
    }
    const log = (await h.call("/log", { cookie: a.cookie })).data.rows;
    expect(log.find((r: any) => r.origin === "NO").counts).toBe(false);
    expect(log.find((r: any) => r.procedure === "temporary_or_special").counts).toBe(false);
  });

  it("on rows typed into the add form", async () => {
    const h = harness();
    const a = await h.signup();
    const typed = [
      { date: "2027-02-01", code: "7208 51 20", desc: "Plate (fake)", value: "30,000.50", kg: "12000", country: "Turkey", procedure: "normal", notes: "" },
      { date: "2027-03-01", code: "76061291", desc: "Sheet (fake)", value: "25000", kg: "", country: "CN", procedure: "normal", notes: "PO 17" },
    ];
    for (const t of typed) expect((await h.call("/log/rows", h.as(a, { body: t }))).status).toBe(201);
    const back = (await h.call("/log", { cookie: a.cookie })).data;
    const rows = back.rows.map((r: any) => ({ id: String(r.id), date: r.date, code: r.code, desc: r.desc, valuePence: r.valuePence, kg: r.kg, origin: r.origin, procedure: r.procedure, notes: r.notes }));
    expect(rows.map((r: any) => r.valuePence)).toEqual([3000050, 2500000]);
    for (const asOf of ["2027-03-01", "2027-04-01"]) {
      const server = (await h.call(`/log?as_of=${asOf}`, { cookie: a.cookie })).data.result;
      expect(core(server)).toEqual(core(calculator(rows, asOf)));
    }
    expect((await h.call("/log?as_of=2027-04-01", { cookie: a.cookie })).data.result.first.reachedOn).toBe("2027-03-01");
  });
});
