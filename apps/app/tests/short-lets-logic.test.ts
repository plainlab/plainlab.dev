import { describe, expect, it } from "vitest";
import { councilCard, NO_PAGE_DATE, pageDates, type CouncilRow } from "../src/short-lets/council";
import { buildCsv, buildIcs, foldLine, icsText, type ExportProperty } from "../src/short-lets/exports";
import { ALL_GUIDANCE_URLS, guidanceFor } from "../src/short-lets/guidance";
import { dashboardSummary, datesFor, isDue, shortDate, sortProperties, statusFor } from "../src/short-lets/status";
import { normalisePostcode, validateLicence, validateProperty } from "../src/short-lets/validate";

const TODAY = "2026-12-04";

describe("days left and 'due in 90 days'", () => {
  it("labels every date with words and a key", () => {
    expect(statusFor(null, TODAY)).toEqual({ key: "none", badge: "No date entered", detail: "", days: null });
    expect(statusFor("2026-11-20", TODAY)).toEqual({ key: "passed", badge: "Date passed", detail: "Passed 14 days ago", days: -14 });
    expect(statusFor("2026-12-03", TODAY).detail).toBe("Passed 1 day ago");
    expect(statusFor("2026-12-04", TODAY)).toEqual({ key: "soon", badge: "Due in 90 days", detail: "Today", days: 0 });
    expect(statusFor("2026-12-05", TODAY).detail).toBe("1 day left");
    expect(statusFor("2027-01-18", TODAY)).toEqual({ key: "soon", badge: "Due in 90 days", detail: "45 days left", days: 45 });
  });
  it("puts day 90 inside the window and day 91 outside", () => {
    expect(statusFor("2027-03-04", TODAY)).toMatchObject({ key: "soon", days: 90 });
    expect(statusFor("2027-03-05", TODAY)).toMatchObject({ key: "later", badge: "More than 90 days", days: 91 });
  });
  it("counts across a clock change and a leap day in whole days", () => {
    expect(statusFor("2027-03-29", "2027-03-27").days).toBe(2);
    expect(statusFor("2028-03-01", "2028-02-28").days).toBe(2);
  });
  it("uses the earliest date as next, includes passed dates in 'due', and sorts no-date properties last", () => {
    const a = { id: 1, name: "Pine Lodge", licence: { status: "renewal" as const, licence_number: "X", issue_date: null, expiry_date: "2026-12-21", renewal_submitted_on: "2026-11-28" }, certificates: [] };
    const b = { id: 2, name: "Mill House", licence: null, certificates: [{ kind: "gas" as const, due_date: "2026-11-20", note: null }, { kind: "eicr" as const, due_date: "2028-02-01", note: null }] };
    const c = { id: 3, name: "Harbour Flat", licence: { status: "licensed" as const, licence_number: "Y", issue_date: null, expiry_date: "2028-09-29", renewal_submitted_on: null }, certificates: [] };
    const d = { id: 4, name: "Aspen", licence: null, certificates: [] };
    expect(datesFor(a)[0]).toMatchObject({ item: "licence", what: "Licence", extra: "Renewal submitted 28 Nov 2026" });
    expect(datesFor(b).map((x) => x.item)).toEqual(["gas", "eicr"]);
    expect([a, b, c, d].map((p) => isDue(p, TODAY))).toEqual([true, true, false, false]);
    expect(sortProperties([d, c, a, b]).map((p) => p.name)).toEqual(["Mill House", "Pine Lodge", "Harbour Flat", "Aspen"]);
  });
  it("writes the dashboard summary", () => {
    expect(dashboardSummary(4, 3)).toBe("3 of 4 properties have a date passed or due in the next 90 days.");
    expect(dashboardSummary(4, 1)).toBe("1 of 4 properties has a date passed or due in the next 90 days.");
    expect(dashboardSummary(3, 3)).toBe("All 3 properties have a date passed or due in the next 90 days.");
    expect(dashboardSummary(1, 1)).toBe("Your property has a date passed or due in the next 90 days.");
    expect(dashboardSummary(2, 0)).toBe("Nothing has a date passed or due in the next 90 days.");
  });
  it("formats dates the short way", () => expect(shortDate("2027-01-18")).toBe("18 Jan 2027"));
});

const row = (o: Partial<CouncilRow>): CouncilRow => ({
  name: "Stirling Council", licensing_url: "https://www.stirling.gov.uk/stl", verified: 0, checked_on: null, page_modified: null,
  renewal_url: null, fee_url: null, quotes_json: null, submit_before_quote: null, ...o,
});

