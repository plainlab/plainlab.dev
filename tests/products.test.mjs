import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hiddenPrefixes, listed, loadProducts, productLinks, productsHtml, redirectLines, retiredPrefixes, startFreeHtml, validateProducts } from "../scripts/products.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = { tagline: "One line.", linkText: "More", order: 1 };

describe("products.json", () => {
  const products = loadProducts(root);

  it("is valid, with its logos present", () => {
    expect(() => validateProducts(products, { staticDir: path.join(root, "src/static") })).not.toThrow();
  });

  it("lists Mergram then GlowingFables as live, and only the three UK tools as experiments", () => {
    expect(listed(products, "live").map((p) => p.id)).toEqual(["mergram", "glowingfables"]);
    expect(listed(products, "experiment").map((p) => p.id)).toEqual(["rra", "short-lets", "cbam"]);
  });

  it("features each live product, Mergram first: logo, Live badge, one line, and one primary link to its site", () => {
    const html = productsHtml(products, { status: "live", feature: true });
    expect(html.match(/<article class="feature"/g)).toHaveLength(2);
    expect(html.startsWith('<div class="features">')).toBe(true);
    expect(html.indexOf("feature-mergram")).toBeLessThan(html.indexOf("feature-glowingfables"));
    expect(html).toContain('<h2 id="feature-glowingfables">GlowingFables</h2>');
    expect(html).toContain('<a class="btn" href="https://glowingfables.com" rel="noopener">Visit glowingfables.com</a>');
    expect(html).toContain('<img class="feature-logo" src="/assets/logos/mergram.svg" alt="" width="56" height="56">');
    expect(html).toContain('<span class="badge badge-live">Live</span>');
    expect(html).toContain('<h2 id="feature-mergram">Mergram</h2>');
    expect(html).toContain('<a class="btn" href="https://mergram.com" rel="noopener">Visit mergram.com</a>');
  });

  it("marks external links rel=noopener and internal ones not", () => {
    expect(productsHtml(products, { status: "live", feature: true })).toContain('href="https://glowingfables.com" rel="noopener"');
    const html = productsHtml(products, { status: "experiment" });
    expect(html).toContain('<a href="/rra/">RRA Register Tracker</a>');
    expect(html).toContain("Free to try");
    expect(html).not.toContain("waitlist");
  });

  it("renders Experiments as compact rows: name linked to its page, one line, market tag, one key date and badge, no sources", () => {
    const html = productsHtml(products, { status: "experiment", rows: true });
    expect(html.match(/<li class="row">/g)).toHaveLength(3);
    expect(html).not.toMatch(/glowingfables|mergram/i);
    expect(html).toContain('<h3><a href="/cbam/">UK CBAM threshold tracker</a></h3>');
    expect(html).toContain('<p class="row-for">For UK letting agents</p>');
    expect(html).toContain('<span class="badge badge-experiment">Free to try</span>');
    expect(html).toContain('<p class="row-key"><small>Monthly check starts</small><b>1 Jan 2027</b></p>');
    expect(html).not.toMatch(/Source:|class="date"/);
    for (const p of listed(products, "experiment")) expect(p.tagline.length, p.id).toBeLessThanOrEqual(100);
  });
});

