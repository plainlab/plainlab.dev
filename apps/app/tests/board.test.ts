import { describe, expect, it } from "vitest";
import { chaseByLandlord, chaseList, chaserMessage, computeBoard, filterBoard, firstRegistrations, sortBoard, totalFeePence, type PropertyRow } from "../src/rra/board";

let nextId = 1;
const row = (over: Partial<PropertyRow> = {}): PropertyRow => ({
  id: nextId++,
  landlord_id: 1,
  landlord_name: "Sam Patel",
  landlord_email: "sam@example.co.uk",
  address: "12 Example Road",
  postcode: "B1 1AA",
  council: "Birmingham City Council",
  region: "West Midlands",
  let_status: "let",
  status: "not_started",
  registered_on: null,
  record_completed_on: null,
  property_number: null,
  notes: null,
  ...over,
});

describe("window dates", () => {
  it("shows the region window and days to its last day", () => {
    const [b] = computeBoard([row()], "2027-02-12");
    expect(b).toMatchObject({ window_opens: "2026-12-15", window_closes: "2027-03-14", window_state: "open", window_days_left: 30 });
  });
  it("counts the last day itself as open (GOV.UK: 'before midnight')", () => {
    expect(computeBoard([row()], "2027-03-14")[0]).toMatchObject({ window_state: "open", window_days_left: 0 });
    expect(computeBoard([row()], "2027-03-15")[0]).toMatchObject({ window_state: "closed", window_days_left: -1 });
    expect(computeBoard([row({ region: "London" })], "2027-01-01")[0].window_state).toBe("not_open");
  });
});

describe("28-day clock", () => {
  it("runs from the registration date for 28 days", () => {
    const r = row({ status: "property_registered", registered_on: "2027-01-01" });
    expect(computeBoard([r], "2027-01-01")[0]).toMatchObject({ record_due: "2027-01-29", record_days_left: 28, clock: "running" });
    expect(computeBoard([r], "2027-01-29")[0]).toMatchObject({ record_days_left: 0, clock: "running" });
    expect(computeBoard([r], "2027-01-30")[0]).toMatchObject({ record_days_left: -1, clock: "overdue" });
  });
  it("stops when the record is complete and is absent before registration", () => {
    const done = row({ status: "record_complete", registered_on: "2027-01-01", record_completed_on: "2027-01-10" });
    expect(computeBoard([done], "2027-03-01")[0]).toMatchObject({ clock: "done", record_days_left: null, record_due: "2027-01-29" });
    expect(computeBoard([row()], "2027-03-01")[0]).toMatchObject({ clock: "none", record_due: null });
  });
});

describe("landlord renewal date", () => {
  it("is one year from the landlord's first property registration, shared by all their properties", () => {
    const rows = [
      row({ landlord_id: 1, status: "property_registered", registered_on: "2027-02-10" }),
      row({ landlord_id: 1, status: "record_complete", registered_on: "2027-01-05", record_completed_on: "2027-01-06" }),
      row({ landlord_id: 1 }),
      row({ landlord_id: 2 }),
    ];
    expect(firstRegistrations(rows)).toEqual(new Map([[1, "2027-01-05"]]));
    const b = computeBoard(rows, "2027-02-20");
    expect(b.map((r) => r.renewal_date)).toEqual(["2028-01-05", "2028-01-05", "2028-01-05", null]);
  });
});

describe("fee estimate", () => {
  it("uses the registration date when registered, else today, and the landlord's renewal cycle", () => {
    const rows = [
      row({ landlord_id: 1, status: "property_registered", registered_on: "2026-12-15" }),
      row({ landlord_id: 9 }),
    ];
    const b = computeBoard(rows, "2027-06-25");
    expect(b[0]).toMatchObject({ fee_estimate_pence: 534, fee_basis: "registered" });
    expect(b[1]).toMatchObject({ fee_estimate_pence: 3960, fee_basis: "if_registered_today" });
    expect(totalFeePence(b)).toBe(4494);
  });
});

