import { describe, expect, it } from "vitest";
import { addDays, addYears, daysBetween, formatLongDate, isISODate, londonToday, parseLongDate, parseUserDate } from "../src/shared/dates";

describe("dates", () => {
  it("accepts only real YYYY-MM-DD dates", () => {
    expect(isISODate("2027-02-28")).toBe(true);
    expect(isISODate("2028-02-29")).toBe(true);
    for (const bad of ["2027-02-29", "2027-13-01", "2027-1-01", "27-01-01", "", null, 20270101]) expect(isISODate(bad)).toBe(false);
  });
  it("reads UK DD/MM/YYYY input", () => {
    expect(parseUserDate("5/1/2027")).toBe("2027-01-05");
    expect(parseUserDate(" 2027-01-05 ")).toBe("2027-01-05");
    expect(parseUserDate("31/02/2027")).toBeNull();
    expect(parseUserDate("01-05-2027")).toBeNull();
  });
  it("reads and writes GOV.UK long dates", () => {
    expect(parseLongDate("15 December 2026")).toBe("2026-12-15");
    expect(() => parseLongDate("15 Decembre 2026")).toThrow();
    expect(formatLongDate("2027-03-14")).toBe("14 March 2027");
  });
  it("counts days across month ends, leap days and clock changes", () => {
    expect(daysBetween("2026-12-15", "2027-11-15")).toBe(335);
    expect(daysBetween("2027-06-25", "2027-11-15")).toBe(143);
    expect(daysBetween("2027-03-27", "2027-03-29")).toBe(2); // BST starts 28 Mar 2027
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
  });
  it("adds years, moving 29 February to 28 February", () => {
    expect(addYears("2026-12-15", 1)).toBe("2027-12-15");
    expect(addYears("2028-02-29", 1)).toBe("2029-02-28");
  });
  it("uses the England calendar for today", () => {
    expect(londonToday(Date.parse("2027-06-30T23:30:00Z"))).toBe("2027-07-01"); // BST
    expect(londonToday(Date.parse("2027-01-31T23:30:00Z"))).toBe("2027-01-31"); // GMT
  });
});
