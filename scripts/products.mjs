// The product list: src/data/products.json -> home page cards and rows, 404 links, _redirects,
// and which product pages are built, hidden from the sitemap, or dropped.
//
// status   "live" (featured at the top of the home page), "experiment" (listed under Experiments),
//          "retired" (not listed; an internal product's pages are not built and its path
//          redirects to `redirectTo`, default "/", via _redirects on Cloudflare Pages)
// stage    optional badge suffix: "waitlist" or "free" ("Experiment · free to try")
// app      the signed-in app on app.plainlab.dev: { name, path, oneLine } for its sign-in card, and for
//          stage "free" also signup, signin (paths there) and plan { free: [lines], prices: [lines] },
//          which the tool page renders with <!--@start-free {"product": id}--> (startFreeHtml)
// hidden   true = not listed anywhere, but an internal product's pages are still built,
//          with noindex and left out of sitemap.xml (for drafts and soft launches)
import fs from "node:fs";
import path from "node:path";

export const STATUSES = { live: "Live", experiment: "Experiment", retired: "Retired" };
const STAGES = { waitlist: "waitlist", free: "free to try" };
export const APP_ORIGIN = "https://app.plainlab.dev";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function loadProducts(root) {
  return JSON.parse(fs.readFileSync(path.join(root, "src/data/products.json"), "utf8")).products;
}

export const isInternal = (p) => p.url.startsWith("/");
export const listed = (list, status) =>
  list
    .filter((p) => !p.hidden && p.status !== "retired" && (!status || p.status === status))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
export const retiredPrefixes = (list) => list.filter((p) => p.status === "retired" && isInternal(p)).map((p) => p.url);
export const hiddenPrefixes = (list) => list.filter((p) => p.hidden && p.status !== "retired" && isInternal(p)).map((p) => p.url);

// Throws on the first problem. `routes` are the built page routes; `staticDir` is checked for logos.
export function validateProducts(list, { routes, staticDir } = {}) {
  const ids = new Set();
  for (const p of list) {
    const where = `products.json: ${p.id ?? p.name ?? "(entry)"}`;
    for (const k of ["id", "name", "status", "url", "tagline", "linkText"]) if (!p[k]) throw new Error(`${where}: "${k}" is required`);
    if (typeof p.order !== "number") throw new Error(`${where}: "order" must be a number`);
    if (!/^[a-z0-9-]+$/.test(p.id)) throw new Error(`${where}: id must be lowercase letters, digits and hyphens`);
    if (ids.has(p.id)) throw new Error(`${where}: duplicate id`);
    ids.add(p.id);
    if (!STATUSES[p.status]) throw new Error(`${where}: status must be one of ${Object.keys(STATUSES).join(", ")}`);
    if (p.stage && !STAGES[p.stage]) throw new Error(`${where}: stage must be one of ${Object.keys(STAGES).join(", ")}`);
    if (isInternal(p)) {
      if (!/^\/[a-z0-9/-]+\/$/.test(p.url)) throw new Error(`${where}: internal url must look like /folder/`);
      if (p.status !== "retired" && routes && !routes.includes(p.url)) throw new Error(`${where}: no page at ${p.url} (add src/pages${p.url}index.html)`);
      if (p.redirectTo && !p.redirectTo.startsWith("/") && !p.redirectTo.startsWith("https://")) throw new Error(`${where}: redirectTo must be a path or https URL`);
    } else if (!p.url.startsWith("https://")) {
      throw new Error(`${where}: url must start with / or https://`);
    }
    if (p.logo && staticDir && !fs.existsSync(path.join(staticDir, p.logo))) throw new Error(`${where}: logo ${p.logo} not found in src/static`);
    if (p.stage === "free") {
      const a = p.app ?? {};
      for (const k of ["signup", "signin"])
        if (typeof a[k] !== "string" || a[k] !== `/?next=${a.path}`) throw new Error(`${where}: stage "free" needs app.${k}: "/?next=${a.path ?? "/app/"}", the PlainLab sign-in on ${APP_ORIGIN}, which then opens the app`);
      const plan = a.plan ?? {};
      for (const k of ["free", "prices"])
        if (!Array.isArray(plan[k]) || !plan[k].length || plan[k].some((l) => typeof l !== "string" || !l.trim())) throw new Error(`${where}: stage "free" needs app.plan.${k}, a list of lines`);
      if (!plan.prices.every((l) => /£\d/.test(l))) throw new Error(`${where}: every app.plan.prices line needs a £ price`);
    }
    if (p.source && (!p.source.label || !p.source.url?.startsWith("https://"))) throw new Error(`${where}: source needs a label and an https url`);
  }
  return list;
}