describe("chase list", () => {
  const today = "2027-02-20"; // West Midlands closes 14 Mar 2027: 22 days left
  it("includes unregistered let properties whose window closes within 30 days", () => {
    const b = computeBoard([row(), row({ status: "agent_link_received" }), row({ let_status: "not_let" }), row({ region: "London" })], today);
    expect(b.map((r) => r.chase)).toEqual([["window_closing"], ["window_closing"], [], []]);
  });
  it("includes 28-day clocks under 7 days, including overdue ones", () => {
    const b = computeBoard(
      [
        row({ status: "property_registered", registered_on: "2027-01-30" }), // due 27 Feb: 7 left → no
        row({ status: "property_registered", registered_on: "2027-01-29" }), // due 26 Feb: 6 left → yes
        row({ status: "property_registered", registered_on: "2027-01-01" }), // overdue → yes
      ],
      today,
    );
    expect(b.map((r) => r.chase)).toEqual([[], ["record_due"], ["record_due"]]);
  });
  it("flags unregistered properties whose window has closed", () => {
    expect(computeBoard([row()], "2027-03-20")[0].chase).toEqual(["window_closed"]);
  });
  it("puts window rows first, then 28-day clocks, each by least time left, with a ready-to-copy message", () => {
    const list = chaseList(
      computeBoard([row({ address: "B", status: "property_registered", registered_on: "2027-01-01" }), row({ address: "A" })], today),
      { name: "Acme Lettings" },
    );
    expect(list.map((r) => [r.address, r.group])).toEqual([["A", "window"], ["B", "clock"]]);
    expect(list[0].message).toMatch(/^Hello Sam Patel,/);
    expect(list[0].message).toContain("closes on 14 Mar 2027 (22 days from now)");
    expect(list[0].message).toContain("[agency email]");
    expect(list[1].message).toContain("that date has passed");
    expect(list[1].message.endsWith("Thank you,\nAcme Lettings")).toBe(true);
    expect(chaserMessage(list[0], { name: "Acme", chaser_email: "lets@acme.co.uk" })).toContain("lets@acme.co.uk");
  });
  it("groups the chase list per landlord: one message each, every property in it, no repeated paragraph", () => {
    const agency = { name: "Acme Lettings", chaser_email: "lets@acme.co.uk" };
    const list = chaseList(
      computeBoard(
        [
          row({ address: "A" }),
          row({ address: "B", status: "property_registered", registered_on: "2027-01-01" }),
          row({ address: "C" }),
          row({ address: "D", landlord_id: 2, landlord_name: "Jo Lee", landlord_email: "jo@example.co.uk" }),
        ],
        today,
      ),
      agency,
    );
    const by = chaseByLandlord(list, agency);
    expect(by.map((l) => [l.name, l.email, l.property_ids.length])).toEqual([["Sam Patel", "sam@example.co.uk", 3], ["Jo Lee", "jo@example.co.uk", 1]]);
    expect(by[0].property_ids).toEqual(list.filter((r) => r.landlord_id === 1).map((r) => r.id));
    expect(by[1].message).toBe(list.find((r) => r.landlord_id === 2)!.message);
    const m = by[0].message;
    expect(m.match(/^Hello Sam Patel,/gm)).toHaveLength(1);
    expect(m.match(/Thank you,\nAcme Lettings/g)).toHaveLength(1);
    expect(m.endsWith("Thank you,\nAcme Lettings")).toBe(true);
    for (const addr of ["A, B1 1AA", "B, B1 1AA", "C, B1 1AA"]) expect(m).toContain(addr);
    expect(m.match(/please give lets@acme\.co\.uk/g)).toHaveLength(1);
    expect(m).toContain("record is due by");
    expect(m.toLowerCase()).not.toMatch(/compliant|illegal|fine/);
  });
  it("never says compliant or non-compliant", () => {
    const [b] = computeBoard([row()], "2027-03-14");
    const msg = chaserMessage(b, { name: "Acme" });
    expect(msg).toContain("closes on 14 Mar 2027 (today)");
    expect(msg.toLowerCase()).not.toMatch(/compliant|illegal|fine/);
  });
});

describe("filter and sort", () => {
  const today = "2027-02-20";
  const rows = computeBoard(
    [
      row({ address: "WM unregistered" }),
      row({ address: "WM overdue", status: "property_registered", registered_on: "2027-01-01" }),
      row({ address: "London", region: "London", council: "Camden" }),
      row({ address: "WM done", status: "record_complete", registered_on: "2027-01-01", record_completed_on: "2027-01-02" }),
    ],
    today,
  );
  it("filters by region, status, due in 30 days and overdue 28-day", () => {
    expect(filterBoard(rows, { region: "London" }).map((r) => r.address)).toEqual(["London"]);
    expect(filterBoard(rows, { status: "record_complete" }).map((r) => r.address)).toEqual(["WM done"]);
    expect(filterBoard(rows, { due30: true }).map((r) => r.address)).toEqual(["WM unregistered"]);
    expect(filterBoard(rows, { overdue28: true }).map((r) => r.address)).toEqual(["WM overdue"]);
  });
  it("sorts by window close, status order or text, empty values last", () => {
    expect(sortBoard(rows, "window_closes").map((r) => r.address)).toEqual(["WM unregistered", "WM overdue", "WM done", "London"]);
    expect(sortBoard(rows, "status", "desc").map((r) => r.address)).toEqual(["WM done", "WM overdue", "WM unregistered", "London"]);
    expect(sortBoard(rows, "record_days_left").map((r) => r.address)).toEqual(["WM overdue", "WM unregistered", "London", "WM done"]);
    expect(sortBoard(rows, "address").map((r) => r.address)).toEqual(["London", "WM done", "WM overdue", "WM unregistered"]);
  });
});