describe("Start free", () => {
  const products = loadProducts(root);
  const links = {
    rra: ["https://app.plainlab.dev/?next=/rra/", "https://app.plainlab.dev/?next=/rra/"],
    "short-lets": ["https://app.plainlab.dev/?next=/short-lets/", "https://app.plainlab.dev/?next=/short-lets/"],
    cbam: ["https://app.plainlab.dev/?next=/cbam/", "https://app.plainlab.dev/?next=/cbam/"],
  };

  it.each(Object.entries(links))("%s: Start free and Sign in go to the PlainLab sign-in, which then opens the app", (id, [signup, signin]) => {
    for (const section of [false, true]) {
      const html = startFreeHtml(products, { product: id, section });
      expect(html).toContain(`<a class="btn" href="${signup}">Start free</a>`);
      expect(html).toContain(`<a class="btn btn-line" href="${signin}">Sign in</a>`);
      expect(html).not.toMatch(/waitlist/i);
    }
  });

  // Each product's mvp-spec.md "Paywall rule" (4 December 2026).
  it.each([
    ["rra", ["14 days, with no property limit", "free for up to 5 active properties"], ["£29/month for up to 150 properties", "£49/month for up to 600 properties"]],
    ["short-lets", ["14 days, with no property limit", "free for 1 property"], ["£9/month or £79/year for up to 5 properties", "£19/month for up to 20 properties"]],
    ["cbam", ["calculator is free, with no limit", "CBAM Records is free for the first 45 days"], ["CBAM Records: £19/month"]],
  ])("%s: shows the free plan and GBP prices from its paywall rule", (id, free, prices) => {
    const p = products.find((x) => x.id === id);
    expect(p.app.plan.prices).toEqual(prices);
    const html = startFreeHtml(products, { product: id, section: true });
    for (const s of [...free, ...prices, "No card to start."]) expect(html).toContain(s);
    expect(startFreeHtml(products, { product: id })).toContain(free[0]);
  });

  it("refuses an unknown product, a product not open yet, and a free product without links or prices", () => {
    expect(() => startFreeHtml(products, { product: "nope" })).toThrow(/no product/);
    expect(() => startFreeHtml([{ ...base, id: "w", name: "W", status: "experiment", stage: "waitlist", url: "/w/" }], { product: "w" })).toThrow(/not stage "free"/);
    const free = { ...base, id: "f", name: "F", status: "experiment", stage: "free", url: "/f/" };
    const app = { name: "F", path: "/f/", oneLine: "F.", signup: "/?next=/f/", signin: "/?next=/f/", plan: { free: ["Free."], prices: ["£5/month"] } };
    expect(() => validateProducts([{ ...free, app }])).not.toThrow();
    expect(() => validateProducts([{ ...free, app: { ...app, signup: undefined } }])).toThrow(/app\.signup/);
    expect(() => validateProducts([{ ...free, app: { ...app, signin: "https://evil.example/" } }])).toThrow(/app\.signin/);
    expect(() => validateProducts([{ ...free, app: { ...app, plan: { free: ["Free."], prices: [] } } }])).toThrow(/prices/);
    expect(() => validateProducts([{ ...free, app: { ...app, plan: { free: ["Free."], prices: ["5 dollars"] } } }])).toThrow(/£ price/);
  });
});

describe("product rules", () => {
  const list = [
    { ...base, id: "a", name: "A", status: "live", url: "https://a.example" },
    { ...base, id: "b", name: "B", status: "experiment", url: "/b/", hidden: true },
    { ...base, id: "c", name: "C", status: "retired", url: "/c/", redirectTo: "/" },
    { ...base, id: "d", name: "D", status: "retired", url: "https://d.example" },
  ];

  it("leaves hidden and retired products out of every list", () => {
    expect(listed(list).map((p) => p.id)).toEqual(["a"]);
    expect(productLinks(list)).toHaveLength(1);
    expect(productsHtml(list, { status: "experiment" })).toBe("");
  });

  it("drops a retired internal product's pages and redirects its path", () => {
    expect(retiredPrefixes(list)).toEqual(["/c/"]);
    expect(redirectLines(list)).toEqual(["/c  /  301", "/c/*  /  301"]);
  });

  it("keeps a hidden product's pages but marks them for noindex", () => {
    expect(hiddenPrefixes(list)).toEqual(["/b/"]);
  });

  it("rejects bad entries", () => {
    expect(() => validateProducts([{ ...base, id: "x", name: "X", status: "beta", url: "/x/" }])).toThrow(/status/);
    expect(() => validateProducts([{ ...base, id: "x", name: "X", status: "live", url: "/x/" }], { routes: ["/"] })).toThrow(/no page/);
    expect(() => validateProducts([list[0], list[0]])).toThrow(/duplicate/);
    expect(() => validateProducts([{ ...base, id: "x", name: "X", status: "live", url: "http://x.example" }])).toThrow(/https/);
  });
});
