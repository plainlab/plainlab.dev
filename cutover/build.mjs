#!/usr/bin/env node
// Builds the whole of https://plainlab.dev for one Cloudflare Pages project (plainlab-dev):
//
//   dist/                 static output (pages_build_output_dir in wrangler.toml)
//     index.html, privacy/, terms/, *.svg   the root site, copied unchanged from site/ (the plainlab/plainlab.dev repo)
//     404.html, _headers                    from static/ (site-wide 404 and headers)
//     robots.txt, sitemap.xml               generated for the combined site
//     <path>/                               each experiment's built site, e.g. dist/rra/
//   functions/<path>/     each experiment's Pages Functions, e.g. functions/rra/api/pilot.ts -> /rra/api/pilot
//                         (generated, git-ignored: edit the experiment's own functions/ folder instead)
//
// Usage: node build.mjs [--skip-experiment-build]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = "https://plainlab.dev";

// Experiments served from folders on plainlab.dev. Adding one is one line:
//   path  the URL folder (plainlab.dev/<path>/), lowercase letters, digits and dashes
//   dir   the experiment's project folder, relative to this file. Contract:
//         `npm run build` writes <dir>/site/, whose URLs are already written as /<path>/...;
//         optional <dir>/site/_headers and _redirects may only contain rules under /<path>/, redirects may only
//         point inside /<path>/ or at a shared root page, and no header may be set twice for the same URL;
//         optional <dir>/functions/ becomes /<path>/... routes; give it its own D1 binding in wrangler.toml.
export const EXPERIMENTS = [
  { path: "rra", dir: "../rra-tracker/landing" },
  // { path: "short-lets", dir: "../short-lets/landing" },
  // { path: "cbam", dir: "../cbam/landing" },
];

const ROOT_SITE = path.join(here, "site");
const ROOT_SKIP = new Set([".git", ".github", ".gitignore", ".nojekyll", "CNAME", "README.md", ".DS_Store"]);
// Root-site pages an experiment may link to on the same origin.
const ROOT_LINKS = [/^\/$/, /^\/privacy\/(#.*)?$/, /^\/terms\/(#.*)?$/, /^\/[^/]+\.svg$/];

const dist = path.join(here, "dist");
const functionsOut = path.join(here, "functions");
const MARKER = ".generated-by-build-mjs";
const skipExperimentBuild = process.argv.includes("--skip-experiment-build");

const fail = (msg) => {
  console.error(`build.mjs: ${msg}`);
  process.exit(1);
};

// 1. Clean. functions/ is ours only if we created it.
fs.rmSync(dist, { recursive: true, force: true });
if (fs.existsSync(functionsOut)) {
  if (!fs.existsSync(path.join(functionsOut, MARKER))) fail("functions/ exists but was not made by this script; move it away first.");
  fs.rmSync(functionsOut, { recursive: true, force: true });
}

// 2. Root site, unchanged.
if (!fs.existsSync(path.join(ROOT_SITE, "index.html"))) fail(`root site not found at ${ROOT_SITE}`);
fs.mkdirSync(dist, { recursive: true });
for (const name of fs.readdirSync(ROOT_SITE)) {
  if (ROOT_SKIP.has(name)) continue;
  fs.cpSync(path.join(ROOT_SITE, name), path.join(dist, name), { recursive: true });
}
const rootEntries = new Set(fs.readdirSync(dist));

// 3. Site-wide extras (404, headers). Never overwrite a root-site file.
for (const name of fs.readdirSync(path.join(here, "static"))) {
  if (name === ".DS_Store") continue;
  if (rootEntries.has(name)) fail(`static/${name} would overwrite site/${name}`);
  fs.cpSync(path.join(here, "static", name), path.join(dist, name), { recursive: true });
}
// Without a top-level 404.html Cloudflare Pages switches to SPA mode and answers every unknown URL with index.html.
if (!fs.existsSync(path.join(dist, "404.html"))) fail("dist/404.html is missing");

// 4. Experiments.
const listFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true, recursive: true })
  .filter((d) => d.isFile()).map((d) => path.join(d.parentPath ?? d.path, d.name));

