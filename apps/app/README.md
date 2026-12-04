# app.plainlab.dev

One Cloudflare Pages project (`plainlab-app`) for PlainLab's signed-in apps. It serves `/rra/` (RRA Register Tracker) now and `/short-lets/` later. Each product has its own D1 database: `RRA_DB` → `rra_app`.

**Nothing is deployed.** There is no Cloudflare project, D1 database or DNS record yet. Only `wrangler pages dev` with a local D1 is used.

## Layout

```
apps/app/
  wrangler.toml              Pages config: build output public/, D1 binding RRA_DB (placeholder id)
  package.json               marks this folder as the Pages project root (scripts live in the repo root)
  public/                    static files (/rra/ placeholder page until the designs land, _headers with CSP)
  functions/rra/api/[[path]].ts   routes /rra/api/* to src/rra/api.ts
  src/rra/                   server code: api, auth, crypto, http, validate, regions, board, fee, csv, importer, dates
  src/data/councils-to-regions.json   GOV.UK council → region list (Vega, from GOV.UK's PDF; source block inside)
  migrations/rra/            0001 schema, 0002 councils seed (generated from the JSON)
  scripts/                   councils-sql.mjs (writes 0002), smoke.mjs (end-to-end under wrangler)
  tests/                     vitest unit + API tests (API tests run on Node's built-in SQLite with the real migrations)
```

Region windows come from the repo's `src/data/rra-regions.json`, the same file the marketing pages use.

## Run, test

From the repo root:

```sh
npm install
npm run app:dev        # applies migrations to a local D1 in apps/app/.wrangler, serves http://localhost:8789
npm test               # all unit tests (site + app)
npm run app:smoke      # starts wrangler pages dev on a free port with a throwaway D1, runs API checks, stops it
npm run check          # everything: build, typecheck, tests, links, site smoke, app smoke
npm run app:councils   # regenerate migrations/rra/0002_councils.sql after the councils JSON changes
```

No secrets or `.dev.vars` are needed.

## API (`/rra/api`)

All bodies are JSON (`application/json`), except CSV import (`text/csv`). Errors are `{ ok: false, error, errors? }`, where `errors` maps a field to a message.

| Method & path | What it does |
| --- | --- |
| `POST /signup` `{agency_name, email, password}` | Creates the agency and its one shared login. Signs in. |
| `POST /signin` `{email, password}` | Signs in. Returns `csrf`. |
| `POST /signout` | Ends the session. |
| `GET /session` | `{signed_in, csrf, user, agency}` |
| `GET /meta` | Regions, councils, source links, the "no GOV.UK passwords" note (public). |
| `GET/POST /landlords`, `GET/PATCH/DELETE /landlords/:id` | Landlords. Delete refuses while the landlord has properties. |
| `GET/POST /properties`, `GET/PATCH/DELETE /properties/:id` | Properties. The region is derived from the council. |
| `POST /properties/:id/status` `{status, registered_on?, property_number?, record_completed_on?, note?}` | Changes the status. Each change is logged. |
| `GET /properties/:id/history` | Status changes. |
| `GET /board?region=&status=&due30=1&overdue28=1&sort=&dir=&as_of=` | The board rows with computed dates, the fee estimate and totals. |
| `GET /chase` | The chase list with ready-to-copy messages. |
| `GET /export.csv` | The board as CSV (same filters as `/board`). |
| `GET /import/template.csv`, `POST /import[?dry_run=1]` | CSV import. Good rows are saved in one batch; bad rows are skipped and listed in `errors`. `warnings` lists rows whose landlord is already known with a different phone or L-number (the known details are kept). |
| `POST /properties/:id/archive`, `/restore` | Archive or restore. An archived property can't be edited or change status (409 `archived`); archiving twice or restoring an active one is a 409. |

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

## Short-lets (`/short-lets/`)

PlainLab Short-lets keeps the licence and certificate dates for holiday lets in England and Scotland. It is the second app in this Pages project, with its own D1 database: `SHORTLETS_DB` → `shortlets_app` (placeholder id in `wrangler.toml`). **Not deployed.** No Cloudflare project or D1 database exists for it.

```
functions/short-lets/api/[[path]].ts   routes /short-lets/api/* to src/short-lets/api.ts
src/short-lets/        api, auth (reuses src/rra crypto, http, rate limits), status, council, guidance, exports, validate
src/data/short-lets/   scot-councils.json (32 councils; Vega, read 4 Dec 2026), register-updates.json (England register log)
migrations/short-lets/ 0001 schema, 0002 seed (generated from the JSON by scripts/short-lets-seed-sql.mjs)
public/short-lets/     index.html, app.css, app.js (plain JS, no build), self-hosted Outfit font
scripts/short-lets-smoke.mjs   end-to-end check under wrangler pages dev
tests/short-lets-*.test.ts     seed, logic and API tests
```

### Run, test

From the repo root:

```sh
npm run app:shortlets:dev      # migrates both local D1s, serves http://localhost:8789/short-lets/
npm test                       # includes the short-lets tests
npm run app:shortlets:smoke    # throwaway D1 + wrangler pages dev on a free port: sign up, Scottish property, licence,
                               # certificate, dashboard, .ics, CSV, scoping, delete, sign out. Then headless Chrome:
                               # skip link is the first Tab stop; a 500 or network failure on the session check shows
                               # "We couldn't reach PlainLab" with Try again. SHORTLETS_SMOKE_BROWSER=0 skips Chrome;
                               # CHROME_PATH picks it. Stops everything it started.
npm run app:shortlets:seed     # regenerate migrations/short-lets/0002_seed.sql after the JSON changes
npm run check                  # runs everything, including the short-lets smoke
```

