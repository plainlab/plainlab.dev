# app.plainlab.dev

One Cloudflare Pages project (`plainlab-app`) for PlainLab's signed-in apps. It serves `/rra/` (RRA Register Tracker) now and `/short-lets/` later. Each product has its own D1 database: `RRA_DB` → `rra_app`.

**Nothing is deployed.** There is no Cloudflare project, D1 database or DNS record yet. Only `wrangler pages dev` with a local D1 is used.

## Layout

```
apps/app/
  wrangler.toml              Pages config: build output public/, D1 binding RRA_DB (placeholder id)
  package.json               marks this folder as the Pages project root (scripts live in the repo root)
  public/                    static files: _headers (CSP), rra/*.html (one page per screen), rra/assets/ (app.css, core.js, pages.js, Outfit fonts)
  functions/rra/api/[[path]].ts   routes /rra/api/* to src/rra/api.ts
  src/rra/                   server code: api, auth, crypto, http, validate, regions, board, fee, csv, importer, dates
  src/data/councils-to-regions.json   GOV.UK council → region list (Vega, from GOV.UK's PDF; source block inside)
  migrations/rra/            0001 schema, 0002 councils seed (generated from the JSON)
  scripts/                   councils-sql.mjs (writes 0002), smoke.mjs (API + headless-Chrome checks under wrangler)
  tests/                     vitest unit + API tests (API tests run on Node's built-in SQLite with the real migrations)
```

Region windows come from the repo's `src/data/rra-regions.json`, the same file the marketing pages use.

## UI (`/rra/`)

Plain HTML, CSS and JavaScript with no build step and no framework, so the strict CSP (`default-src 'self'`, no inline script or style, no CDN, self-hosted Outfit font) holds. Each page is a small HTML shell; `assets/core.js` has the shared helpers (API calls with the CSRF header, date and fee display, the page shell, form errors, CSV) and `assets/pages.js` has one controller per page, picked by `<body data-page>`.

| URL | Screen |
| --- | --- |
| `/rra/` | Sign in (password reset: "Contact PlainLab" at hi@plainlab.dev, no email is sent) |
| `/rra/signup` | Create the agency account |
| `/rra/board` | All properties: filters (region, status, due in 30 days, 28-day clock overdue, archived), sort, export CSV, Undo after archive |
| `/rra/property-new`, `/rra/property?id=` | Add a property (with an existing or new landlord); status stepper, details, key dates with GOV.UK Source links, fee estimate, history, archive/restore |
| `/rra/landlords`, `/rra/landlord?id=` | Landlords, their properties, add/edit/delete |
| `/rra/chase` | Chase list with copyable messages (closed windows are flagged urgent) |
| `/rra/fees` | Fee estimates per property, total and a calculator |
| `/rra/import` | CSV import: template, check, review problems (download as CSV), import the ready rows |
| `/rra/account` | Agency name and chaser email |
| `/rra/terms` | Terms and privacy, marked "Draft, not yet reviewed" |

Every screen has loading, empty, error and not-found states, works at 360px wide without sideways scrolling, never relies on colour alone, and shows the note that PlainLab never stores GOV.UK passwords or agent links. The app never says "compliant" or "non-compliant".

## Run, test

From the repo root:

```sh
npm install
npm run app:dev        # applies migrations to a local D1 in apps/app/.wrangler, serves http://localhost:8789
npm test               # all unit tests (site + app)
npm run app:smoke      # starts wrangler pages dev on a free port with a throwaway D1, runs API + browser checks, stops it
npm run check          # everything: build, typecheck, tests, links, site smoke, app smoke
npm run app:councils   # regenerate migrations/rra/0002_councils.sql after the councils JSON changes
```

No secrets or `.dev.vars` are needed. Open http://localhost:8789/rra/ after `npm run app:dev`.

### App smoke test