const inside = (url, prefix) => url === prefix || url.startsWith(`${prefix}/`) || url.startsWith(`${prefix}?`) || url.startsWith(`${prefix}#`);
const hasDotSegment = (url) => /(^|\/)\.\.?(\/|$|[?#])/.test(url) || /%2e/i.test(url);

// _headers: rule lines start at column 0, header lines are indented "Name: value" ("! Name" removes one).
function parseHeaders(text) {
  const rules = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) rules.push({ pattern: line.trim(), names: [] });
    else if (rules.length && !line.trim().startsWith("!")) {
      const name = line.trim().split(":")[0].trim().toLowerCase();
      if (name) rules.at(-1).names.push(name);
    }
  }
  return rules;
}
// Could one URL match both patterns? Conservative: equal, or one is a "/x/*" prefix of the other.
const overlaps = (a, b) => {
  const covers = (wide, narrow) => wide === narrow || (wide.endsWith("*") && narrow.startsWith(wide.slice(0, -1)));
  return covers(a, b) || covers(b, a);
};

/** Validates an experiment's _headers and appends it to dist/_headers. Pages joins duplicate headers, so refuse them. */
function appendHeaders(file, prefix, target, label) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, "utf8");
  const mine = parseHeaders(text);
  for (const r of mine) if (!inside(r.pattern, prefix)) fail(`${file}: rule "${r.pattern}" is outside ${prefix}/`);
  const existing = parseHeaders(fs.readFileSync(target, "utf8")).filter((r) => r.pattern.startsWith("/"));
  const all = [...existing.map((r) => ({ ...r, from: "dist/_headers" })), ...mine.map((r) => ({ ...r, from: label }))];
  for (const [i, a] of all.entries()) {
    for (const b of all.slice(i + 1)) {
      if (b.from !== label || !overlaps(a.pattern, b.pattern)) continue;
      const dup = a.names.find((n) => b.names.includes(n));
      if (dup) fail(`${label}: "${dup}" is set by both "${a.pattern}" (${a.from}) and "${b.pattern}"; Pages would join the two values`);
    }
  }
  fs.appendFileSync(target, `\n# ---- ${prefix}/ (from ${label}) ----\n${text.trim()}\n`);
  fs.rmSync(file);
}

/** Validates an experiment's _redirects (source and destination) and appends it to dist/_redirects. */
function appendRedirects(file, prefix, target, label) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, "utf8");
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const [source, dest, status = "302", ...extra] = line.trim().split(/\s+/);
    const where = `${file}: "${line.trim()}"`;
    if (!dest || extra.length) fail(`${where}: expected "source destination [status]"`);
    if (!inside(source, prefix)) fail(`${where}: source is outside ${prefix}/`);
    if (!["301", "302", "303", "307", "308"].includes(status)) fail(`${where}: only 301/302/303/307/308 redirects (no 200 rewrites or 404s)`);
    if (hasDotSegment(dest) || !(inside(dest, prefix) || ROOT_LINKS.some((re) => re.test(dest)))) {
      fail(`${where}: destination must stay inside ${prefix}/ or be a shared root page (no other hosts, no ..)`);
    }
  }
  fs.appendFileSync(target, `\n# ---- ${prefix}/ (from ${label}) ----\n${text.trim()}\n`);
  fs.rmSync(file);
}

