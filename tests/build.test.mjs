import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WAITLISTS, publishDate } from "../scripts/build.mjs";
import { PROJECTS } from "../server/waitlist";

describe("build", () => {
  it("renders a waitlist form for exactly the projects the backend accepts", () => {
    expect(Object.keys(WAITLISTS).sort()).toEqual(Object.keys(PROJECTS).sort());
  });
});

describe("legal pages", () => {
  const pages = ["src/pages/privacy/index.html", "src/pages/terms/index.html"].map((f) => [f, readFileSync(f, "utf8")]);

  it("sets the publish date at build time", () => {
    const now = new Date("2026-12-04T23:30:00Z"); // still 4 December in London
    expect(publishDate({}, now)).toBe("4 December 2026");
    expect(publishDate({ PUBLISH_DATE: "2027-01-15" }, now)).toBe("15 January 2027");
    expect(() => publishDate({ PUBLISH_DATE: "15/01/2027" }, now)).toThrow(/YYYY-MM-DD/);
    expect(() => publishDate({ PUBLISH_DATE: "2027-02-31" }, now)).toThrow(/YYYY-MM-DD/);
    expect(publishDate({ PUBLISH_DATE: "2028-02-29" }, now)).toBe("29 February 2028");
  });

  it.each(pages)("%s names PlainLab only, with no other placeholder or draft banner", (_, src) => {
    expect(src.match(/\{\{[A-Z_]+\}\}/g)).toEqual(["{{PUBLISH_DATE}}"]);
    expect(src).not.toMatch(/LEGAL_ENTITY|ADDRESS|\bLtd\b|Limited company|trading name|registered office|company number|Draft|not yet reviewed|not reviewed by a lawyer/);
    expect(src).toContain("PlainLab");
  });

  it("keeps the general-information wording and describes the calculator's storage and lists", () => {
    const [[, privacy], [, terms]] = pages;
    expect(terms).toContain("general information, not legal or tax advice");
    for (const s of ["local storage", "calculator: monthly reminder", "calculator: vault offer 19 GBP per month", "<code>cbam</code>", "<code>cbam-vault</code>"])
      expect(privacy).toContain(s);
  });
});
