import { describe, expect, it } from "vitest";
import { COUNCILS, findCouncil, regionForCouncil, REGIONS, regionWindow } from "../src/rra/regions";

describe("regions", () => {
  it("reads the nine GOV.UK windows", () => {
    expect(REGIONS).toHaveLength(9);
    expect(regionWindow("West Midlands")).toEqual({ region: "West Midlands", opens: "2026-12-15", closes: "2027-03-14" });
    expect(regionWindow("South West")).toEqual({ region: "South West", opens: "2027-08-15", closes: "2027-11-14" });
    expect(regionWindow("Wales")).toBeNull();
  });
  it("has GOV.UK's 154 councils, each in a region with a window", () => {
    expect(COUNCILS).toHaveLength(154);
    const names = new Set(REGIONS.map((r) => r.region));
    for (const c of COUNCILS) expect(names.has(c.region), c.name).toBe(true);
    expect(new Set(COUNCILS.map((c) => c.name)).size).toBe(154);
  });
});

describe("findCouncil", () => {
  it("matches printed names, ignoring case, punctuation and & vs and", () => {
    expect(findCouncil("Birmingham City Council")?.region).toBe("West Midlands");
    expect(findCouncil("birmingham city council ")?.name).toBe("Birmingham City Council");
    expect(findCouncil("Bath and North East Somerset Council")?.name).toBe("Bath & North East Somerset Council");
    expect(findCouncil("Camden")?.region).toBe("London");
  });
  it("matches without a trailing 'City Council' / 'Council'", () => {
    expect(findCouncil("Birmingham")?.name).toBe("Birmingham City Council");
    expect(regionForCouncil("Coventry")).toBe("West Midlands");
    expect(findCouncil("Windsor and Maidenhead")?.name).toBe("Royal Borough of Windsor and Maidenhead");
  });
  it("returns null for unknown or empty input", () => {
    expect(findCouncil("")).toBeNull();
    expect(findCouncil("Cardiff Council")).toBeNull();
    expect(findCouncil("Atlantis")).toBeNull();
  });
  it("does not guess the combined Bournemouth council name (TODO in regions.ts)", () => {
    expect(findCouncil("Bournemouth")?.name).toBe("Bournemouth");
    expect(findCouncil("Bournemouth, Christchurch and Poole Council")).toBeNull();
  });
});
