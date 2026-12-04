import { describe, expect, it } from "vitest";
import { formatPounds, proRatedFee } from "../src/rra/fee";

describe("GOV.UK pro-rated fee", () => {
  it("matches GOV.UK example 1: registered 15 December 2026 → £5.34", () => {
    const f = proRatedFee("2026-12-15");
    expect(f).toMatchObject({ yearLength: 365, remainingDays: 365, freeDays: 335, nextRenewal: "2027-12-15", pence: 534 });
    expect(formatPounds(f.pence)).toBe("£5.34");
  });
  it("matches GOV.UK example 2: registered 25 June 2027 → £39.60", () => {
    const f = proRatedFee("2027-06-25");
    expect(f).toMatchObject({ yearLength: 366, remainingDays: 366, freeDays: 143, nextRenewal: "2028-06-25", pence: 3960 });
    expect(formatPounds(f.pence)).toBe("£39.60");
  });
  it("rounds down, never up", () => {
    // 6500 × 30 / 365 = 534.24…; 6500 × 223 / 366 = 3960.38… — and one that would round up:
    const f = proRatedFee("2027-11-14"); // 1 free day, 365 chargeable of 366 (renewal 14 Nov 2028)
    expect(f.yearLength).toBe(366);
    expect(f.pence).toBe(Math.floor((6500 * 365) / 366)); // 6482.24… → 6482
  });
  it("charges the full £65 when the first registration is on or after 15 November 2027", () => {
    expect(proRatedFee("2027-11-15").pence).toBe(6500);
    expect(proRatedFee("2029-03-01").pence).toBe(6500);
  });
  it("charges nothing when the whole first year is before charging starts", () => {
    expect(proRatedFee("2026-11-15").pence).toBe(0);
    expect(proRatedFee("2026-10-01").pence).toBe(0);
  });
  it("pro-rates a landlord's later property to the shared renewal date", () => {
    // First property 15 Dec 2026 (renewal 15 Dec 2027); second registered 1 Dec 2027.
    const f = proRatedFee("2027-12-01", "2026-12-15");
    expect(f).toMatchObject({ previousRenewal: "2026-12-15", nextRenewal: "2027-12-15", yearLength: 365, remainingDays: 14, freeDays: 0 });
    expect(f.pence).toBe(Math.floor((6500 * 14) / 365)); // £2.49
    // Registered in a later year: the renewal cycle moves on.
    expect(proRatedFee("2028-01-10", "2026-12-15")).toMatchObject({ previousRenewal: "2027-12-15", nextRenewal: "2028-12-15", remainingDays: 340 });
  });
  it("formats pence as pounds", () => {
    expect(formatPounds(0)).toBe("£0.00");
    expect(formatPounds(6500)).toBe("£65.00");
    expect(formatPounds(123456)).toBe("£1234.56");
  });
});