`apps/app/scripts/smoke.mjs` applies the migrations to a throwaway local D1, starts `wrangler pages dev`, runs the API checks, then drives headless Chrome (DevTools protocol, 360px wide) through the main flow: sign up, add a landlord, add a property, set it to "Property registered", check the chase list and the fee, import a CSV (with problem rows and the problems CSV), export a CSV, archive then Undo, archive again and restore from the Archived filter. It also opens every other page. Each page is checked for CSP violations, console errors, sideways scroll (content measured against 360px, so a mobile viewport stretching to fit can't hide it), exactly one `h1`, the logo inside a landmark, and footer, Source and chase-list links at least 24px tall. It also checks that the board's "Window closing or closed" chip shows the same properties as chase group 1. Everything it started is stopped on exit.

**Test clock.** GOV.UK's register opens on 15 December 2026, and the app refuses registered dates before that. To test registrations before then, the smoke passes `--binding RRA_TEST_TODAY=2027-03-18` to `wrangler pages dev`, which pins the app's "today" to 18 March 2027. On that date West Midlands' window has closed and East of England's is open. The API honours `RRA_TEST_TODAY` only when the request host is `localhost`, `127.0.0.1` or `[::1]`, and ignores it on any other host. Never set it in Cloudflare.

| Variable | Effect |
| --- | --- |
| `CHROME_PATH` | Chrome or Chromium to use. Otherwise it looks in the usual macOS and Linux places and the Playwright cache. |
| `RRA_SMOKE_BROWSER=0` | Skip the browser part (API checks only). If no Chrome is found, the browser part fails rather than silently passing. |
| `SMOKE_VERBOSE=1` | Log each step. |
| `SMOKE_SHOTS=<dir>` | Save a full-page screenshot of each checked screen. |

## API (`/rra/api`)

All bodies are JSON (`application/json`), except CSV import (`text/csv`). Errors are `{ ok: false, error, errors? }`, where `errors` maps a field to a message.

| Method & path | What it does |
| --- | --- |
| `POST /signup` `{agency_name, email, password, terms: true}` | Creates the agency and its one shared login. Signs in. |
| `POST /signin` `{email, password}` | Signs in. Returns `csrf`. |
| `POST /signout` | Ends the session. |
| `GET /session` | `{signed_in, csrf, user, agency, chase_count}` |
| `GET/PATCH /account` | Agency name and chaser email. |
| `GET /meta` | Regions, councils, source links, the "no GOV.UK passwords" note (public). |
| `GET/POST /landlords`, `GET/PATCH/DELETE /landlords/:id` | Landlords. Delete refuses while the landlord has properties. |
| `GET/POST /properties`, `GET/PATCH/DELETE /properties/:id` | Properties. The region is derived from the council. |
| `POST /properties/:id/archive`, `POST /properties/:id/restore` | Soft delete and undo. Archived properties leave the board, chase list and fee totals, and are read-only: editing or changing status gives 409 `archived`; archiving twice or restoring an active one is a 409. |
| `POST /properties/:id/status` `{status, registered_on?, property_number?, record_completed_on?, note?}` | Changes the status. Each change is logged. |
| `GET /properties/:id/history` | Status changes. |
| `GET /board?region=&status=&due30=1&overdue28=1&archived=1&sort=&dir=&as_of=` | The board rows with computed dates, the fee estimate and totals. |
| `GET /chase` | The chase list with ready-to-copy messages. |
| `GET /fee?registered_on=&property_id=` | One fee estimate. |
| `GET /export.csv` | The board as CSV (same filters as `/board`). |
| `GET /import/template.csv`, `POST /import[?dry_run=1]` | CSV import. Good rows are saved in one batch; bad rows are skipped and listed in `errors`. `warnings` lists rows whose landlord is already known with a different phone or L-number (the known details are kept). |

### Security

- Passwords: PBKDF2-SHA256 through WebCrypto with 100,000 iterations (the Workers maximum) and a 16-byte salt, compared in constant time. Unknown emails still run one PBKDF2 hash, so response times don't reveal which emails exist.
- Session: a random 256-bit token in a `__Host-rra_sid` cookie (HttpOnly, Secure, SameSite=Lax, 14 days). The database keeps only its SHA-256.
- CSRF: each state-changing request must come from the app's own origin, or from `ALLOWED_ORIGINS`. Signed-in requests must also send the session's token in `X-CSRF-Token`. Request bodies must be JSON or CSV, so a plain HTML form on another site can't post.
- Rate limits: 5 failed sign-ins per email and 20 per IP in 15 minutes; 5 sign-ups per IP in 15 minutes. Each attempt takes its slot with one conditional INSERT before the password is checked, so concurrent bursts can't get past the limit; a successful sign-in gives its slots back. The database stores only hashed keys.
- GOV.UK links are refused in notes, addresses, landlord names and the agency name.
- Agency scoping: every query filters on the session's `agency_id`. Another agency's row gets a 404, the same answer as a missing row (covered by tests).
- The app never stores GOV.UK passwords or agent links, and says so in the UI copy (`PRIVACY_NOTE`).

## Rules taken from GOV.UK

Each rule is quoted in the code where it is implemented:

- Fee (`src/rra/fee.ts`): `(fee / year_length) * (remaining_days - free_days)`, with days before 15 Nov 2027 free, rounded down. Tests reproduce GOV.UK's two worked examples: £5.34 for a registration on 15 Dec 2026 and £39.60 on 25 Jun 2027.
- 28-day record, renewal date, windows (`src/rra/board.ts`). Open TODOs: whether the registration day counts as day 1 (the app takes due = registration date + 28 days); the renewal date for a 29 February registration; and the character set inside L-/P-numbers. Councils (`src/rra/regions.ts`): "Bournemouth, Christchurch and Poole Council", "BCP Council", "Isles of Scilly" and "Newcastle City Council" match their GOV.UK entries; "Newcastle" and "Richmond" alone stay unmatched because they could mean councils in other regions.

## Deploy (needs the owner's go; not done)

1. `npx wrangler d1 create rra_app`, then paste the id into `apps/app/wrangler.toml`.
2. `cd apps/app && npx wrangler d1 migrations apply rra_app --remote`
3. Create the Pages project `plainlab-app` and deploy `apps/app/public` with the functions. Add the DNS record for `app.plainlab.dev`.
