# plainlab.dev

The PlainLab studio site: a home page listing our products and experiments, one landing page per in-house experiment, privacy and terms. Static HTML built into `docs/`, plus one Cloudflare Pages Function (`POST /api/waitlist`) that stores waitlist sign-ups in a D1 (SQLite) database.

**Nothing is deployed.** No Cloudflare project or D1 database exists yet, and this branch is not merged into `master`. See [Owner go-ahead list](#owner-go-ahead-list).

## Pages

| Path | What it is | Waitlist project |
| --- | --- | --- |
| `/` | Studio home: the studio intro with the live products (Mergram, then GlowingFables) featured beside it, then Experiments (a compact list) and the dates the UK experiments track, built from `src/data/products.json` | – |
| `/rra/` | Renters' Rights Act register tracker | `rra` |
| `/rra/register-deadlines-by-region/` | GOV.UK registration windows by region | `rra` |
| `/rra/councils/` | Council licensing pages (Medway stub) | `councils` |
| `/short-lets/` | England short-let register | `short-lets-england` |
| `/short-lets/scotland/` | Scotland short-let licence renewals | `short-lets-scotland` |
| `/cbam/` | UK CBAM threshold tracker | `cbam` |
| `/cbam/calculator/` | UK CBAM £50,000 threshold calculator: runs in the browser, data in `localStorage` only. A reminder form (`detail` "calculator: monthly reminder") and, once a monthly check is recorded, the Records vault offer (`detail` "calculator: vault offer 19 GBP per month") | `cbam`, `cbam-vault` |
| `/privacy/` | Privacy notice | – |
| `/terms/` | Terms of use | – |
| `/thanks/` | After a no-JavaScript sign-up (noindex) | – |
| `/404.html` | Not found (noindex) | – |

Every fact on the project pages links to its official source (GOV.UK, HMRC, council sites). The region dates come from `src/data/rra-regions.json`, copied from the GOV.UK page named in that file.

## Layout

```
src/pages/          page bodies (one HTML fragment per page, with a meta comment at the top)
src/data/           data rendered into pages: products.json (every product) and the RRA region dates
src/static/         copied as-is: assets/site.css, assets/forms.js, _headers, _redirects, favicon, .nojekyll
scripts/build.mjs   wraps each page in the shared layout, writes docs/, sitemap.xml, robots.txt
scripts/products.mjs  product list rules and rendering (cards, experiment rows, 404 links, redirects)
server/waitlist.ts  waitlist logic (validation, origin check, honeypot, size cap, rate limit, insert)
functions/api/      the Pages Function route that calls server/waitlist.ts
migrations/         D1 schema
tests/              unit tests (vitest)
scripts/            check-links.mjs, smoke.mjs, stats.mjs
docs/               build output (committed, so GitHub Pages can also serve it)
src/cbam/           CBAM calculator logic (calc, countries, logic, csv, store) + HMRC goods data (see src/cbam/README.md)
src/static/assets/cbam/  the calculator page's UI module and stylesheet
scripts/cbam-assets.mjs  copies src/cbam/*.js and the data into docs/assets/cbam/ with hashed imports
apps/app/           app.plainlab.dev (RRA Register Tracker, Short-lets and CBAM Records apps; see apps/app/README.md)
```

No runtime dependencies, no web fonts, no trackers, no third-party scripts, no cookies. The CSP in `src/static/_headers` allows only same-origin scripts, styles and requests.

## Setup

Needs Node 20+ (tested with Node 24).

```sh
npm install
```

No secrets or `.dev.vars` are needed. `wrangler.toml` holds the only settings: `ALLOWED_ORIGINS` and `RATE_LIMIT`.

## Build

```sh
npm run build
```

Writes `docs/`. The build fails if a page is missing its title or description, has a duplicate title or description, does not have exactly one `<h1>`, uses inline `style=` or contains inline or third-party scripts. A page can load its own files with `"styles"` and `"scripts"` in its meta comment (paths under `/assets/`; scripts load as ES modules).

`{{PUBLISH_DATE}}` (the "Last updated" date on privacy and terms) is filled at build time with today's date in London. Set `PUBLISH_DATE=YYYY-MM-DD` to rebuild with a fixed date. The build fails if any other `{{PLACEHOLDER}}` is left in a page.

## Run locally

```sh
npm run dev
```

Builds, applies the D1 migration to a local database in `.wrangler/`, and serves the site with the real waitlist function at <http://localhost:8788>. Stop it with Ctrl+C.

For a quick look at the pages only (no waitlist), with caching turned off:

```sh
npm run preview            # or: npm run preview -- --port 4321
```

It prints a localhost address and this machine's network addresses (e.g. `http://192.168.x.x:4173/`). Use a network address in browsers that block `localhost`, such as a sandboxed agent browser. If a browser still shows an old copy, add `?t=1` to the address. Stylesheet and script links carry a content hash (`site.css?v=…`), so visitors get the new files after each deploy.

The apps at app.plainlab.dev run on their own (stop each with Ctrl+C; details, and how to see each app on day 1 and after its free days with a pinned "today", in apps/app/README.md):

```sh
npm run app:dev            # RRA Register Tracker   http://localhost:8789/rra/
npm run app:shortlets:dev  # Short-lets             http://localhost:8789/short-lets/
npm run app:cbam:dev       # CBAM Records           http://localhost:8789/cbam/  ("Try it with fake sample data" on the log)
```

Sign-ups made locally are counted by:

```sh
npm run stats              # local database
npm run stats -- --json    # machine-readable
```

## Test

```sh
npm test            # unit tests: parsing, validation, origin check, honeypot, project list
npm run typecheck   # strict TypeScript
npm run links       # internal links and #anchors, canonicals, sitemap = every indexable page
npm run links -- --external   # also fetch external links
npm run smoke       # end-to-end against `wrangler pages dev` with a throwaway database
npm run check       # all of the above (except --external), in order, then the three app smoke tests
```

The smoke test starts its own server on a free port and stops it at the end. It checks:

- every page and the CSP header;
- one sign-up per project, a repeat sign-up and the no-JavaScript redirect;
- rejections: invalid fields, an unknown project, a foreign or missing origin, the honeypot, an oversized body and an unsupported content type;
- the rate limit;
- the per-project counts from `npm run stats`;
- the CBAM calculator: CSP, no inline code, every module it imports (with its `?v=` hash), the 41-row goods list, the CSV template and both sign-up forms' lists and detail tags (`cbam` and `cbam-vault`), and that the vault card is hidden until a check is recorded;
- privacy and terms: a real "Last updated" date and no placeholder or draft text.

## Waitlist API

`POST /api/waitlist` takes JSON (from `assets/forms.js`) or a normal form post (no JavaScript).

| Field | Rules |
| --- | --- |
| `project` | required: `rra`, `councils`, `short-lets-england`, `short-lets-scotland`, `cbam`, `cbam-vault` |
| `email` | required, max 254 characters, stored lower-case; the domain must be letters, digits, hyphens and dots (same pattern in `forms.js`, checked by a test) |
| `consent` | required: `yes` (the checkbox) |
| `name`, `company`, `detail` | optional, max 100 / 150 / 200 characters |
| `referrer`, `utm_source`, `utm_medium`, `utm_campaign` | optional; only the referrer's host is stored |
| `website` | honeypot: if filled, the request answers success and stores nothing |

The checks run in this order:

1. The `Origin` header must be the site itself or listed in `ALLOWED_ORIGINS` (403 otherwise).
2. The body is at most 8 KB (413).
3. The body must be JSON or urlencoded (415).
4. The honeypot field.
5. The fields are validated (400).
6. Each IP may post `RATE_LIMIT` times per 10 minutes (429). The IP is stored only as a SHA-256 hash with the date, and those rows are deleted after an hour.

A repeat sign-up for the same project and email gets the same answer as a new one, and no second row is stored. Different projects are separate: an email on `cbam` that also asks about the vault gets a second row under `cbam-vault`.

Without JavaScript, the browser checks the required fields first. Success then redirects (303) to `/thanks/?project=…`, and a server-side error redirects back to the project page at `#waitlist-invalid` or `#waitlist-rate`, where CSS (`:target`) shows the message, so no script is needed. Other methods than POST get 405. API responses set their own `no-store`, `nosniff`, `no-referrer` and CSP headers, because `_headers` only covers static files.

### Adding a project

1. Add it to `PROJECTS` in `server/waitlist.ts` and to `WAITLISTS` in `scripts/build.mjs` (a test checks they match), and to `PROJECTS` in `scripts/stats.mjs`.
2. Add a page in `src/pages/<path>/index.html` with a `<!--@waitlist {"project": "…"}-->` block.
3. Run `npm run check`.

## Add a product

Every product lives in one entry in `src/data/products.json`. The home page lists, the 404 page, which product pages go in `sitemap.xml`, and the redirects for retired products are all built from it. Each live product is featured in the home hero, stacked in `order` (`<!--@products {"status": "live", "feature": true}-->`: logo, Live badge, `tagline`, `detail` and one primary `linkText` button). Mergram (order 10) and GlowingFables (order 20) are live; keep live products to two or three, since they stack; experiments show as one compact row each (name, `tagline`, `market` tag, `keyDate` if any, badge), so keep their sources on the tool's own page. The three dates in the Experiments section's dark panel are written by hand in `src/pages/index.html`. The header nav is Products, Experiments and Sign in; inside an experiment's pages, Experiments carries `aria-current="true"`. The footer is fixed at five studio links (Products, Experiments, Privacy, Terms, Contact; `FOOTER` in `scripts/build.mjs`) and the header has a Sign in link to app.plainlab.dev.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Short unique id, lowercase with hyphens |
| `name` | yes | Shown as the card or row title and on the 404 page |
| `status` | yes | `live` (featured at the top of the home page), `experiment` (under **Experiments**) or `retired` (not shown) |
| `order` | yes | Sort order, lowest first |
| `url` | yes | `https://…` for a product on its own site, or `/folder/` for a page on plainlab.dev |
| `tagline` | yes | One line saying what it does (keep an experiment's under 100 characters: it's its row text) |
| `linkText` | yes | Text of the link at the bottom of a card (rows link the name instead) |
| `detail` | no | A second line (cards only) |
| `market` | no | Who it's for, e.g. `UK letting agents` (the tag on a row) |
| `highlight` | no | A dated fact, shown in bold on a card (not on rows). It needs a `source` |
| `source` | no | `{ "label": "...", "url": "https://..." }` for that fact (cards only) |
| `logo` | no | Path under `src/static`, e.g. `/assets/logos/name.svg`. Without one, the card shows the first letter of the name, or `mark` if set |
| `stage` | no | `free` adds "· free to try" to the badge and needs `app.signup`, `app.signin` and `app.plan`; `waitlist` adds "· waitlist" |
| `hidden` | no | `true` = not listed anywhere. Its pages are still built but get `noindex` and stay out of the sitemap |
| `redirectTo` | no | For a retired `/folder/` product: where its old URLs go (default `/`) |
| `app` | no | `{ "name", "path", "oneLine" }`: a card on the app.plainlab.dev launcher linking to that app (apps/app/README.md, PlainLab account and sign-in). For stage `free` also `signup` and `signin`, both `/?next=<path>` (the launcher, e.g. `/?next=/cbam/`; the build checks this) and `plan: { "free": [lines], "prices": [lines] }`, worded as in the product's mvp-spec.md "Paywall rule" |

Common changes, each a one-entry edit followed by `npm run check`:

- **External product:** add an entry with an `https://` URL, plus a logo in `src/static/assets/logos/` if there is one.
- **New experiment page on plainlab.dev:** add the entry with `url: "/folder/"` and create `src/pages/folder/index.html`. The build fails if the page is missing. For a waitlist, also follow [Adding a project](#adding-a-project).
- **Open an experiment's app:** set `stage` to `free` with the `app` links and plan above, and put `<!--@start-free {"product": "id"}-->` (Start free and Sign in buttons with a one-line plan) and `<!--@start-free {"product": "id", "section": true}-->` (the band with the free plan and prices, `id="start"`) on its pages. The link check fails if a Start free or Sign in link points at a page or `#/route` the app doesn't have.
- **Promote an experiment:** change `status` to `live`.
- **Retire one:** set `status` to `retired`. For a `/folder/` product, its pages are no longer built and `/folder/*` gets a 301 to `redirectTo` in `docs/_redirects`. That works on Cloudflare Pages only; GitHub Pages would show the 404 page. Keep the source folder if you might bring it back. The link check flags any page that still links to it.

## Deploy (owner only)

Do these steps only after the go-ahead list below is cleared. Cloudflare Pages, Functions and D1 are free at this traffic level. Creating the account and project is a sign-up, so the owner does it.

1. `npx wrangler login` (your Cloudflare account).
2. `npx wrangler d1 create plainlab_site`, then paste the printed `database_id` into `wrangler.toml` in place of the zeros.
3. `npm run db:migrate:remote` creates the tables in the real database.
4. `npx wrangler pages project create plainlab-dev --production-branch main`.
5. `npm run deploy` builds and uploads `docs/` and the function. Check the `*.pages.dev` URL it prints, including one test sign-up and `npm run stats -- --remote`. Then delete the test row (see below).
6. In the Pages project, go to **Custom domains** and add `plainlab.dev`. Cloudflare shows the DNS change. Today the domain points at GitHub Pages (the `CNAME` file), so this is the moment the live site switches.
7. After the switch, turn off GitHub Pages for this repo, or leave it as a fallback: `docs/` holds a full static copy with `CNAME` and `.nojekyll`, so the GitHub Pages source can be set to `/docs`. Pages still load there, but the waitlist forms won't work, because GitHub Pages can't run the function.

The current site is published from `master` by GitHub Pages, so pushing or merging this branch to `master` changes the live site even before Cloudflare is set up. Push or merge only once the owner has said so. The local push URL is set to `no-push-until-owner-approves` on purpose. To restore it: `git remote set-url --push origin git@github.com:plainlab/plainlab.dev.git`.

### Data requests

The privacy notice promises deletion on request, and deletion at launch or after 24 months.

```sh
# delete one person from every list
npx wrangler d1 execute plainlab_site --remote --command "DELETE FROM waitlist WHERE email = 'person@example.com'"
# delete sign-ups older than 24 months
npx wrangler d1 execute plainlab_site --remote --command "DELETE FROM waitlist WHERE created_at < strftime('%Y-%m-%dT%H:%M:%SZ','now','-24 months')"
# export one project's list
npx wrangler d1 execute plainlab_site --remote --json --command "SELECT email, name, company, detail, created_at FROM waitlist WHERE project = 'rra'"
```

## Owner go-ahead list

Nothing below has been done. Each item needs the owner.

1. **Legal pages.** Privacy and terms name PlainLab only (no company or address yet, as the owner decided) and get their date at build time. Rebuild on the day you publish so "Last updated" is right. Add the company name and address when there is one.
2. **Mailbox.** `hi@plainlab.dev` must receive mail before launch. It is the contact, unsubscribe and deletion address.
3. **Facts.** Re-check the dated facts against their sources on the day you publish: the GOV.UK region dates, the short-let status and the HMRC CBAM wording. Each page shows the date it was checked.
4. **Cloudflare.** In the Cloudflare account that already holds the plainlab.dev DNS zone, create the D1 database and Pages project (Deploy steps 1–5). Free plan; no paid add-ons are needed.
5. **Domain switch.** Point plainlab.dev at Cloudflare Pages (Deploy step 6).
6. **Git.** Pushing this branch alone does not publish; merging into `master` does. The built site now lives in `docs/`, not the repo root, so if GitHub Pages still serves from `master` / root when you merge, plainlab.dev will show the README or a 404. Do one of these first: switch the domain to Cloudflare Pages (step 5), or set GitHub Pages' source to `master` / `/docs` in the repo settings at the same time as the merge.
7. **Retention.** Deleting sign-ups after 24 months is manual (query under Data requests); run it at launch and at least monthly after. The rate-limit codes are cleared on each form post, so with no traffic they can outlive the hour; the privacy notice says this.
8. **Old URLs.** `/privacy.html` and `/terms.html` are redirected by `_redirects` on Cloudflare only. Check whether any app store listing links to the old privacy URL, and update it if so.
9. **CBAM calculator.** Before `/cbam/calculator/` goes live:
   - the "Start the vault free" button links to the PlainLab sign-in at `https://app.plainlab.dev/?next=/cbam/`, so CBAM Records (`apps/app`, `/cbam/`) must be deployed first (apps/app/README.md, CBAM Records → Deploy);
   - "Email me instead" posts to the separate `cbam-vault` list; export it with the query under Data requests (`project = 'cbam-vault'`);
   - ideally have a customs or tax professional read the rules list and the 12-month window, which follows HMRC's worked example.
10. **CBAM Records vault.** Create the `cbam_app` D1 database and put its id in `apps/app/wrangler.toml` and `apps/app/workers/reminders/wrangler.toml`; in Polar (sandbox first) create the £19/month product and set `POLAR_PRODUCT_CBAM_MONTHLY`, and the webhook secret `POLAR_WEBHOOK_SECRET_CBAM`. Steps in apps/app/README.md, CBAM Records → Deploy.
