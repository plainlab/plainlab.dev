import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS build script without types
import { loadData, seedSql, submitBeforeQuote } from "../scripts/short-lets-seed-sql.mjs";
import { createD1 } from "./d1-sqlite.mjs";

const { councils, register } = loadData();

describe("short-lets seed migration", () => {
  it("matches the bundled council and register data (run `npm run app:shortlets:seed` after changing the JSON)", () => {
    expect(readFileSync("apps/app/migrations/short-lets/0002_seed.sql", "utf8")).toBe(seedSql(councils, register));
  });

  it("loads 32 councils, 5 verified, each keeping its source and checked date", () => {
    const db = createD1("apps/app/migrations/short-lets");
    const rows = db.raw.prepare("SELECT * FROM scot_councils ORDER BY name").all() as Record<string, any>[];
    expect(rows).toHaveLength(32);
    expect(rows.filter((r) => r.verified === 1).map((r) => r.name)).toEqual(["Argyll and Bute Council", "Dundee City Council", "Edinburgh Council", "Fife Council", "Highland Council"]);
    for (const r of rows) {
      expect(r.list_source_url).toBe("https://www.mygov.scot/short-term-let-licences/apply");
      expect(r.list_checked_on).toBe("2026-12-04");
      expect(r.licensing_url).toMatch(/^https?:\/\//);
      if (r.verified) {
        expect(r.checked_on).toBe("2026-12-04");
        const quotes = JSON.parse(r.quotes_json);
        expect(quotes.length).toBeGreaterThanOrEqual(3);
        for (const q of quotes) expect(q.url).toMatch(/^https:\/\//);
      } else {
        expect(r.quotes_json).toBeNull();
      }
    }
    const glasgow = rows.find((r) => r.name === "Glasgow City Council")!;
    expect(glasgow.verified).toBe(0);
    expect(glasgow.note).toBeTruthy();
  });

  it("marks 'submit before your expiry date' only for councils whose own quote says so", () => {
    const flagged = Object.fromEntries(councils.councils.filter((c: any) => c.verified).map((c: any) => [c.name, submitBeforeQuote(c.verified)]));
    // Dundee's page says renewals are accepted "up to 3 months in advance of expiry": not a submit-before rule.
    expect(flagged).toEqual({ "Argyll and Bute Council": 0, "Dundee City Council": null, "Edinburgh Council": 1, "Fife Council": 0, "Highland Council": 2 });
    const edinburgh = councils.councils.find((c: any) => c.name === "Edinburgh Council").verified;
    expect(edinburgh.quotes[1].text).toMatch(/must be made before any existing licence expires/);
  });

  it("seeds today's England register entry quoted from GOV.UK", () => {
    const db = createD1("apps/app/migrations/short-lets");
    const rows = db.raw.prepare("SELECT * FROM register_updates").all() as Record<string, any>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      noted_on: "2026-12-04",
      url: "https://www.gov.uk/guidance/letting-out-a-self-catering-holiday-home-in-england-rules-and-regulations",
      page_updated: "2026-10-02",
      checked_on: "2026-12-04",
    });
    expect(rows[0].quote).toContain("It is expected to begin in March 2027.");
    expect(rows[0].said).toContain("expected to begin in March 2027");
  });
});
