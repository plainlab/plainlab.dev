// Tap targets on app.plainlab.dev (QA L2, N3, N4, N5). The suite has no browser, so this reads the shipped CSS
// and markup and checks the rules that set each size. The sizes were also measured in Chromium and WebKit at
// 360px and 1280px: Start and Open 44px, logo 44px with the skip link focused, table links 44px (chase list 24px).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appCards, loadApps } from "../scripts/launcher.mjs";

const root = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const ui = read("src/static/assets/plainlab-ui.css");
const launcher = read("apps/app/public/assets/launcher.css");
const appCss = {
  rra: read("apps/app/public/rra/assets/app.css"),
  "short-lets": read("apps/app/public/short-lets/app.css"),
  cbam: read("apps/app/public/cbam/app.css"),
};

/** Declarations for an exact selector, from every rule (inside @media too) that lists it. */
function decls(css: string, selector: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sels = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (!sels.includes(selector)) continue;
    for (const d of m[2].split(";")) {
      const i = d.indexOf(":");
      if (i < 0) continue;
      (out[d.slice(0, i).trim()] ??= []).push(d.slice(i + 1).trim());
    }
  }
  return out;
}

describe("tap targets on app.plainlab.dev", () => {
  it("the tap size is 44px and every .btn is at least that tall", () => {
    expect(decls(ui, ":root")["--tap"]).toEqual(["44px"]);
    expect(decls(ui, ".btn")["min-height"]).toEqual(["var(--tap)"]);
  });

  it("launcher: Start free and Open are buttons whose small size keeps a 44px height (N3)", () => {
    const html = appCards(loadApps(root));
    const starts = [...html.matchAll(/<button class="([^"]+)" type="button" data-start/g)].map((m) => m[1]);
    const opens = [...html.matchAll(/<a class="([^"]+)" data-open/g)].map((m) => m[1]);
    expect(starts.length).toBeGreaterThanOrEqual(3);
    expect(opens.length).toBe(starts.length);
    for (const cls of [...starts, ...opens]) expect(cls.split(" ")).toContain("btn");
    // .btn-sm shrinks to 36px in the shared CSS; launcher.css, loaded after it, puts every small button back to 44px.
    expect(decls(ui, ".btn-sm")["min-height"]).toEqual(["36px"]);
    expect(decls(launcher, ".btn-sm")["min-height"]).toEqual(["var(--tap)"]);
  });

  it("the logo link is 44px tall, and the focused skip link no longer covers it (N4)", () => {
    expect(decls(ui, ".logo")["min-height"]).toEqual(["var(--tap)"]);
    expect(decls(ui, ".logo")["display"]).toEqual(["inline-flex"]);
    // An absolutely placed skip link sat on top of the logo when focused, leaving 8px of it clear.
    expect(decls(ui, ".skip:focus")["position"]).toEqual(["static"]);
    expect(decls(ui, ".skip:focus")["top"]).toBeUndefined();
    for (const [app, css] of Object.entries(appCss)) {
      for (const sel of [".logo", ".app-bar .logo"]) {
        const d = decls(css, sel);
        expect(d["height"], `${app} ${sel}`).toBeUndefined();
        expect(d["min-height"], `${app} ${sel}`).toBeUndefined();
        expect(d["max-height"], `${app} ${sel}`).toBeUndefined();
      }
    }
  });

  it("table links get a 44px-tall tap area without taller rows; the chase list's get 24px (N5)", () => {
    // Inline padding widens the hit area but not the line. An inline box is as tall as the font's content area
    // (18px for body text here, not the 1.6 line height), so 13px each side makes 44px.
    expect(decls(ui, ".table-link")["padding-block"]).toEqual(["13px"]);
    expect(decls(ui, ".table-link")["display"]).toBeUndefined();
    // In the chase list the link is a flex item, where padding is layout: 3px each side of an 18px line is 24px.
    expect(decls(appCss.rra, ".chase-props .table-link")["padding-block"]).toEqual(["3px"]);
  });

  it("in the hash-routed apps the skip link moves focus without changing the screen", () => {
    for (const app of ["short-lets", "cbam"]) {
      const js = read(`apps/app/public/${app}/app.js`);
      expect(js, app).toContain('document.querySelector(".skip").addEventListener("click", function (e) { e.preventDefault(); main.focus(); });');
      expect(read(`apps/app/public/${app}/index.html`), app).toContain('<a class="skip" href="#main">');
    }
  });
});
