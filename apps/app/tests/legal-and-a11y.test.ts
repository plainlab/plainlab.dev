// Launch re-test of 4 Dec 2026 (projects/plainlab/qa/2026-12-04-launch-retest.md): L3, L4 and I5, checked in
// the shipped static files. L2 (the checkout wording) is checked in the three apps' billing tests.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../public/${p}`, import.meta.url).pathname, "utf8");
const privacyOf = (js: string) => js.slice(js.indexOf("function viewPrivacy"), js.indexOf("\n  }", js.indexOf("function viewPrivacy")));

describe("privacy screens say it is not legal or tax advice (L3)", () => {
  it("Short-lets, in its terms' words", () => {
    expect(privacyOf(read("short-lets/app.js"))).toContain("It is not legal or tax advice.");
  });
  it("CBAM Records, in its terms' words", () => {
    expect(privacyOf(read("cbam/app.js"))).toContain("It is general information, not legal or tax advice.");
  });
});

describe("RRA terms have data processing terms (L4)", () => {
  const html = read("rra/terms.html");
  const section = html.slice(html.indexOf('<h2 id="processing">'), html.indexOf("<h2>Deleting your data</h2>"));

  it("names the agency as controller and PlainLab as processor", () => {
    expect(section).toContain("Data processing terms");
    expect(section).toContain("it is the controller");
    expect(section).toContain("PlainLab is the processor");
  });

  it("covers each term the ICO lists for a controller-processor contract", () => {
    for (const s of ["Only on your instructions", "Confidentiality", "Security", "Other services", "Requests from landlords", "Breaches", "without undue delay", "When you leave", "Audits"]) {
      expect(section).toContain(s);
    }
  });

  it("cites the ICO only in a comment, and keeps the build-stamped date", () => {
    const visible = html.replace(/<!--[\s\S]*?-->/g, "");
    expect(html).toContain("ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/accountability-and-governance/contracts-and-liabilities-between-controllers-and-processors-multi/what-needs-to-be-included-in-the-contract/");
    expect(visible).not.toContain("ico.org.uk");
    expect(html).toContain("Published {{PUBLISHED}}.");
  });
});

describe("CBAM tables that scroll sideways are labelled, focusable regions (I5)", () => {
  it("the import log and saved checks, like the RRA import template table", () => {
    const js = read("cbam/app.js");
    expect(js).toContain('<div class="table-wrap" tabindex="0" role="region" aria-label="Import log (scrolls sideways)">');
    expect(js).toContain('<div class="table-wrap" tabindex="0" role="region" aria-label="Saved checks (scrolls sideways)">');
    expect(js).not.toMatch(/<div class="table-wrap">/);
  });
});