describe("council card", () => {
  it("shows 'Check with your council' and the licensing link for an unverified council, never rules", () => {
    const card = councilCard("Stirling Council", row({}));
    expect(card).toEqual({ state: "check", council: "Stirling Council", heading: "Check with your council", badge: "Rules not checked yet", licensing_url: "https://www.stirling.gov.uk/stl" });
    expect(JSON.stringify(card)).not.toMatch(/quote|renewal_url|fee/i);
  });
  it("shows only the council's own quotes for a verified council, with sources, fee label and dates", () => {
    const quotes = [
      { text: "A renewal application must be made before any existing licence expires.", url: "https://www.edinburgh.gov.uk/guidance" },
      { text: "Fees payable in 2026 to 2027 ...", url: "https://www.edinburgh.gov.uk/fees" },
    ];
    const card = councilCard("Edinburgh Council", row({
      name: "Edinburgh Council", verified: 1, checked_on: "2026-12-04", page_modified: "11 August 2026", renewal_url: "https://www.edinburgh.gov.uk/renew",
      fee_url: "https://www.edinburgh.gov.uk/fees", quotes_json: JSON.stringify(quotes), submit_before_quote: 0,
    }));
    expect(card).toMatchObject({
      state: "verified", heading: "Edinburgh Council: renewal rules", badge: "Checked on 4 Dec 2026", renewal_url: "https://www.edinburgh.gov.uk/renew",
      page_dates: "Page dates: 11 August 2026", checked: "4 Dec 2026",
    });
    if (card.state !== "verified") throw new Error("expected verified");
    expect(card.quotes.map((q) => [q.source, q.fees])).toEqual([["edinburgh.gov.uk", false], ["edinburgh.gov.uk", true]]);
    expect(card.submit_before?.text).toBe(quotes[0].text);
  });
  it("leaves out 'submit before your expiry date' when no quote says it", () => {
    const card = councilCard("Dundee City Council", row({ name: "Dundee City Council", verified: 1, checked_on: "2026-12-04", quotes_json: "[]", submit_before_quote: null }));
    expect(card.state === "verified" && card.submit_before).toBeNull();
  });
  it("shows nothing until a council is chosen", () => {
    expect(councilCard(null, null)).toEqual({ state: "none" });
  });
  it("replaces 'not found' page dates with a fixed sentence", () => {
    expect(pageDates("NOT FOUND (no 'last modified' date shown on the page)")).toBe(NO_PAGE_DATE);
    expect(pageDates("No visible 'last modified' on the HTML pages.")).toBe(NO_PAGE_DATE);
    expect(pageDates(null)).toBe(NO_PAGE_DATE);
  });
});

describe("certificate guidance", () => {
  it("links only to official sites, by nation", () => {
    for (const u of ALL_GUIDANCE_URLS) expect(new URL(u).hostname).toMatch(/^www\.(hse\.gov\.uk|gov\.uk|gov\.scot)$/);
    expect(guidanceFor("gas", "scotland").text).toBe("HSE");
    expect(guidanceFor("eicr", "england").url).toMatch(/#electrical-safety$/);
    expect(guidanceFor("epc", "scotland").url).toBe("https://www.gov.scot/publications/energy-performance-certificates-guide/");
  });

  it("points each Scotland certificate at its own section of the host guidance", () => {
    const base = "https://www.gov.scot/publications/short-term-lets-licensing-scheme-part-1-guidance-hosts-operators/pages/2/#:~:text=";
    const section = (k: "eicr" | "fire" | "insurance") => {
      const u = guidanceFor(k, "scotland").url;
      expect(u.startsWith(base)).toBe(true);
      return decodeURIComponent(u.slice(base.length));
    };
    expect(section("fire")).toBe("Fire safety: general");
    expect(section("eicr")).toBe("If you have electrical fittings or items in the premises");
    expect(section("insurance")).toBe("Insurance for buildings and public liability");
  });

  it("names the section in the link text, so the three Scotland links are told apart even without text fragments", () => {
    expect(guidanceFor("eicr", "scotland").text).toBe("Scottish Government, “Electrical safety” section");
    expect(guidanceFor("fire", "scotland").text).toBe("Scottish Government, “Fire safety: general” section");
    expect(guidanceFor("insurance", "scotland").text).toBe("Scottish Government, “Insurance for buildings and public liability” section");
    expect(guidanceFor("epc", "scotland").text).toBe("Scottish Government");
    const urls = (["eicr", "fire", "insurance"] as const).map((k) => guidanceFor(k, "scotland").url);
    expect(new Set(urls).size).toBe(3);
  });
});

const props: ExportProperty[] = [
  {
    id: 7, name: "Heather Cottage, Skye", nation: "scotland", council: "Highland Council",
    licence: { status: "renewal", licence_number: "SAMPLE-0001", issue_date: null, expiry_date: "2027-01-18", renewal_submitted_on: "2026-11-28" },
    certificates: [{ kind: "gas", due_date: "2027-02-10", note: "=HYPERLINK(\"x\")" }],
  },
  { id: 9, name: "Mill House", nation: "england", council: null, licence: null, certificates: [{ kind: "epc", due_date: "2026-11-20", note: null }] },
  { id: 10, name: "Empty", nation: "england", council: null, licence: null, certificates: [] },
];

describe(".ics export", () => {
  it("escapes backslashes, semicolons, commas and newlines in text", () => {
    expect(icsText("a\\b;c,d\ne")).toBe("a\\\\b\\;c\\,d\\ne");
  });
  const ics = buildIcs(props, Date.parse("2026-12-04T09:30:00Z"));
  it("has one all-day event per date with 90/30/7-day reminders and CRLF line endings", () => {
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//PlainLab//Short-lets//EN\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.split("\r\n").every((l) => !l.includes("\n"))).toBe(true);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(9);
    for (const t of ["-P90D", "-P30D", "-P7D"]) expect(ics.match(new RegExp(`TRIGGER:${t}\r\n`, "g"))).toHaveLength(3);
    expect(ics).toContain("DTSTART;VALUE=DATE:20270118\r\n");
    expect(ics).toContain("DTSTAMP:20261204T093000Z\r\n");
    expect(ics).toContain("UID:short-lets-7-licence@app.plainlab.dev\r\n");
    expect(ics).toContain("SUMMARY:Heather Cottage\\, Skye: Licence date\r\n");
    expect(ics).toContain("DESCRIPTION:Date you entered in PlainLab for Heather Cottage\\, Skye.\r\n");
    // Soonest first: Mill House's passed EPC date, then the licence, then gas.
    expect([...ics.matchAll(/DTSTART;VALUE=DATE:(\d+)/g)].map((m) => m[1])).toEqual(["20261120", "20270118", "20270210"]);
  });
  it("folds long lines at 75 octets without splitting characters", () => {
    const long = "SUMMARY:" + "é".repeat(80);
    const folded = foldLine(long);
    for (const l of folded.split("\r\n")) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    expect(folded.split("\r\n").map((l, i) => (i ? l.slice(1) : l)).join("")).toBe(long);
  });
  it("is empty of events when there are no dates", () => {
    expect(buildIcs([], 0)).not.toContain("VEVENT");
  });
});

describe("CSV export", () => {
  const csv = buildCsv(props, "2026-12-04");
  it("starts with a BOM and the header row, uses CRLF, and lists every date with status words", () => {
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).split("\r\n");
    expect(lines[0]).toBe("Property,Nation,Council,Item,Date you entered,Days left on export date,Status,Note");
    expect(lines[1]).toBe("Mill House,England,,Energy performance certificate (EPC),2026-11-20,-14,Date passed,");
    expect(lines[2]).toBe('"Heather Cottage, Skye",Scotland,Highland Council,Licence,2027-01-18,45,Due in 90 days,Renewal submitted 2026-11-28');
    expect(lines[3]).toBe(`"Heather Cottage, Skye",Scotland,Highland Council,Gas safety certificate,2027-02-10,68,Due in 90 days,"'=HYPERLINK(""x"")"`);
    expect(lines).toHaveLength(5); // 3 rows + header + trailing empty
  });
});