const built = [];
for (const exp of EXPERIMENTS) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(exp.path)) fail(`bad experiment path "${exp.path}"`);
  if (rootEntries.has(exp.path)) fail(`experiment path "${exp.path}" collides with site/${exp.path}`);
  const dir = path.resolve(here, exp.dir);
  const prefix = `/${exp.path}`;
  if (!skipExperimentBuild) {
    console.log(`\n== Building ${prefix}/ in ${path.relative(here, dir)}`);
    execFileSync("npm", ["run", "--silent", "build"], { cwd: dir, stdio: "inherit" });
  }
  const site = path.join(dir, "site");
  if (!fs.existsSync(path.join(site, "index.html"))) fail(`${site}/index.html missing; run npm run build in ${dir}`);
  const target = path.join(dist, exp.path);
  const links = fs.readdirSync(site, { withFileTypes: true, recursive: true }).filter((d) => d.isSymbolicLink());
  if (links.length) fail(`${site}: symlinks are not copied (${links.map((d) => d.name).join(", ")})`);
  fs.cpSync(site, target, { recursive: true });
  appendHeaders(path.join(target, "_headers"), prefix, path.join(dist, "_headers"), `${exp.dir}/site/_headers`);
  appendRedirects(path.join(target, "_redirects"), prefix, path.join(dist, "_redirects"), `${exp.dir}/site/_redirects`);
  for (const special of ["_routes.json", "_worker.js", "robots.txt", "sitemap.xml"]) {
    if (fs.existsSync(path.join(target, special))) fail(`${exp.path}: ${special} must come from the combined build, not the experiment`);
  }

  // Every root-absolute URL in the experiment's pages must stay inside its folder or point at a shared root page.
  for (const file of listFiles(target).filter((f) => f.endsWith(".html"))) {
    const html = fs.readFileSync(file, "utf8");
    for (const [, attr, url] of html.matchAll(/\b(href|src|action)="(\/[^"]*)"/g)) {
      if (url.startsWith("//")) continue; // another host, like https://
      if (hasDotSegment(url)) fail(`${path.relative(dist, file)}: ${attr}="${url}" has a . or .. segment`);
      if (!inside(url, prefix) && !ROOT_LINKS.some((re) => re.test(url))) {
        fail(`${path.relative(dist, file)}: ${attr}="${url}" is outside ${prefix}/ (write it as ${prefix}${url})`);
      }
    }
  }

  const fnDir = path.join(dir, "functions");
  const hasFunctions = fs.existsSync(fnDir);
  if (hasFunctions) fs.cpSync(fnDir, path.join(functionsOut, exp.path), { recursive: true });
  const noindex = /<meta name="robots" content="[^"]*noindex/i.test(fs.readFileSync(path.join(target, "index.html"), "utf8"));
  built.push({ ...exp, prefix, hasFunctions, noindex });
}
if (fs.existsSync(functionsOut)) {
  fs.writeFileSync(path.join(functionsOut, MARKER), "Generated by build.mjs from each experiment's functions/. Do not edit.\n");
}

// 5. robots.txt and sitemap.xml for the combined site.
const today = new Date().toISOString().slice(0, 10);
// An experiment page joins the sitemap only once its index.html drops noindex (mixed signals otherwise).
const pages = ["/", ...["privacy", "terms"].filter((p) => rootEntries.has(p)).map((p) => `/${p}/`),
  ...built.filter((e) => !e.noindex).map((e) => `${e.prefix}/`)];
fs.writeFileSync(path.join(dist, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((p) => `  <url><loc>${ORIGIN}${p}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>
`);
fs.writeFileSync(path.join(dist, "robots.txt"), [
  "User-agent: *",
  "Allow: /",
  ...built.filter((e) => e.hasFunctions).map((e) => `Disallow: ${e.prefix}/api/`),
  "",
  `Sitemap: ${ORIGIN}/sitemap.xml`,
  "",
].join("\n"));

console.log(`\nBuilt dist/ for ${ORIGIN}`);
console.log(`  /            root site from site/ (${[...rootEntries].sort().join(", ")})`);
for (const e of built) {
  console.log(`  ${e.prefix}/`.padEnd(15) + `${e.dir}${e.hasFunctions ? `, functions -> functions/${e.path}/` : ""}${e.noindex ? " (noindex: left out of sitemap.xml until noindex is removed)" : ", in sitemap.xml"}`);
}