export function redirectLines(list) {
  return list
    .filter((p) => p.status === "retired" && isInternal(p))
    .flatMap((p) => {
      const to = p.redirectTo ?? "/";
      return [`${p.url.slice(0, -1)}  ${to}  301`, `${p.url}*  ${to}  301`];
    });
}

const linkAttrs = (p) => (isInternal(p) ? "" : ' rel="noopener"');

const badgeText = (p) => (p.stage ? STAGES[p.stage][0].toUpperCase() + STAGES[p.stage].slice(1) : STATUSES[p.status]);

export function cardHtml(p) {
  const badge = badgeText(p);
  const mark = p.logo
    ? `<img class="card-logo" src="${esc(p.logo)}" alt="" width="48" height="48">`
    : `<span class="card-mark" aria-hidden="true">${esc(p.mark ?? p.name[0])}</span>`;
  return `<li class="card card-${esc(p.status)}">
        <div class="card-top">${mark}<span class="badge badge-${esc(p.status)}">${esc(badge)}</span></div>${p.market ? `
        <p class="for">${esc(p.market)}</p>` : ""}
        <h3><a href="${esc(p.url)}"${linkAttrs(p)}>${esc(p.name)}</a></h3>${p.highlight ? `
        <p class="date">${esc(p.highlight)}</p>` : ""}
        <p>${esc(p.tagline)}</p>${p.detail ? `
        <p>${esc(p.detail)}</p>` : ""}${p.source ? `
        <p class="src">Source: <a href="${esc(p.source.url)}" rel="noopener">${esc(p.source.label)}</a></p>` : ""}
        <p class="more"><a href="${esc(p.url)}"${linkAttrs(p)}>${esc(p.linkText)}</a></p>
      </li>`;
}

export const appUrl = (p, key) => APP_ORIGIN + p.app[key];

// A tool page's way into its app (stage "free"). <!--@start-free {"product": "rra"}--> gives the
// Start free and Sign in buttons with a one-line plan (for a hero); add "section": true for the full
// band with the free plan and every price, from products.json app.plan.
export function startFreeHtml(list, o) {
  const p = list.find((x) => x.id === o.product);
  if (!p) throw new Error(`@start-free: no product "${o.product}" in products.json`);
  if (p.stage !== "free") throw new Error(`@start-free: ${p.id} is not stage "free"`);
  const { plan } = p.app;
  const buttons = `<div class="actions">
      <a class="btn" href="${esc(appUrl(p, "signup"))}">Start free</a>
      <a class="btn btn-line" href="${esc(appUrl(p, "signin"))}">Sign in</a>
    </div>`;
  if (!o.section) return `${buttons}
    <p class="plan-line">${plan.free.map(esc).join(" ")} No card to start. <a href="#start">See prices</a>.</p>`;
  return `<section class="band${o.alt ? " band-alt" : ""}" id="start" aria-labelledby="start-title">
  <div class="wrap">
    <h2 id="start-title">${esc(o.heading ?? `Start using ${p.app.name}`)}</h2>
    <div class="plan">
      <div>
        <h3>Free</h3>
        <ul class="free-list">
          ${plan.free.map((l) => `<li>${esc(l)}</li>`).join("\n          ")}
          <li>No card to start.</li>
        </ul>
      </div>
      <div>
        <h3>Paid plans</h3>
        <ul>
          ${plan.prices.map((l) => `<li>${priceHtml(l)}</li>`).join("\n          ")}
        </ul>
      </div>
    </div>
    ${buttons}
    <p class="small">Prices in GBP. Anything you've saved stays readable and exportable on the free plan.</p>
  </div>
</section>`;
}

