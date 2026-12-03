import { describe, expect, it } from "vitest";
import { WAITLISTS } from "../scripts/build.mjs";
import { PROJECTS } from "../server/waitlist";

describe("build", () => {
  it("renders a waitlist form for exactly the projects the backend accepts", () => {
    expect(Object.keys(WAITLISTS).sort()).toEqual(Object.keys(PROJECTS).sort());
  });
});
