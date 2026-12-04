import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS build script without types
import { councilsSql } from "../scripts/councils-sql.mjs";
import data from "../src/data/councils-to-regions.json";

describe("councils seed migration", () => {
  it("matches the bundled GOV.UK council list (run `npm run app:councils` after changing the JSON)", () => {
    expect(readFileSync("apps/app/migrations/rra/0002_councils.sql", "utf8")).toBe(councilsSql(data));
  });
});
