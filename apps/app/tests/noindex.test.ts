// app.plainlab.dev stays out of search: every page has <meta name="robots" content="noindex">, static files
// get X-Robots-Tag from public/_headers, and every Functions response gets it in code. Also the sign-in page
// at app.plainlab.dev/, built from src/data/products.json.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appsFrom, loadApps, renderLauncher } from "../scripts/launcher.mjs";
import { onRequest as rraFn } from "../functions/rra/api/[[path]]";
import { onRequest as shortletsFn } from "../functions/short-lets/api/[[path]]";
import { onRequest as cbamFn } from "../functions/cbam/api/[[path]]";
import { noindex } from "../src/shared/http";
import { createD1 } from "./d1-sqlite.mjs";

const app = "apps/app";
const publicDir = path.join(app, "public");
const htmlFiles = (function walk(d: string): string[] {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".html") ? [path.join(d, e.name)] : []));
})(publicDir);

describe("sign-in page and launcher at app.plainlab.dev/", () => {
  const html = renderLauncher(fs.readFileSync(path.join(publicDir, "index.html"), "utf8"), loadApps("."));

  it("lists one item per app, from products.json, in order, with Open and Start", () => {
    const items = [...html.matchAll(/<li class="app" data-app="([^"]+)" data-path="([^"]+)">\s*<span class="app-mark" aria-hidden="true">\w<\/span>\s*<span class="app-text"><h3 class="app-name"><a href="[^"]+">([^<]+)<\/a><\/h3><span class="app-line">([^<]+)<\/span>/g)];
    expect(items.map((m) => [m[1], m[2], m[3]])).toEqual([["rra", "/rra/", "RRA Register Tracker"], ["short-lets", "/short-lets/", "Short-lets"], ["cbam", "/cbam/", "CBAM Records"]]);
    for (const m of items) expect(m[4].length).toBeGreaterThan(20);
    expect(html.match(/data-start hidden>Start free with /g)).toHaveLength(3);
  });

  it("signs in with Google or an email code, links back to plainlab.dev, carries the brand and is noindex", () => {
    expect(html).toMatch(/<h1 id="signin-h" tabindex="-1">Sign in to PlainLab<\/h1>/);
    expect(html).toContain('<a class="btn btn-google btn-block" id="google" href="/auth/google/start"><img src="/assets/google-g.png" width="18" height="18" alt="">Continue with Google</a>');
    expect(html.indexOf('id="google"')).toBeLessThan(html.indexOf('id="email-form"'));
    expect(fs.existsSync(path.join(publicDir, "assets/google-g.png"))).toBe(true);
    expect(html).toMatch(/<form id="email-form"[\s\S]*<input id="email" name="email" type="email" autocomplete="email"/);
    expect(html).toMatch(/<input class="code-input" id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="\[0-9\]\{6\}" maxlength="6"/);
    expect(html).not.toMatch(/type="password"/);
    expect(html).toContain('<a class="back" href="https://plainlab.dev/">');
    expect(html).toContain('<span class="wordmark" translate="no">Plain<span class="lab">Lab</span></span>');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('<script src="/assets/launcher.js" defer></script>');
    expect(html).not.toMatch(/<!--@|<script>|\sstyle=|\son[a-z]+=/);
    expect(html.indexOf("/assets/plainlab-ui.css")).toBeGreaterThan(0);
    expect(html.indexOf("/assets/plainlab-ui.css")).toBeLessThan(html.indexOf("/assets/launcher.css"));
    const css = fs.readFileSync(path.join(app, "../../src/static/assets/plainlab-ui.css"), "utf8").toLowerCase().replace('"outfit"', '"Outfit"');
    for (const c of ["#0d9488", "#14b8a6", "#0f766e", '"Outfit"']) expect(css).toContain(c);
  });

  it("rejects a bad app entry", () => {
    const p = { id: "x", name: "X", status: "experiment", order: 1 };
    expect(() => appsFrom([{ ...p, app: { name: "X", path: "x", oneLine: "One line." } }])).toThrow(/path/);
    expect(() => appsFrom([{ ...p, app: { name: "X", path: "/x/" } }])).toThrow(/oneLine/);
    expect(() => appsFrom([{ ...p, status: "retired", app: { name: "X", path: "/x/", oneLine: "One line." } }])).toThrow(/no product/);
  });
});

describe("noindex", () => {
  it("is in the <head> of every page in public/", () => {
    expect(htmlFiles.length).toBeGreaterThanOrEqual(14);
    for (const f of htmlFiles) expect(fs.readFileSync(f, "utf8"), f).toMatch(/<meta name="robots" content="noindex(, nofollow)?">/);
  });

  it("is sent as X-Robots-Tag on every static file", () => {
    const headers = fs.readFileSync(path.join(publicDir, "_headers"), "utf8");
    expect(headers).toMatch(/^\/\*\n(?:[ \t]+.+\n)*?[ \t]+X-Robots-Tag: noindex$/m);
  });

  it("is sent as X-Robots-Tag on every Functions response, ok or error, for each app", async () => {
    const ctx = (url: string, env: unknown) =>
      ({ request: new Request(`https://app.plainlab.dev${url}`, { headers: { "cf-connecting-ip": "203.0.113.1" } }), env, waitUntil: () => {} }) as never;
    const apps = [
      [rraFn, "/rra/api", { RRA_DB: createD1("apps/app/migrations/rra"), ALLOWED_ORIGINS: "" }],
      [shortletsFn, "/short-lets/api", { SHORTLETS_DB: createD1("apps/app/migrations/short-lets"), ALLOWED_ORIGINS: "" }],
      [cbamFn, "/cbam/api", { CBAM_DB: createD1("apps/app/migrations/cbam"), ALLOWED_ORIGINS: "" }],
    ] as const;
    for (const [fn, base, env] of apps) {
      for (const [p, good] of [["/meta", true], ["/no-such-thing", false], ["/me", false]] as const) {
        const res = await (fn as (c: never) => Promise<Response>)(ctx(base + p, env));
        expect([base + p, res.ok, res.headers.get("x-robots-tag")]).toEqual([base + p, good, "noindex"]);
      }
    }
  });

  it("noindex() adds the header to a response without it and keeps the body and status", async () => {
    const res = noindex(new Response("hi", { status: 418, headers: { "content-type": "text/plain" } }));
    expect([res.status, await res.text(), res.headers.get("x-robots-tag"), res.headers.get("content-type")]).toEqual([418, "hi", "noindex", "text/plain"]);
  });
});
