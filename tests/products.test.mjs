import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hiddenPrefixes, listed, loadProducts, productLinks, productsHtml, redirectLines, retiredPrefixes, validateProducts } from "../scripts/products.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = { tagline: "One line.", linkText: "More", order: 1 };

describe("products.json", () => {
  const products = loadProducts(root);

  it("is valid, with its logos present", () => {
    expect(() => validateProducts(products, { staticDir: path.join(root, "src/static") })).not.toThrow();
  });

  it("lists Mergram and GlowingFables as live, and the rest as experiments in order", () => {
    expect(listed(products, "live").map((p) => p.id)).toEqual(["mergram", "glowingfables"]);
    expect(listed(products, "experiment").map((p) => p.id)).toEqual(["rra", "short-lets", "cbam"]);
  });

  it("marks external links rel=noopener and internal ones not", () => {
    const html = productsHtml(products, { status: "experiment" });
    expect(productsHtml(products, { status: "live" })).toContain('href="https://glowingfables.com" rel="noopener"');
    expect(html).toContain('<a href="/rra/">RRA Register Tracker</a>');
    expect(html).toContain("Experiment · waitlist");
  });

  it("renders Experiments as compact rows: name linked to its page, one line, market tag and badge, no dates or sources", () => {
    const html = productsHtml(products, { status: "experiment", rows: true });
    expect(html.match(/<li class="row">/g)).toHaveLength(3);
    expect(html).toContain('<h3><a href="/cbam/">UK CBAM threshold tracker</a></h3>');
    expect(html).toContain('<span class="pill">UK letting agents</span><span class="badge badge-experiment">Experiment · waitlist</span>');
    expect(html).not.toMatch(/Source:|class="date"|\b20\d\d\b/);
    for (const p of listed(products, "experiment")) expect(p.tagline.length, p.id).toBeLessThanOrEqual(100);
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