describe("validation", () => {
  const isCouncil = (n: string) => n === "Highland Council";
  it("needs Scottish council and let type, and normalises the postcode", () => {
    expect(Object.keys(validateProperty({ nation: "scotland" }, isCouncil).errors).sort()).toEqual(["address1", "council", "let_type", "max_guests", "name", "postcode"]);
    expect(validateProperty({}, isCouncil).errors.nation).toBe("Choose England or Scotland.");
    const ok = validateProperty({ name: "Heather Cottage", nation: "scotland", address1: "1 Sample St", postcode: "iv11aa", council: "Highland Council", max_guests: "6", let_type: "secondary_letting" }, isCouncil);
    expect(ok.value).toMatchObject({ postcode: "IV1 1AA", max_guests: 6, let_type: "secondary_letting" });
    expect(validateProperty({ name: "X", nation: "scotland", address1: "1", postcode: "IV1 1AA", council: "Nowhere Council", max_guests: 6, let_type: "home_letting" }, isCouncil).errors.council).toBeDefined();
    const en = validateProperty({ name: "Mill", nation: "england", address1: "3 Lane", postcode: "ZZ3 3ZZ", max_guests: 8, let_type: "home_letting" }, isCouncil);
    expect(en.value).toMatchObject({ council: null, let_type: null });
  });
  it("rejects guests outside 1–99 and non-postcodes", () => {
    for (const g of ["0", "100", "2.5", "abc"]) expect(validateProperty({ max_guests: g }, isCouncil).errors.max_guests).toBe("Enter a whole number from 1 to 99.");
    expect(normalisePostcode("not a postcode")).toBeNull();
    expect(normalisePostcode("eh1 1yz")).toBe("EH1 1YZ");
  });
  it("needs number and expiry unless exempt, and the submitted date for a renewal", () => {
    expect(validateLicence({ status: "renewal" }).errors).toEqual({
      licence_number: "Enter the licence number as printed on your licence.",
      expiry_date: "Enter the expiry date printed on your licence.",
      renewal_submitted_on: "Enter the date you submitted the renewal.",
    });
    expect(validateLicence({ status: "exemption", licence_number: "IGNORED", expiry_date: "2027-01-01" }).value).toEqual({
      status: "exemption", licence_number: null, issue_date: null, expiry_date: null, renewal_submitted_on: null,
    });
    expect(validateLicence({ status: "licensed", licence_number: "A", expiry_date: "2027-02-30" }).errors.expiry_date).toBeDefined();
  });
});
