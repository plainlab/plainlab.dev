// F1 (UI QA, 4 Dec 2026): the board's "Window closing or closed" chip must show exactly the rows in
// chase group 1, closed windows included. Checked on a date after the first window opens (15 Dec 2026),
// for both the API filter (/board?due30=1) and the browser code that filters the board (core.js info()).
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { chaseList, computeBoard, filterBoard, type PropertyRow } from "../src/rra/board";

let nextId = 1;
const row = (over: Partial<PropertyRow> = {}): PropertyRow => ({
  id: nextId++,
  landlord_id: 1,
  landlord_name: "Sam Patel",
  landlord_email: "sam@example.co.uk",
  address: `${nextId} Example Road`,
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

/** Loads the browser's shared code with a stand-in window and returns window.RRA. */
function loadCore(): { info: (r: unknown, asOf: string) => { due30: boolean; chase: string | null } } {
  const win: Record<string, unknown> = {};
  runInNewContext(readFileSync(new URL("../public/rra/assets/core.js", import.meta.url).pathname, "utf8"), { window: win });
  return win.RRA as ReturnType<typeof loadCore>;
}

describe("board chip = chase group 1", () => {
  // 18 Mar 2027: West Midlands closed on 14 Mar 2027; East of England closes in 27 days (as in Rigel's repro).
  const today = "2027-03-18";
  const rows = computeBoard(
    [
      row(), // closed, not registered
      row({ status: "landlord_registered" }), // closed, not registered
      row({ status: "agent_link_received", let_status: "becoming_let" }), // closed, not registered
      row({ let_status: "not_let" }), // closed but not let: never chased
      row({ status: "property_registered", registered_on: "2027-03-01" }), // registered: clock group, not window
      row({ status: "record_complete", registered_on: "2027-01-10", record_completed_on: "2027-01-20" }), // done
      row({ region: "East of England", council: "Cambridge City Council", postcode: "CB1 1AA" }), // closes in 27 days
      row({ region: "London", council: "Camden", postcode: "NW1 1AA" }), // not open yet or far off
    ],
    today,
  );
  const group1 = chaseList(rows, { name: "Agency", chaser_email: null }).filter((r) => r.group === "window").map((r) => r.id).sort();

  it("the date is past the first window opening, and group 1 has both closed and closing rows", () => {
    expect(today > "2026-12-15").toBe(true);
    const states = rows.filter((r) => group1.includes(r.id)).map((r) => r.window_state);
    expect(states).toContain("closed");
    expect(states).toContain("open");
    expect(group1).toHaveLength(4);
  });

  it("the API's due30 filter returns exactly chase group 1", () => {
    expect(filterBoard(rows, { due30: true }).map((r) => r.id).sort()).toEqual(group1);
  });

  it("the board page's chip (core.js) counts exactly chase group 1", () => {
    const RRA = loadCore();
    // The browser gets the board rows as JSON from the API.
    const apiRows = JSON.parse(JSON.stringify(rows)) as typeof rows;
    const chip = apiRows.filter((r) => RRA.info(r, today).due30).map((r) => r.id).sort();
    expect(chip).toEqual(group1);
    expect(chip.length).toBe(group1.length);
  });
});