// "£29/month for up to 150 properties" or "CBAM Records: £19/month" -> big price, small unit, then what it covers.
function priceHtml(line) {
  const m = /^(?:(.+?): )?(£\d+)\/(month|year)(?: or (£\d+)\/(month|year))?(?: for (.+))?$/.exec(line);
  if (!m || (!m[1] && !m[6])) return esc(line);
  const alt = m[4] ? ` <small>or ${esc(m[4])}/${esc(m[5])}</small>` : "";
  const what = m[6] ? m[6][0].toUpperCase() + m[6].slice(1) : m[1];
  return `<span class="sr-only">${esc(line)}</span><span aria-hidden="true"><span class="price">${esc(m[2])}<small>/${esc(m[3])}</small>${alt}</span><span class="plan-for">${esc(what)}</span></span>`;
}

// One compact row for the home page's Experiments list: name (linked to the tool's page), one line,
// market tag and status badge. Dates, sources and detail stay on the tool's own page.
export function rowHtml(p) {
  return `<li class="row">
        <div class="row-main">
          <h3><a href="${esc(p.url)}"${linkAttrs(p)}>${esc(p.name)}</a></h3>
          <p>${esc(p.tagline)}</p>${p.market ? `
          <p class="row-for">For ${esc(/^[A-Z]{2}/.test(p.market) ? p.market : p.market[0].toLowerCase() + p.market.slice(1))}</p>` : ""}
        </div>
        ${p.keyDate ? `<p class="row-key"><small>${esc(p.keyDate.label)}</small><b>${esc(p.keyDate.date)}</b></p>` : "<span></span>"}
        <p class="row-meta"><span class="badge badge-${esc(p.status)}">${esc(badgeText(p))}</span></p>
      </li>`;
}

// The home page's featured Live products (each one): logo, name, Live badge, what it does, and one primary link out.
// The h2 id is unique per product so the panel can be labelled by it.
export function featureHtml(p) {
  const mark = p.logo
    ? `<img class="feature-logo" src="${esc(p.logo)}" alt="" width="56" height="56">`
    : `<span class="feature-logo card-mark" aria-hidden="true">${esc(p.mark ?? p.name[0])}</span>`;
  return `<article class="feature" aria-labelledby="feature-${esc(p.id)}">
      <div class="feature-top">${mark}<span class="badge badge-${esc(p.status)}">${esc(badgeText(p))}</span></div>${p.market ? `
      <p class="feature-for">For ${esc(p.market[0].toLowerCase() + p.market.slice(1))}</p>` : ""}
      <h2 id="feature-${esc(p.id)}">${esc(p.name)}</h2>
      <p class="feature-line">${esc(p.tagline)}</p>${p.detail ? `
      <p>${esc(p.detail)}</p>` : ""}
      <p class="feature-go"><a class="btn" href="${esc(p.url)}"${linkAttrs(p)}>${esc(p.linkText)}</a></p>
    </article>`;
}

// <!--@products {"status": "live", "feature": true}-->  the featured panel(s)
// <!--@products {"status": "live", "class": "one"}-->  cards
// <!--@products {"status": "experiment", "rows": true}-->  the compact list
export function productsHtml(list, o) {
  const items = listed(list, o.status);
  if (!items.length) return "";
  if (o.feature) return `<div class="features">\n    ${items.map(featureHtml).join("\n    ")}\n    </div>`;
  if (o.rows) return `<ul class="rows">\n      ${items.map(rowHtml).join("\n      ")}\n    </ul>`;
  return `<ul class="cards${o.class ? " " + esc(o.class) : ""}">\n      ${items.map(cardHtml).join("\n      ")}\n    </ul>`;
}

// Plain list items, for the footer and the 404 page.
export function productLinks(list) {
  return listed(list).map((p) => `<li><a href="${esc(p.url)}"${linkAttrs(p)}>${esc(p.name)}</a></li>`);
}
