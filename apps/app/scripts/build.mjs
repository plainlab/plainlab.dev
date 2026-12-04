// Builds apps/app/public into apps/app/dist, the folder Cloudflare Pages serves. The only change is
// the publish date on the terms and privacy pages: every `{{PUBLISHED}}` in .html and .js files becomes
// the build date in UK time (e.g. "4 December 2026"). Set PUBLISHED_ON=YYYY-MM-DD to pin it.
import { cpSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

console.log(`app build: public -> dist, published ${published} (${stamped} file${stamped === 1 ? "" : "s"} stamped)`);
