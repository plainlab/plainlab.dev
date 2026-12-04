// Builds apps/app/public into apps/app/dist, the folder Cloudflare Pages serves. Changes on the way:
//  - every `{{PUBLISHED}}` in .html and .js files becomes the build date in UK time (e.g. "4 December
//    2026"), for the terms and privacy pages. Set PUBLISHED_ON=YYYY-MM-DD to pin it.
//  - index.html, the sign-in page at app.plainlab.dev/, gets one card per app from src/data/products.json
//    (scripts/launcher.mjs), plus the PlainLab favicon and Outfit font copied from the site's src/static.
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { loadApps, renderLauncher } from "./launcher.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(app, "public");
const out = path.join(app, "dist");

function publishedOn() {
  const pinned = process.env.PUBLISHED_ON;
  if (pinned) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pinned)) throw new Error("PUBLISHED_ON must be YYYY-MM-DD");
    return new Date(`${pinned}T12:00:00Z`);
  }
  return new Date();
}
const published = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }).format(publishedOn());

rmSync(out, { recursive: true, force: true });
cpSync(src, out, { recursive: true });

const repo = path.resolve(app, "../..");
const apps = loadApps(repo);
const launcher = path.join(out, "index.html");
writeFileSync(launcher, renderLauncher(readFileSync(launcher, "utf8"), apps));
for (const a of apps) if (!statSync(path.join(out, a.path, "index.html"), { throwIfNoEntry: false })) throw new Error(`products.json: no app page at ${a.path}`);
copyFileSync(path.join(repo, "src/static/favicon.svg"), path.join(out, "favicon.svg"));
mkdirSync(path.join(out, "assets/fonts"), { recursive: true });
copyFileSync(path.join(repo, "src/static/assets/plainlab-ui.css"), path.join(out, "assets/plainlab-ui.css"));
for (const f of ["outfit-latin-wght.woff2", "OFL-Outfit.txt"]) copyFileSync(path.join(repo, "src/static/assets/fonts", f), path.join(out, "assets/fonts", f));

let stamped = 0;
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(html|js)$/.test(name)) {
      const text = readFileSync(p, "utf8");
      if (text.includes("{{PUBLISHED}}")) {
        writeFileSync(p, text.replaceAll("{{PUBLISHED}}", published));
        stamped++;
      }
    }
  }
})(out);

// Nothing else that looks like a template placeholder may ship.
(function check(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) check(p);
    else if (/\.(html|js)$/.test(name) && /\{\{[A-Z_]+\}\}/.test(readFileSync(p, "utf8"))) throw new Error(`unfilled placeholder in ${path.relative(app, p)}`);
  }
})(out);

console.log(`app build: public -> dist, published ${published} (${stamped} file${stamped === 1 ? "" : "s"} stamped), sign-in page lists ${apps.map((a) => a.name).join(", ")}`);