Safari and other WebKit browsers won't keep a session over `http://localhost`: the session cookie is
`__Host-sl_sid`, which must be `Secure`, so WebKit drops it on plain http (Chromium and Firefox allow it on
localhost). Production is HTTPS, so this only affects local testing. To test in Safari, serve over https after
migrating with `npm run app:shortlets:dev` once:

```sh
cd apps/app && npx wrangler pages dev public --port 8789 --local-protocol https   # https://localhost:8789/short-lets/
```

### What the app does and doesn't do

- The host types every date. The app never works out an expiry or renewal date.
- Status: "Date passed", "Due in 90 days" (90 days or less, passed dates included), "More than 90 days", "No date entered". Each badge has an icon and words.
- Council card (Scotland): councils we have read show only the council's own words, quoted, with source links, the date we checked and the page dates. Lists over 3 quotes fold behind "Show all". "Submit before your expiry date" shows only where a verified quote says so (`SUBMIT_BEFORE_RE` in the seed script). Every other council shows "Check with your council" and the council's licensing link, never rules.
- Certificate guidance links go to official pages only (HSE, GOV.UK, gov.scot). They never say how often a certificate is needed. The URLs are in `src/short-lets/guidance.ts`:

  | Certificate | England | Scotland |
  |---|---|---|
  | Gas safety | [HSE, gas safety for landlords](https://www.hse.gov.uk/gas/landlords/) | same HSE page |
  | Electrical (EICR) | [GOV.UK self-catering rules, `#electrical-safety`](https://www.gov.uk/guidance/letting-out-a-self-catering-holiday-home-in-england-rules-and-regulations#electrical-safety) | [gov.scot host guidance part 2, "Electrical safety" (para 2.40)](https://www.gov.scot/publications/short-term-lets-licensing-scheme-part-1-guidance-hosts-operators/pages/2/#:~:text=If%20you%20have%20electrical%20fittings%20or%20items%20in%20the%20premises) |
  | EPC | [GOV.UK self-catering rules, `#energy-performance-certificate-epc`](https://www.gov.uk/guidance/letting-out-a-self-catering-holiday-home-in-england-rules-and-regulations#energy-performance-certificate-epc) | [gov.scot EPC guide](https://www.gov.scot/publications/energy-performance-certificates-guide/) |
  | Fire risk | [GOV.UK self-catering rules, `#fire-safety`](https://www.gov.uk/guidance/letting-out-a-self-catering-holiday-home-in-england-rules-and-regulations#fire-safety) | [gov.scot host guidance part 2, "Fire safety: general" (para 2.25)](https://www.gov.scot/publications/short-term-lets-licensing-scheme-part-1-guidance-hosts-operators/pages/2/#:~:text=Fire%20safety%3A%20general) |
  | Insurance | [GOV.UK self-catering rules, `#insurance`](https://www.gov.uk/guidance/letting-out-a-self-catering-holiday-home-in-england-rules-and-regulations#insurance) | [gov.scot host guidance part 2, "Insurance for buildings and public liability" (para 2.63)](https://www.gov.scot/publications/short-term-lets-licensing-scheme-part-1-guidance-hosts-operators/pages/2/#:~:text=Insurance%20for%20buildings%20and%20public%20liability) |

  The three gov.scot part 2 links were re-read in a browser on 4 Dec 2026. Each section exists under "(d) Mandatory conditions", and each link scrolled to its heading. The headings have no ids, so the links use text fragments. Browsers without text-fragment support open the top of the page, so the link text names the section. gov.scot answers automated fetches with HTTP 202, so `npm run links` can't check these.
- Exports: `/short-lets/api/export.ics` (all-day events, reminders 90, 30 and 7 days before) and `/short-lets/api/export.csv`.
- "Tell me when it changes" (England register) only stores a flag. No email is sent.
- No password reset: the sign-in page says to contact PlainLab. Sign-up with an existing email gets a generic refusal, so it doesn't say the account exists. Full non-disclosure would need email verification.
- Terms and privacy pages are placeholders marked "Draft, not yet reviewed".

### API (`/short-lets/api`)

| Method & path | What it does |
| --- | --- |
| `POST /signup`, `POST /signin` `{email, password}` | Creates an account or signs in. Returns `csrf`. Password at least 8 characters. |
| `POST /signout`, `GET /session` | Session. |
| `GET /meta` | Councils (with `verified`), let types, licence statuses, certificate kinds (public). |
| `GET /dashboard` | Counts, summary line, properties soonest first with the next date and its status. |
| `POST /properties`, `GET/PUT/DELETE /properties/:id` | Properties. GET includes the licence, council card and certificates. |
| `PUT/DELETE /properties/:id/licence` | Scottish licence (409 for England). |
| `PUT/DELETE /properties/:id/certificates/:kind` | `gas`, `eicr`, `epc`, `fire`, `insurance`. An empty date clears it. |
| `GET /register`, `PUT /register/alerts` `{on}` | England register log and the alert flag. |
| `GET /export.ics`, `GET /export.csv` | Downloads. |

Security matches the RRA app: PBKDF2 passwords, a hashed session token in a `__Host-sl_sid` cookie, origin check and `X-CSRF-Token`, hashed rate-limit keys, and the same atomic attempt reservation (email slot, then IP slot, then the password check; a success gives its slots back), so 30 concurrent wrong passwords for one email get 5 × 401 and 25 × 429 (tested in vitest and the smoke). Every query filters on the signed-in user's id, so another account's row gets a 404 (tested).

### Deploy (needs the owner's go; not done)

1. `npx wrangler d1 create shortlets_app`, then paste the id into the `SHORTLETS_DB` block of `apps/app/wrangler.toml`.
2. `cd apps/app && npx wrangler d1 migrations apply shortlets_app --remote`
3. Deploy the `plainlab-app` Pages project as for RRA.
