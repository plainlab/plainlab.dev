import { describe, expect, it } from "vitest";
import { normaliseLandlordNumber, normalisePostcode, normalisePropertyNumber, validateLandlord, validateProperty, validateStatusFields } from "../src/rra/validate";

const TODAY = "2027-01-20";
const prop = { address: "12 Example Road", postcode: "b1 1aa", council: "Birmingham City Council", let_status: "let" };

describe("registration numbers", () => {
  it("accepts L-XXXX-XXXX and P-XXXX-XXXX, normalising case and spaces", () => {
    expect(normaliseLandlordNumber("l-1234-ab12")).toBe("L-1234-AB12");
    expect(normaliseLandlordNumber(" L-1234- 5678 ")).toBe("L-1234-5678");
    expect(normalisePropertyNumber("P-0000-9999")).toBe("P-0000-9999");
    expect(normaliseLandlordNumber("")).toBeNull();
  });
  it.each(["L1234-5678", "L-123-5678", "L-12345-678", "P-1234-5678", "L-1234-5678-9", "L-12_4-5678"])("rejects landlord number %s", (v) => {
    expect(normaliseLandlordNumber(v)).toBe(false);
  });
  it("does not accept a landlord number as a property number", () => {
    expect(normalisePropertyNumber("L-1234-5678")).toBe(false);
  });
});

describe("postcodes", () => {
  it.each([["b11aa", "B1 1AA"], ["SW1A 2AA", "SW1A 2AA"], ["cv1  2ab", "CV1 2AB"], ["M1 1AE", "M1 1AE"]])("%s → %s", (i, o) => {
    expect(normalisePostcode(i)).toBe(o);
  });
  it.each(["", "B1", "12345", "B1 1A", "BB1A 1AA1"])("rejects %s", (v) => expect(normalisePostcode(v)).toBeNull());
});

describe("validateLandlord", () => {
  it("cleans a valid landlord", () => {
    expect(validateLandlord({ name: "  Sam   Patel ", email: "Sam@Example.co.uk", phone: "", landlord_number: "l-1234-5678" })).toEqual({
      ok: true,
      value: { name: "Sam Patel", email: "sam@example.co.uk", phone: null, landlord_number: "L-1234-5678" },
    });
  });
  it("reports each bad field", () => {
    const r = validateLandlord({ name: "", email: "nope", phone: "call me", landlord_number: "123" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["email", "landlord_number", "name", "phone"]);
  });
});

describe("validateProperty", () => {
  it("derives the region from the council and defaults to Not started", () => {
    const r = validateProperty(prop, TODAY);
    expect(r).toEqual({
      ok: true,
      value: { address: "12 Example Road", postcode: "B1 1AA", council: "Birmingham City Council", region: "West Midlands", let_status: "let", notes: null, status: "not_started", registered_on: null, property_number: null, record_completed_on: null },
    });
  });
  it("rejects councils that aren't on GOV.UK's list", () => {
    const r = validateProperty({ ...prop, council: "Cardiff Council" }, TODAY);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.council).toMatch(/Find your local council/);
  });
  it("accepts let status words with spaces", () => {
    const r = validateProperty({ ...prop, let_status: "Becoming let" }, TODAY);
    expect(r.ok && r.value.let_status).toBe("becoming_let");
    expect(validateProperty({ ...prop, let_status: "vacant" }, TODAY).ok).toBe(false);
  });
});

describe("validateStatusFields", () => {
  it("needs a registration date for Property registered; P-number optional", () => {
    expect(validateStatusFields({ status: "property_registered" }, TODAY)).toMatchObject({ ok: false, errors: { registered_on: expect.any(String) } });
    expect(validateStatusFields({ status: "property_registered", registered_on: "10/01/2027" }, TODAY)).toEqual({
      ok: true,
      value: { status: "property_registered", registered_on: "2027-01-10", property_number: null, record_completed_on: null },
    });
    expect(validateStatusFields({ status: "property_registered", registered_on: "2027-01-10", property_number: "P-1" }, TODAY).ok).toBe(false);
  });
  it("needs a completion date on or after registration for Record complete", () => {
    expect(validateStatusFields({ status: "record_complete", registered_on: "2027-01-10" }, TODAY).ok).toBe(false);
    expect(validateStatusFields({ status: "record_complete", registered_on: "2027-01-10", record_completed_on: "2027-01-09" }, TODAY).ok).toBe(false);
    expect(validateStatusFields({ status: "record_complete", registered_on: "2027-01-10", record_completed_on: "2027-01-12" }, TODAY).ok).toBe(true);
  });
  it("rejects future dates and unknown statuses", () => {
    expect(validateStatusFields({ status: "property_registered", registered_on: "2027-01-21" }, TODAY).ok).toBe(false);
    expect(validateStatusFields({ status: "registered" }, TODAY).ok).toBe(false);
  });
  it("rejects a registered date before GOV.UK's register opens on 15 December 2026 (QA F5)", () => {
    for (const d of ["01/12/2026", "2026-12-14"]) {
      expect(validateStatusFields({ status: "property_registered", registered_on: d }, TODAY)).toEqual({
        ok: false,
        errors: { registered_on: "GOV.UK's register opens on 15 December 2026. Check the date." },
      });
    }
    expect(validateStatusFields({ status: "property_registered", registered_on: "2026-12-15" }, TODAY).ok).toBe(true);
    expect(validateProperty({ address: "1 A Road", postcode: "B1 1AA", council: "Birmingham", let_status: "let", status: "property_registered", registered_on: "2026-12-01" }, TODAY).ok).toBe(false);
  });
  it("drops later-step fields when the status is an earlier step", () => {
    expect(validateStatusFields({ status: "agent_link_received", registered_on: "2027-01-10", property_number: "P-1234-5678", record_completed_on: "2027-01-12" }, TODAY)).toEqual({
      ok: true,
      value: { status: "agent_link_received", registered_on: null, property_number: null, record_completed_on: null },
    });
  });
});
