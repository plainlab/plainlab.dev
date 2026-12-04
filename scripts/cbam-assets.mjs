// Builds the CBAM calculator's browser files into docs/assets/cbam/ (called by scripts/build.mjs).
//
//   src/cbam/{calc,countries,logic,csv,store}.js   copied as is (plain ES modules, no DOM, tested in Node)
//   src/cbam/data/cbam-goods.json                   → goods-data.js      (`export default {...}`)
//   src/cbam/data/countries.json                    → countries-data.js  (`export default {...}`)
//   src/static/assets/cbam/calculator.js            the page's UI module (already copied with src/static)
//
// Every relative import ("./calc.js") is rewritten to carry the imported file's content hash
// ("./calc.js?v=1a2b3c4d"), so a browser never mixes a fresh module with a cached old one. The CSV
// template is written to docs/cbam/calculator/import-template.csv from TEMPLATE_CSV in csv.js.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { TEMPLATE_CSV } from "../src/cbam/csv.js";

const MODULES = ["calc.js", "countries.js", "logic.js", "csv.js", "store.js"];
const DATA = { "goods-data.js": "cbam-goods.json", "countries-data.js": "countries.json" };
const IMPORT_RE = /(\bfrom\s*|\bimport\s*)"(\.\/[\w-]+\.js)"/g;

const hash = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 8);

/** @param {string} root repo root @param {string} out docs/ */
export function buildCbamAssets(root, out) {
  const dir = path.join(out, "assets/cbam");
  fs.mkdirSync(dir, { recursive: true });
  for (const f of MODULES) fs.copyFileSync(path.join(root, "src/cbam", f), path.join(dir, f));
  for (const [f, json] of Object.entries(DATA)) {
    const data = JSON.parse(fs.readFileSync(path.join(root, "src/cbam/data", json), "utf8"));
    fs.writeFileSync(path.join(dir, f), `// Built from src/cbam/data/${json} by scripts/cbam-assets.mjs. Don't edit.\nexport default ${JSON.stringify(data)};\n`);
  }

  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
  const done = new Map();
  const visiting = new Set();
  const rewrite = (name) => {
    if (done.has(name)) return done.get(name);
    if (visiting.has(name)) throw new Error(`assets/cbam: import cycle through ${name}`);
    visiting.add(name);
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) throw new Error(`assets/cbam: missing module ${name}`);
    const src = fs.readFileSync(file, "utf8").replace(IMPORT_RE, (_, kw, spec) => `${kw}"${spec}?v=${rewrite(spec.slice(2))}"`);
    fs.writeFileSync(file, src);
    visiting.delete(name);
    const v = hash(src);
    done.set(name, v);
    return v;
  };
  for (const f of files) rewrite(f);

  const tpl = path.join(out, "cbam/calculator/import-template.csv");
  fs.mkdirSync(path.dirname(tpl), { recursive: true });
  fs.writeFileSync(tpl, TEMPLATE_CSV);
  return files;
}
