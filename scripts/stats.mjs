#!/usr/bin/env node
// Waitlist sign-ups per project, from the D1 database.
//   npm run stats                       local database (.wrangler/state, used by `npm run dev`)
//   npm run stats -- --remote           the deployed database (needs `wrangler login`)
//   npm run stats -- --persist-to DIR   a local database kept in DIR (used by the smoke test)
//   npm run stats -- --json             machine-readable output
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROJECTS = ["rra", "councils", "short-lets-england", "short-lets-scotland", "cbam", "cbam-vault"];
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const where = args.includes("--remote") ? ["--remote"] : ["--local"];
const persist = args.indexOf("--persist-to");
if (persist >= 0) where.push("--persist-to", args[persist + 1]);

const SQL = `SELECT project, COUNT(*) AS signups,
  SUM(created_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-7 days')) AS last_7_days,
  MAX(created_at) AS latest
FROM waitlist GROUP BY project`;

const raw = execFileSync(
  path.join(root, "node_modules/.bin/wrangler"),
  ["d1", "execute", "plainlab_site", ...where, "--json", "--command", SQL.replace(/\s+/g, " ")],
  { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
const rows = JSON.parse(raw)[0].results;
const by = Object.fromEntries(rows.map((r) => [r.project, r]));
const table = PROJECTS.map((p) => ({
  project: p,
  signups: by[p]?.signups ?? 0,
  last_7_days: by[p]?.last_7_days ?? 0,
  latest: by[p]?.latest ?? "",
}));
for (const r of rows) if (!PROJECTS.includes(r.project)) table.push({ project: `${r.project} (unknown)`, signups: r.signups, last_7_days: r.last_7_days, latest: r.latest });
const total = table.reduce((n, r) => n + r.signups, 0);

if (asJson) {
  console.log(JSON.stringify({ total, projects: table }, null, 2));
} else {
  console.log(`Waitlist sign-ups by project (${where.includes("--remote") ? "remote" : "local"} database)\n`);
  const w = Math.max(...table.map((r) => r.project.length), 7);
  console.log(`${"project".padEnd(w)}  signups  last 7 days  latest`);
  for (const r of table) console.log(`${r.project.padEnd(w)}  ${String(r.signups).padStart(7)}  ${String(r.last_7_days).padStart(11)}  ${r.latest}`);
  console.log(`${"total".padEnd(w)}  ${String(total).padStart(7)}`);
}
