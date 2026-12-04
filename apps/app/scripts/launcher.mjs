// The app.plainlab.dev/ launcher: one list item per app, built from the products in
// src/data/products.json that have an "app" entry ({ name, path, oneLine }), in their `order`.
// public/index.html holds the page; its <!--@apps--> becomes the cards (see scripts/build.mjs).
import fs from "node:fs";
import path from "node:path";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function loadApps(repoRoot) {
  const { products } = JSON.parse(fs.readFileSync(path.join(repoRoot, "src/data/products.json"), "utf8"));
  return appsFrom(products);
}

/** The apps to show, checked, in order. Retired products are left out. */
export function appsFrom(products) {
  const apps = products
    .filter((p) => p.app && p.status !== "retired")
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, ...p.app }));
  for (const a of apps) {
    const where = `products.json: ${a.id}.app`;
    for (const k of ["name", "path", "oneLine"]) if (typeof a[k] !== "string" || !a[k].trim()) throw new Error(`${where}: "${k}" is required`);
    if (!/^\/[a-z0-9-]+\/$/.test(a.path)) throw new Error(`${where}: path must look like /folder/`);
    if (a.oneLine.length > 120) throw new Error(`${where}: oneLine is over 120 characters`);
  }
  if (!apps.length) throw new Error("products.json: no product has an app entry");
  return apps;
}

/** One row per app. launcher.js fills in the plan badge and shows Open or Start once it knows who is signed in. */
export function appCards(apps) {
  return apps
    .map(
      (a) => `<li class="app" data-app="${esc(a.id)}" data-path="${esc(a.path)}">
      <span class="app-mark" aria-hidden="true">${esc(a.name[0])}</span>
      <span class="app-text"><h3 class="app-name"><a href="${esc(a.path)}">${esc(a.name)}</a></h3><span class="app-line">${esc(a.oneLine)}</span></span>
      <span class="app-state" data-state hidden><span class="badge" data-status></span><a class="btn btn-sm" data-open href="${esc(a.path)}" hidden>Open ${esc(a.name)}</a><button class="btn btn-line btn-sm" type="button" data-start hidden>Start free with ${esc(a.name)}</button></span>
    </li>`,
    )
    .join("\n    ");
}

/** Fills <!--@apps--> in the page; fails if it's missing or any other directive is left. */
export function renderLauncher(html, apps) {
  if (!html.includes("<!--@apps-->")) throw new Error("public/index.html: <!--@apps--> is missing");
  const out = html.replace("<!--@apps-->", appCards(apps));
  const left = out.match(/<!--@[\w-]+/);
  if (left) throw new Error(`public/index.html: unknown directive ${left[0]}`);
  return out;
}
