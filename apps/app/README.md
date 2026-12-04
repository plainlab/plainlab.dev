# app.plainlab.dev

One Cloudflare Pages project (`plainlab-app`) for PlainLab's signed-in apps. It serves the PlainLab launcher at `/`, `/rra/` (RRA Register Tracker), `/short-lets/` (PlainLab Short-lets) and `/cbam/` (CBAM Records). One PlainLab account signs in to all of them: `ACCOUNTS_DB` → `plainlab_accounts`. Each product keeps its own data in its own D1 database: `RRA_DB` → `rra_app`, `SHORTLETS_DB` → `shortlets_app`, `CBAM_DB` → `cbam_app`.

## PlainLab account and sign-in (`/`)

One PlainLab account signs in to every app on app.plainlab.dev. `app.plainlab.dev/` is the launcher, headed "Sign in to PlainLab": **Continue with Google**, or **email me a code** (six digits). There are no passwords. Once signed in, the same page lists the apps, built at `npm run app:build` from the `app` entry of each product in the repo's `src/data/products.json` (`{ "name", "path", "oneLine" }`; `scripts/launcher.mjs` fills `<!--@apps-->` in `public/index.html`). Each card shows **Open** once the app is started, or **Start <app>** (which agrees to the terms and starts that app's trial), plus the plan ("Free trial: day 3 of 14.", "Free plan.", "Paid plan: RRA 150."). The page also has **Sign out** and **Sign out everywhere**. To add an app, add an `app` entry to its product; the build fails if its page is missing. The PlainLab favicon and Outfit font are copied from the site's `src/static/` at build time. The styles are `public/assets/launcher.css` and the script is `public/assets/launcher.js` (the CSP allows no inline script).

The apps link to `/?next=/rra/` (or `/short-lets/`, `/cbam/`, or a deeper page). After signing in, the launcher returns there. `next` must be a same-site path; anything else becomes `/`.

### How it fits together

```
plainlab_accounts (ACCOUNTS_DB)          one row per person: users, identities (google / email), sessions,
                                          oidc_flows, email_codes, auth_attempts, mail_daily
rra_app / shortlets_app / cbam_app        each app's own data. users.id = the PlainLab user id, written
                                          when the person presses Start. Trial, plan and Polar subscription
                                          stay per app.
```

- **One session cookie for everything:** `__Host-plainlab_sid` (HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, 14 days). It holds a random 256-bit token; the accounts DB keeps only its SHA-256. Every app reads this one session (`src/accounts/session.ts`), so signing out anywhere signs the browser out of every app. **Sign out everywhere** deletes every session of the account.
- **CSRF:** each session has its own CSRF token. Every state-changing request, to the launcher or to any app, needs the page's own origin (or `ALLOWED_ORIGINS`) and the token in `X-CSRF-Token`. Bodies must be JSON or CSV.
- **Linking:** an account is found by `(provider, subject)`: Google's `sub`, or the email address for codes. On first sign-in, a *verified* email that already has an account joins that account. So "Continue with Google" and an email code to the same address open the same account. If the email changes later at Google, the account is kept (it is matched on `sub`). Google sign-ins whose email Google hasn't verified are refused (`email_unverified`).
- **Providers:** `src/accounts/oidc.ts` is a small OpenID Connect client with a provider interface (`OidcProvider`). Google is the only one turned on. Microsoft would need a per-tenant issuer check and its own claims mapping (noted in the file); nothing else changes.

### Continue with Google (OpenID Connect, authorization code flow)

`GET /auth/google/start?next=` → Google → `GET /auth/google/callback`.

- **state** (CSRF on the redirect), **PKCE** (S256 `code_challenge`; the verifier never leaves the server) and **nonce**. They are stored hashed in `oidc_flows` for 10 minutes, together with a random per-browser value in the short-lived `__Host-plainlab_oidc` cookie. The callback refuses a state that is unknown, expired, already used, or from another browser.
- The code is exchanged at `https://oauth2.googleapis.com/token` with the client secret. The **ID token** is checked as Google's guide says ([Validating an ID token](https://developers.google.com/identity/openid-connect/openid-connect#validatinganidtoken)):
  - RS256 signature against Google's JWKS (`https://www.googleapis.com/oauth2/v3/certs`, cached for an hour, refetched once for an unknown `kid`); `alg: none`, HS256 and a missing `kid` are refused;
  - `iss` is `https://accounts.google.com` or `accounts.google.com`;
  - `aud` (and `azp`, if present) is our client ID;
  - `exp` is in the future, and `iat` is neither in the future nor more than 10 minutes old, with 60 seconds of clock leeway;
  - `nonce` matches the flow;
  - `email_verified` is true.
- **Scopes:** `openid email profile` (all non-sensitive). We keep the name, email, `email_verified` and `sub`. We don't store the picture, and we never see the Google password.
- If Google isn't configured (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` unset), the button is hidden and `/auth/google/start` returns to `/?error=google_off`. Every failure returns to the launcher with a plain-words `?error=` and keeps `next`.

### Email code

`POST /api/auth/email/start {email}` sends "123456 is your PlainLab sign-in code". `POST /api/auth/email/verify {email, code, next}` signs in.

- Six digits with no modulo bias. Only a hash of the code (bound to the email) is stored. A code is valid for 10 minutes and works once. A new request from the same network replaces that network's code.
- Codes are kept per (email + network address): each network that asks for a code gets its own, so a stranger asking for codes for your address can't replace yours, and any unexpired code for the address signs in from any network. Signing in uses up every code for that address. Migration `accounts/0002` makes the table.
- Code requests (`src/shared/lockout.ts`): 3 per email + network per hour; 5 per network per 15 minutes and 10 per network per day; and a safety cap of 10 per email address per hour and 20 per day across all networks (`email_limit`, 429 with `Retry-After: 3600`), well above what one person needs. A stranger's requests use up their own (email + network) allowance, not yours.
- Wrong codes: 5 per email + network in 15 minutes (then that pair only gets 429 with `Retry-After: 900`; other networks, including the owner's, keep working), 20 per network, and a safety cap of 20 per address across all networks in 15 minutes. Wrong guesses never burn the code itself, and attempts are reserved before checking, so parallel guesses can't get past the limit. A code works once, even if two right answers arrive at once.
- If the day's sign-in email budget is used up (`SIGNIN_MAIL_DAILY_LIMIT`, or Resend answers with a quota error), the request gets 503 `mail_capped` and the launcher says so: "We've sent as many sign-in emails as we can today, so we can't send a code now. Use “Continue with Google” instead, or try again tomorrow." (without the Google line when Google isn't set up).
- **Why a code and not a magic link:**
  - Work email often passes through link scanners (Microsoft 365 Safe Links and similar) that open every link in a message, which would use up a one-time link before the person clicks it.
  - Codes work across devices: you can read the email on your phone and sign in on your computer.
  - The session lands in the browser that asked for it.
- If the email can't be sent, the user gets a 503 "We couldn't send the email just now…" and is pointed to Google.

### Launcher API

| Method & path | What it does |
| --- | --- |
| `GET /auth/google/start?next=`, `GET /auth/google/callback` | Google sign-in (above). |
| `POST /api/auth/email/start` `{email}` | Sends a code. 400 `invalid`, 429 `rate_limited`, 503 `mail_failed`. |
| `POST /api/auth/email/verify` `{email, code, next}` | Signs in. Returns `csrf` and the checked `next`. 400 `code_invalid`, 429 `rate_limited`. |
| `GET /api/me` | `{signed_in, google}` signed out; `{signed_in, csrf, user, methods}` signed in. |
| `GET /api/apps` | Each app: `started`, `path`, `phase`, `trial_day`/`trial_days`/`trial_ends_on`, `plan`. 401 signed out. |
| `POST /api/auth/signout` `{everywhere?}` | Ends this session, or every session of the account. |

Each app's API keeps `GET /session` (`signed_in`, `started`, and the app's own data), `POST /signout`, and `POST /start {terms: true, …}`, which creates the app's row for this account and starts its trial. Every other route answers 401 `signed_out` without a session and 409 `not_started` before Start.

### Run it locally (fake Google)

`npm run app:dev` migrates all four local D1s (`plainlab_accounts` included) and serves http://localhost:8789 with `--binding FAKE_GOOGLE=1`. "Continue with Google" then goes to a **fake Google** page (`src/accounts/fake-google.ts`) with a test person (Sam Taylor, sam@example.co.uk), a form for any name and email, and Cancel. It speaks the same protocol: it issues an RS256 ID token from a key made at startup, and the callback checks it like a real one, with the fake's issuer and JWKS. The fake works only when `FAKE_GOOGLE=1` **and** the request host is `localhost`, `127.0.0.1` or `[::1]`; otherwise its routes are 404 and the real Google is used. Never set `FAKE_GOOGLE` in Cloudflare. Email codes are printed to the `wrangler pages dev` console as `[mail:signin_code]` when `RESEND_API_KEY` is unset (localhost only).

Use Chrome or Firefox locally: Safari drops `__Host-` cookies on plain `http://localhost`. To test in Safari, add `--local-protocol https` (see the Short-lets note).

### Google Cloud setup (owner's step; nothing has been created)

Google's current console calls this the "Google Auth Platform". Steps ([get started](https://support.google.com/cloud/answer/15544987)):

1. **Project.** In https://console.cloud.google.com/ create a project (e.g. "PlainLab"), or pick an existing one, then open **Google Auth Platform**.
2. **Branding** ([help](https://support.google.com/cloud/answer/15549049)): app name "PlainLab", support email, a 120×120 px logo (optional), home page `https://plainlab.dev/`, privacy policy `https://plainlab.dev/privacy/`, terms `https://plainlab.dev/terms/`, and authorised domain `plainlab.dev` (this covers `app.plainlab.dev`).
3. **Audience:** **External**. While the app is in **Testing**, only up to 100 listed test users can sign in ([help](https://support.google.com/cloud/answer/15549945)). Press **Publish app** to go to **In production** for everyone.
4. **Data access (scopes):** add `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`. These are non-sensitive, so **app verification isn't needed** for them ([which apps need verification](https://support.google.com/cloud/answer/13463073)).
5. **Clients → Create client → Web application** ([help](https://support.google.com/cloud/answer/15549257)):
   - **Authorised redirect URIs** (exact match, HTTPS except localhost, no wildcards; [details](https://developers.google.com/identity/protocols/oauth2/web-server)):
     - `https://app.plainlab.dev/auth/google/callback`
     - `http://localhost:8789/auth/google/callback` (only to try the real Google locally; the fake needs nothing)
   - **Authorised JavaScript origins:** none needed (the flow is server-side only).
   - Copy the **client secret** when it is shown: Google shows it only at creation. A client can have two secrets at once, which allows rotation. Google deletes clients unused for 6 months. Redirect URI changes can take from 5 minutes to a few hours to apply.
6. **Brand verification** ([help](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)): without it, the consent screen shows the domain instead of "PlainLab" and the logo. Submitting it needs the home page on a verified domain (Search Console), a privacy policy link, and a home page that is more than a login page (plainlab.dev qualifies). Google says it takes about a week. Sign-in works while it's pending.

Then on Cloudflare (owner's step), as encrypted secrets on the Pages project:

```sh
cd apps/app
npx wrangler pages secret put GOOGLE_CLIENT_ID --project-name plainlab-app
npx wrangler pages secret put GOOGLE_CLIENT_SECRET --project-name plainlab-app
```

### Accounts database on Cloudflare (owner's step; not done)

```sh
cd apps/app
npx wrangler d1 create plainlab_accounts            # paste the database_id into the ACCOUNTS_DB block of wrangler.toml
npx wrangler d1 migrations apply plainlab_accounts --remote
npx wrangler d1 migrations apply rra_app --remote        # 0005_accounts: drops passwords, app sessions and reset links
npx wrangler d1 migrations apply shortlets_app --remote  # 0004_accounts
npx wrangler d1 migrations apply cbam_app --remote       # 0002_accounts
```

Nothing is live yet, so there are no existing app users to move. If any exist when this ships, they sign in once with Google or a code to the same email; that creates their PlainLab account, but their old app row (with a different id) **won't** be joined automatically. Ask before running the app migrations on a database with real users.

### Billing with one account

Billing stays per app: each app keeps its own trial, plan, Polar subscriptions and webhook secret. Checkout metadata is `{ app, account_id, plainlab_user_id }`. `account_id` is the app's billing account (the agency for RRA, the PlainLab user for Short-lets and CBAM Records). `plainlab_user_id` is the shared account. Webhooks match on `{ app, account_id }`. We don't use Polar's `external_customer_id`, for three reasons:

- The Polar organisation is shared by several PlainLab products.
- Polar's external ID is unique per organisation and can't be changed once set ([customers](https://polar.sh/docs/features/customer-management), [create customer](https://polar.sh/docs/api-reference/customers/create), [checkout `external_customer_id`](https://polar.sh/docs/api-reference/checkouts/create-session)).
- What Polar does when a checkout's email matches an existing customer under a different external ID isn't documented ([customers concept](https://polar.sh/docs/concepts/customers), [customer state](https://polar.sh/docs/integrate/customer-state)).

The portal still opens by the stored customer ID ([customer sessions](https://polar.sh/docs/api-reference/customer-portal/sessions/create)).

### Owner go-ahead list (none of this is done)

1. Create the Google Auth Platform project, branding, audience, scopes and Web client as above; publish the app; optionally submit brand verification.
2. `wrangler d1 create plainlab_accounts`, put the id in `wrangler.toml`, and apply the four migrations.
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as Pages secrets.
4. Check `SIGNIN_MAIL_DAILY_LIMIT` and `REMINDER_MAIL_DAILY_LIMIT` against the Resend plan (see [Email](#email-resend)).
5. Deploy the Pages project (see [Deploy](#deploy-needs-the-owners-go-not-done)).
6. Sign in once with a real Google account and once with an email code on `https://app.plainlab.dev/`. Neither has been tried against the real services.

### Noindex

No page on app.plainlab.dev should be in search results. Every HTML page has `<meta name="robots" content="noindex">`; static files get `X-Robots-Tag: noindex` from `public/_headers`; and, because Pages doesn't apply `_headers` to Functions' responses, every API response gets the header in code (`API_HEADERS` and `noindex()` in `src/shared/http.ts`, applied in each `functions/*/api/[[path]].ts`). `tests/noindex.test.ts` and the app smoke test check both on the launcher, one page of each app, the assets and each app's API.

**Nothing is deployed.** There is no Cloudflare project, D1 database, Worker, DNS record, Resend domain, Polar product or Google OAuth client yet. Only `wrangler pages dev` with a local D1 is used, and tests make no network calls.

## Layout

```
apps/app/
  wrangler.toml              Pages config: build output dist/, D1 bindings ACCOUNTS_DB, RRA_DB, SHORTLETS_DB, CBAM_DB (placeholder ids)
  package.json               marks this folder as the Pages project root (scripts live in the repo root)
  public/                    static files: index.html (launcher) and assets/launcher.css + launcher.js, _headers (CSP, noindex), rra/*.html (one page per screen), rra/assets/ (app.css, core.js, pages.js, Outfit fonts)
  dist/                      build output (git-ignored): public/ with the terms publish date stamped in
  functions/auth/[[path]].ts, functions/api/[[path]].ts   route /auth/* and /api/* to src/accounts/api.ts
  functions/rra/api/[[path]].ts   routes /rra/api/* to src/rra/api.ts
  src/accounts/              the PlainLab account: api, session, oidc (Google), fake-google (local only), email-code, link, apps
  src/rra/                   server code: api, auth (reads the account session, then the agency), validate, regions, board, fee, csv, importer, reminders
  src/shared/                code both apps use: crypto, http, dates, lockout, mail (Resend), polar, billing (plans, paywall, webhooks), reminders, local
  workers/reminders/         the scheduled Worker that sends reminder emails (wrangler.toml + index.ts)
  src/data/councils-to-regions.json   GOV.UK council → region list (Vega, from GOV.UK's PDF; source block inside)
  migrations/rra/            0001 schema, 0002 councils seed (generated from the JSON), 0003, 0004 launch (trial, reminders, resets, mail budget, subscriptions), 0005 accounts (drops passwords, sessions, resets)
  migrations/accounts/       0001 schema of plainlab_accounts
  scripts/                   build.mjs (public → dist), launcher.mjs (launcher app cards from products.json), councils-sql.mjs (writes 0002), smoke.mjs (API + headless-Chrome checks under wrangler)
  tests/                     vitest unit + API tests (API tests run on Node's built-in SQLite with the real migrations)
```

Region windows come from the repo's `src/data/rra-regions.json`, the same file the marketing pages use.

## UI (`/rra/`)

Plain HTML, CSS and JavaScript with no framework and no bundler (the only build step copies `public/` to `dist/` and stamps the publish date), so the strict CSP (`default-src 'self'`, no inline script or style, no CDN, self-hosted Outfit font) holds. Each page is a small HTML shell; `assets/core.js` has the shared helpers (API calls with the CSRF header, date and fee display, the page shell, form errors, CSV) and `assets/pages.js` has one controller per page, picked by `<body data-page>`.

| URL | Screen |
| --- | --- |
| `/rra/` | Signed out: goes to the launcher (`/?next=/rra/`). Signed in but not started: the Start page (agency name, terms). Started: the board |
| `/rra/unsubscribe?t=` | Turn reminder emails off (linked from every reminder) |
| `/rra/signup`, `/rra/forgot`, `/rra/reset` | Old links: `public/_redirects` sends them to `/?next=/rra/` |
| `/rra/board` | All properties: filters (region, status, due in 30 days, 28-day clock overdue, archived), sort, export CSV, Undo after archive |
| `/rra/property-new`, `/rra/property?id=` | Add a property (with an existing or new landlord); status stepper, details, key dates with GOV.UK Source links, fee estimate, history, archive/restore |
| `/rra/landlords`, `/rra/landlord?id=` | Landlords, their properties, add/edit/delete |
| `/rra/chase` | Chase list with copyable messages (closed windows are flagged urgent) |
| `/rra/fees` | Fee estimates per property, total and a calculator |
| `/rra/import` | CSV import: template, check, review problems (download as CSV), import the ready rows |
| `/rra/account` | Agency name and chaser email; plan (trial, free or paid, checkout, billing portal); reminder emails on/off; the PlainLab account email, Sign out and Sign out everywhere |
| `/rra/terms` | Terms and privacy: PlainLab only, publish date set at build time, "not legal or tax advice" |

Every screen has loading, empty, error and not-found states, works at 360px wide without sideways scrolling, never relies on colour alone, and shows the note that PlainLab never stores GOV.UK passwords or agent links. The app never says "compliant" or "non-compliant".

## Run, test

From the repo root:

```sh
npm install
npm run app:build      # public/ → dist/ with the terms publish date (PUBLISHED_ON=YYYY-MM-DD pins it)
npm run app:dev        # builds, applies all four migrations to local D1s in apps/app/.wrangler, serves http://localhost:8789 with the fake Google
npm test               # all unit tests (site + app)
npm run app:smoke      # starts wrangler pages dev on a free port with a throwaway D1, runs API + browser checks, stops it
npm run check          # everything: build, typecheck, tests, links, site smoke, app, short-lets and CBAM smokes
npm run app:councils   # regenerate migrations/rra/0002_councils.sql after the councils JSON changes
```

No secrets or `.dev.vars` are needed. Open http://localhost:8789/ after `npm run app:dev` and sign in with the fake Google or an email code. Without `RESEND_API_KEY`, emails (sign-in codes) are printed to the `wrangler pages dev` console on localhost (`[mail:signin_code]`); without Polar settings, plans show as "not available to buy yet".

### App smoke test

`apps/app/scripts/smoke.mjs` applies the migrations (accounts included) to throwaway local D1s, starts `wrangler pages dev --binding FAKE_GOOGLE=1`, checks the launcher at `/` and noindex (meta tag and `X-Robots-Tag`) on it, one page of each app, the assets and each app's API, runs the API checks, then drives headless Chrome (DevTools protocol, 360px wide) through the main flow: sign in on the launcher (email code from the local console mailer, a wrong code first; then the fake Google), Start, add a landlord, add a property, set it to "Property registered", check the chase list and the fee, import a CSV (with problem rows and the problems CSV), export a CSV, archive then Undo, archive again and restore from the Archived filter, sign out and back in to the same agency, the signed-out redirect to the launcher with `next` kept, and the unsubscribe page. Then it restarts the server on the same local D1 with "today" 14 days later (day 15) and checks the free-plan note, a 5th property, the paywall on the 6th, and that existing properties stay editable and exportable. It also opens every other page, and checks the import table is reachable with Tab and shows a focus outline (QA N1). Each page is checked for CSP violations, console errors, sideways scroll (content measured against 360px, so a mobile viewport stretching to fit can't hide it), exactly one `h1`, the logo inside a landmark, and footer, Source and chase-list links at least 24px tall. It also checks that the board's "Window closing or closed" chip shows the same properties as chase group 1. Everything it started is stopped on exit.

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
| `POST /start` `{agency_name?, terms: true}` | Needs a signed-in PlainLab account. Creates the agency for it (name defaults to the account name or email) and starts the trial. Repeating it is harmless. |
| `POST /signout` | Ends the PlainLab session (every app). |
| `GET /session` | `{signed_in}`; `{signed_in, started: false, csrf, user}` before Start; `{signed_in, started: true, csrf, user, agency, chase_count, billing}` after. |
| `GET/PATCH /account` | Agency name and chaser email; `reminders` (true/false). |
| `GET /billing` | Plan, trial and free-plan state, active properties used, plans, `portal` (true once Polar knows the customer). |
| `POST /billing/checkout` `{plan}` | A Polar checkout URL. 503 `billing_not_configured`, 409 `already_subscribed`, 502 if Polar fails. |
| `POST /billing/portal` | A Polar customer-portal URL. 404 `no_subscription`. |
| `POST /billing/webhook` | Polar webhooks (signature checked; not same-origin). |
| `POST /unsubscribe?t=` | Turns reminder emails off for the account with that token. Same answer for any token (RFC 8058 one-click). |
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

- Sign-in, the session cookie, CSRF tokens and sign-in rate limits belong to the PlainLab account (see [PlainLab account and sign-in](#plainlab-account-and-sign-in-)). There are no passwords.
- CSRF: each state-changing request must come from the app's own origin, or from `ALLOWED_ORIGINS`, and send the session's token in `X-CSRF-Token`. Request bodies must be JSON or CSV, so a plain HTML form on another site can't post.
- GOV.UK links are refused in notes, addresses, landlord names and the agency name.
- Agency scoping: every query filters on the session's `agency_id`. Another agency's row gets a 404, the same answer as a missing row (covered by tests).
- The app never stores GOV.UK passwords or agent links, and says so in the UI copy (`PRIVACY_NOTE`).

## Plans and the paywall

Enforced on the server (`src/shared/billing.ts`, used by `src/rra/api.ts`); the UI only shows what the API says.

- **Days 1–14 from sign-up:** every feature, no limit. A note on the board, Add property and Import says "Every feature is unlocked, with no limit, until the end of <date> (N days left). After that the free plan keeps 5 active properties…".
- **From day 15, free plan:** up to **5 active properties** (archived ones don't count). Before the line the note reads "You're on the free plan: 3 of 5 active properties used. To go past 5, choose a plan."
- **At or over the line:** every property stays readable, editable and exportable (board, property pages, status changes, chase list, fees, CSV export). Only **adding a property, importing, or restoring an archived property** beyond the limit gets **402 `plan_required`** with the plans, and the UI shows a "Choose a plan to add more" panel with checkout buttons. An import that would go over is refused whole ("Nothing was imported"); the check step says how many fit.
- **Paid:** RRA 150 (£29/month, 150 active properties) or RRA 600 (£49/month, 600). Statuses `active`, `trialing` and `past_due` keep the plan's limit.
- Limits are re-checked inside the INSERT/UPDATE, so 10 parallel adds at 0 of 5 give exactly 5 successes (tested).

**See it locally.** `npm run app:smoke` shows both days. By hand: run `npm run app:build`, then `cd apps/app && npx wrangler pages dev dist --port 8789 --binding FAKE_GOOGLE=1 --binding RRA_TEST_TODAY=2027-03-18` (after `npm run app:dev` has migrated the local D1s once), sign in at http://localhost:8789/?next=/rra/, press Start and add a few properties (day 1, trial note). Stop it, start it again with `RRA_TEST_TODAY=2027-04-01` (day 15): the note changes to the free plan, and adding a 6th active property shows the paywall. `RRA_TEST_TODAY` only works on localhost.

## Billing (Polar, sandbox by default)

`src/shared/polar.ts` and `src/shared/billing.ts`, modelled on `~/Projects/glowingfables` and `~/Projects/mergram`. Nothing about the Polar account is in the repo: the token, webhook secret and product IDs are env vars, and **no Polar account or product has been created**.

- **Server:** the sandbox API (`https://sandbox-api.polar.sh`) unless `POLAR_SERVER=production`.
- **Checkout:** `POST /v1/checkouts/` with the plan's product, the sign-in email, a success URL (`/rra/account?checkout=done`) and metadata `{ app: "rra", account_id, plainlab_user_id }` (`account_id` is the agency). The account goes in metadata, not Polar's external customer ID, because one Polar organisation serves several PlainLab apps (see [Billing with one account](#billing-with-one-account)).
- **Portal:** `POST /v1/customer-sessions/` with the stored customer ID gives `customer_portal_url` (change or cancel the plan, card, invoices).
- **Webhook:** `POST /rra/api/billing/webhook`. It checks the Standard Webhooks signature (HMAC-SHA256 of `id.timestamp.body`, 5-minute tolerance) against `POLAR_WEBHOOK_SECRET_RRA` before reading anything, then handles `subscription.*` events. Duplicate deliveries are acknowledged and skipped; older events never overwrite newer ones (`modified_at`); events for another app or an unknown account are acknowledged and ignored.
- **Access check:** `entitlement()` gives `{phase: trial | free | paid, limit, plan}` from the trial start date and stored subscriptions.

Products to create in Polar (sandbox first), all recurring, in GBP:

| Plan id | Name | Price | Limit | Env var for its product ID |
| --- | --- | --- | --- | --- |
| `rra_150` | RRA 150 | £29/month | 150 active properties | `POLAR_PRODUCT_RRA_150` |
| `rra_600` | RRA 600 | £49/month | 600 active properties | `POLAR_PRODUCT_RRA_600` |

In Polar, add a webhook endpoint at `https://app.plainlab.dev/rra/api/billing/webhook` for the `subscription.*` events and put its secret in `POLAR_WEBHOOK_SECRET_RRA`.

## Email (Resend)

`src/shared/mail.ts`. Sent through Resend's HTTP API with `fetch` (no SDK), from `PlainLab <no-reply@mail.plainlab.dev>`. Tests use `FakeMailer`; local dev without a key prints emails to the console on localhost only.

- **The key** is the `RESEND_API_KEY` secret (`wrangler pages secret put` / `wrangler secret put`). It is never in the repo or logs.
- **Fail-safe:** sending never throws and never blocks or changes the response. Failures are logged without the recipient or link.
- **Cap handling:** Resend's free plan allows 100 emails a day and 3,000 a month ([pricing](https://resend.com/pricing)). Sign-in codes and reminders have separate budgets, each counted per UTC day in its own database (`mail_daily`): sign-in codes in the accounts DB, capped at `SIGNIN_MAIL_DAILY_LIMIT` (default 40, set on the Pages project), and each app's reminders in that app's DB, capped at `REMINDER_MAIL_DAILY_LIMIT` (default 20 each, set on the reminder Worker). 40 + 3 × 20 = 100 a day across all four databases, the free plan's limit, so reminders can never use up the room for sign-in codes. When the sign-in budget is used up, people are pointed to “Continue with Google” (see [Email code](#email-code)); on Pro, raise both. A Resend 429 `daily_quota_exceeded` or `monthly_quota_exceeded` marks the day as capped, so no more calls are made that UTC day; `rate_limit_exceeded` is retried by the next run. Each send has an `Idempotency-Key`.
- **Sign-in codes:** sent by the launcher (see [Email code](#email-code)), counted in the accounts DB. A failed send is a 503 with a pointer to Google, and the code is never logged in production.

### DNS for `mail.plainlab.dev` (owner's step; nothing has been changed)

Resend shows the exact values when the domain is added; these are the record shapes from its docs ([Cloudflare guide](https://resend.com/docs/knowledge-base/cloudflare), [domains](https://resend.com/docs/dashboard/domains/introduction), [DMARC](https://resend.com/docs/dashboard/domains/dmarc)). On Cloudflare, names are relative to `plainlab.dev`:

| Type | Name | Value | Notes |
| --- | --- | --- | --- |
| MX | `send.mail` | `feedback-smtp.<region>.amazonses.com`, priority 10 | Bounce handling (SPF return path). `<region>` is the one chosen in Resend. |
| TXT | `send.mail` | `v=spf1 include:amazonses.com ~all` | SPF |
| TXT | `resend._domainkey.mail` | the DKIM public key Resend shows | DKIM. DNS only (not proxied). |
| TXT | `_dmarc.mail` | `v=DMARC1; p=none;` | DMARC, recommended by Resend's DMARC guide; start with `p=none`. |

Owner's steps:
1. In Resend, add the domain `mail.plainlab.dev` (pick the region), and copy its records into Cloudflare DNS as above.
2. Press Verify in Resend once the records are live.
3. Create an API key with "Sending access" for that domain only, and save it as `RESEND_API_KEY` on the Pages project and on the reminder Worker.

**When to upgrade:** when the log shows "mail skipped: daily budget used" or Resend answers `daily_quota_exceeded`, or the month nears 3,000. Resend Pro is $20/month for 50,000 emails a month ([pricing](https://resend.com/pricing)); then raise `SIGNIN_MAIL_DAILY_LIMIT` and `REMINDER_MAIL_DAILY_LIMIT`.

## Reminder emails (scheduled Worker)

Pages Functions can't run on a schedule, so `workers/reminders/` is a small Worker with a Cron Trigger (`0 7 * * *`, 07:00 UTC) bound to the same D1 database. Its logic is in `src/rra/reminders.ts` and `src/shared/reminders.ts` and is unit-tested. The Worker never prints emails: without `RESEND_API_KEY` it logs "mail not configured" and counts each digest as failed, so check reminders with the unit tests rather than a local Worker run.

- **RRA:** for each agency with reminders on, one digest email listing its active, let, unregistered properties whose region window closes in 30, 7 or 1 day(s).
- **Short-lets:** for each host with reminders on, one digest listing licence expiry dates and certificate dates 90, 30 or 7 days away (see [Short-lets plans and reminders](#plans-paywall-and-reminder-emails)).
- **CBAM Records:** on the 1st of each month only (UK date), one email per account with reminders on, during the 45 free days or with a live plan: that month's check from the log (see [CBAM Records](#cbam-records-cbam)).
- **Idempotent:** each (property, window, stage) is claimed in `reminder_log` before sending and marked sent after; a failed send frees its claims, and stale claims are freed after an hour. Running twice in a day sends nothing new.
- **Off switch:** every reminder has an unsubscribe link and the `List-Unsubscribe` / `List-Unsubscribe-Post` one-click headers (`/rra/unsubscribe?t=`), and Account has an on/off box.
- **Cap:** a capped answer stops the run for the day.

Each app runs on its own, so a failure in one doesn't stop the other. Owner's steps (not done): put the real `database_id`s (`RRA_DB`, `SHORTLETS_DB` and `CBAM_DB`) in `workers/reminders/wrangler.toml`, then `cd apps/app/workers/reminders && npx wrangler deploy` and `npx wrangler secret put RESEND_API_KEY`.

## Environment variables

Set on the Pages project (and the Worker where marked). Secrets via `wrangler … secret put`; never in `wrangler.toml` or git.

| Name | Secret | Where | What |
| --- | --- | --- | --- |
| `GOOGLE_CLIENT_ID` | yes | Pages | Google OAuth Web client ID. Unset: the Google button is hidden. |
| `GOOGLE_CLIENT_SECRET` | yes | Pages | Its client secret. |
| `FAKE_GOOGLE` | no | local only | `1` turns on the fake Google on localhost (dev and smoke scripts). Never set in Cloudflare. |
| `APP_URL` | no | Pages, Worker | `https://app.plainlab.dev`, used in emailed links and Polar return URLs. |
| `ALLOWED_ORIGINS` | no | Pages | Extra origins allowed to make state-changing calls. |
| `RESEND_API_KEY` | yes | Pages, Worker | Resend sending key. Unset: no email is sent (logged). |
| `MAIL_FROM` | no | Pages, Worker | Default `PlainLab <no-reply@mail.plainlab.dev>`. |
| `SIGNIN_MAIL_DAILY_LIMIT` | no | Pages | Sign-in code emails per UTC day (default 40). |
| `REMINDER_MAIL_DAILY_LIMIT` | no | Worker | Reminder emails per UTC day for each app's database (default 20). 40 + 3 × 20 keeps all four within Resend's free 100 a day; raise both on Pro. |
| `POLAR_ACCESS_TOKEN` | yes | Pages | Polar organisation access token. Unset: plans show as unavailable. |
| `POLAR_SERVER` | no | Pages | `production` for live; anything else is the sandbox. |
| `POLAR_WEBHOOK_SECRET_RRA` | yes | Pages | Secret of the RRA webhook endpoint. |
| `POLAR_PRODUCT_RRA_150`, `POLAR_PRODUCT_RRA_600` | no | Pages | Polar product IDs for the plans. |
| `POLAR_WEBHOOK_SECRET_SHORTLETS` | yes | Pages | Secret of the Short-lets webhook endpoint. |
| `POLAR_PRODUCT_SL_5_MONTHLY`, `POLAR_PRODUCT_SL_5_YEARLY`, `POLAR_PRODUCT_SL_20_MONTHLY` | no | Pages, Worker | Polar product IDs for the Short-lets plans (the Worker uses them to size reminder coverage). |
| `POLAR_WEBHOOK_SECRET_CBAM` | yes | Pages | Secret of the CBAM Records webhook endpoint. |
| `POLAR_PRODUCT_CBAM_MONTHLY` | no | Pages, Worker | Polar product ID for the CBAM Records £19/month plan. |
| `RRA_TEST_TODAY`, `SHORTLETS_TEST_TODAY`, `CBAM_TEST_TODAY` | no | local only | Pin "today" for smoke runs; ignored unless the host is localhost. Never set in Cloudflare. |

## Rules taken from GOV.UK

Each rule is quoted in the code where it is implemented:

- Fee (`src/rra/fee.ts`): `(fee / year_length) * (remaining_days - free_days)`, with days before 15 Nov 2027 free, rounded down. Tests reproduce GOV.UK's two worked examples: £5.34 for a registration on 15 Dec 2026 and £39.60 on 25 Jun 2027.
- 28-day record, renewal date, windows (`src/rra/board.ts`). Open TODOs: whether the registration day counts as day 1 (the app takes due = registration date + 28 days); the renewal date for a 29 February registration; and the character set inside L-/P-numbers. Councils (`src/rra/regions.ts`): "Bournemouth, Christchurch and Poole Council", "BCP Council", "Isles of Scilly" and "Newcastle City Council" match their GOV.UK entries; "Newcastle" and "Richmond" alone stay unmatched because they could mean councils in other regions.

## Deploy (needs the owner's go; not done)

1. `npx wrangler d1 create plainlab_accounts` and `npx wrangler d1 create rra_app`, then paste the ids into `apps/app/wrangler.toml`.
2. `cd apps/app && npx wrangler d1 migrations apply plainlab_accounts --remote && npx wrangler d1 migrations apply rra_app --remote`
3. `npm run app:build`, then create the Pages project `plainlab-app` and deploy `apps/app/dist` with the functions. Add the DNS record for `app.plainlab.dev`.
4. Set the environment variables above (including the Google secrets; see [Google Cloud setup](#google-cloud-setup-owners-step-nothing-has-been-created)), the Resend DNS records, the Polar products and webhook, and deploy the reminder Worker.

## Short-lets (`/short-lets/`)

PlainLab Short-lets keeps the licence and certificate dates for holiday lets in England and Scotland. It is the second app in this Pages project, with its own D1 database: `SHORTLETS_DB` → `shortlets_app` (placeholder id in `wrangler.toml`). **Not deployed.** No Cloudflare project or D1 database exists for it.

```
functions/short-lets/api/[[path]].ts   routes /short-lets/api/* to src/short-lets/api.ts
src/short-lets/        api, auth (reads the account session, then the host's row), status, council, guidance, exports, validate
src/data/short-lets/   scot-councils.json (32 councils; Vega, read 4 Dec 2026), register-updates.json (England register log)
migrations/short-lets/ 0001 schema, 0002 seed (generated from the JSON by scripts/short-lets-seed-sql.mjs), 0003 launch (trial, plans, resets, reminders), 0004 accounts (drops passwords, sessions, resets)
src/short-lets/reminders.ts   licence and certificate reminder digests, run by workers/reminders
public/short-lets/     index.html, app.css, app.js (plain JS, no build), self-hosted Outfit font
scripts/short-lets-smoke.mjs   end-to-end check under wrangler pages dev
tests/short-lets-*.test.ts     seed, logic and API tests
```

### Run, test

From the repo root:

```sh
npm run app:shortlets:dev      # migrates both local D1s, serves http://localhost:8789/short-lets/
npm test                       # includes the short-lets tests
npm run app:shortlets:smoke    # throwaway D1s + wrangler pages dev on a free port: sign in, Start, Scottish property, licence,
                               # certificate, dashboard, .ics, CSV, scoping, delete, sign out (also from the launcher),
                               # day 1 (trial) and day 15 (free plan, paywall, edit/export over the line). Then headless
                               # Chrome: skip link is the first Tab stop; a 500 or network failure on the session check
                               # shows "We couldn't reach PlainLab" with Try again; terms and privacy; the plan note,
                               # paywall and Account on day 15; signed out → the launcher with `next`; an email code on the
                               # launcher → #/start → Start; Sign out and Sign out everywhere from Account. SHORTLETS_SMOKE_BROWSER=0 skips Chrome;
                               # CHROME_PATH picks it. Stops everything it started.
npm run app:shortlets:seed     # regenerate migrations/short-lets/0002_seed.sql after the JSON changes
npm run check                  # runs everything, including the short-lets smoke
```

Safari and other WebKit browsers won't keep a session over `http://localhost`: the session cookie is
`__Host-plainlab_sid`, which must be `Secure`, so WebKit drops it on plain http (Chromium and Firefox allow it on
localhost). Production is HTTPS, so this only affects local testing. To test in Safari, serve over https after
migrating with `npm run app:shortlets:dev` once:

```sh
cd apps/app && npm run app:build && npx wrangler pages dev dist --port 8789 --local-protocol https   # https://localhost:8789/short-lets/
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
- "Tell me when it changes" (England register) only stores a flag. No email is sent for it.
- Sign-in is the PlainLab account. Signed out, every screen goes to `/?next=/short-lets/#/…`; signed in but not started, to `#/start` (agree to the terms, Start). The old `#/signin`, `#/signup`, `#/forgot` and `#/reset/…` links go to the launcher, or to the dashboard when signed in.
- Terms and privacy (`#/terms`, `#/privacy`) name PlainLab only (no company or address), carry "Published <build date>" (stamped by `scripts/build.mjs`), keep "It is not legal or tax advice", and name Cloudflare, Resend and Polar as processors.

### Plans, paywall and reminder emails

Enforced on the server (`src/shared/billing.ts`, used by `src/short-lets/api.ts`), same rules as RRA:

- **Days 1–14 from sign-up:** every feature, no limit. The dashboard and Add property show "Every feature is unlocked, with no limit, until the end of <date> (N days left). After that the free plan keeps 1 property, and everything you've added stays readable, editable and exportable."
- **From day 15, free plan: 1 property**, with reminder emails for it. Before the line: "You're on the free plan: 0 of 1 property used. To go past 1, choose a plan." At the line: "…1 of 1 property used. Adding more needs a plan."
- **Over the line** (more than the plan allows, e.g. added during the trial): every property stays readable, editable and exportable (dashboard, property pages, licence and certificate edits, .ics and CSV). Only **adding a property** gets **402 `plan_required`**; the add form then shows a "Choose a plan to add more" panel with checkout buttons and keeps what was typed. **Reminder emails** cover the first properties added (lowest ids) up to the plan's limit; the dashboard marks the others "No reminder emails for this property on your plan". A host with a live subscription whose product ID isn't set in that environment keeps the largest allowance, so a config gap never stops a paying host's reminders.
- The count is re-checked inside the INSERT, so parallel adds can't pass the limit (tested).
- **Account** (`#/account`): current plan (trial days left, free, or the plan with its renewal date and a failed-payment warning), plan buttons, "Manage plan, card and invoices" (Polar portal), reminder emails on/off, the PlainLab account email, Sign out and Sign out everywhere.

| Plan id | Name | Price | Limit | Env var for its product ID |
| --- | --- | --- | --- | --- |
| `sl_5_month` | Up to 5 properties, monthly | £9/month | 5 properties | `POLAR_PRODUCT_SL_5_MONTHLY` |
| `sl_5_year` | Up to 5 properties, yearly | £79/year | 5 properties | `POLAR_PRODUCT_SL_5_YEARLY` |
| `sl_20_month` | Up to 20 properties, monthly | £19/month | 20 properties | `POLAR_PRODUCT_SL_20_MONTHLY` |

Create these as recurring GBP products in the same Polar organisation as RRA (sandbox first). Checkout metadata is `{ app: "short-lets", account_id }`, the success URL is `/short-lets/#/account?checkout=done`, and the portal returns to `/short-lets/#/account`. Add a webhook endpoint at `https://app.plainlab.dev/short-lets/api/billing/webhook` for the `subscription.*` events and put its secret in `POLAR_WEBHOOK_SECRET_SHORTLETS`. Without Polar settings the plans show as "not available to buy yet" and checkout answers 503 `billing_not_configured`.

**Reminder emails** (from `workers/reminders`, daily at 07:00 UTC, bound to `SHORTLETS_DB`): one digest per host with reminders on, to their account email, listing each licence expiry date and certificate date (the dates they typed) that is 90, 30 or 7 days away, e.g. "Loch View: Gas safety certificate due 30 Jun 2027 (7 days left)." A licence with a renewal submitted (or an exemption) gets no expiry reminder. Each (item, property, date, stage) is logged in `reminder_log`, so a repeat run sends nothing new. Every email has an unsubscribe link (`#/unsubscribe/<token>`) and one-click `List-Unsubscribe` headers (`POST /short-lets/api/unsubscribe?t=`); Account has the on/off box. Sends share the Resend cap handling above (`REMINDER_MAIL_DAILY_LIMIT` per app database, separate from sign-in codes).

**See it locally.** `npm run app:shortlets:smoke` shows both days. By hand, after `npm run app:shortlets:dev` has migrated the local D1s once: `npm run app:build && cd apps/app && npx wrangler pages dev dist --port 8789 --binding SHORTLETS_TEST_TODAY=2027-01-04`, sign in at http://localhost:8789/?next=/short-lets/ with the fake Google (add `--binding FAKE_GOOGLE=1`) or an email code, Start, and add two properties (day 1: trial note, no limit). Stop it and start it again with `SHORTLETS_TEST_TODAY=2027-01-18` (day 15): the note changes to the free plan, the second property is marked as not covered by reminders, it stays editable and exportable, and adding a third shows the paywall. A new account that started on day 1 with no properties can add 1 on day 15, and the 2nd shows the paywall. `SHORTLETS_TEST_TODAY` only works on localhost (it can also go in `apps/app/.dev.vars`, which git ignores). Without `RESEND_API_KEY`, sign-in codes are printed to the `wrangler pages dev` console on localhost. Reminder emails come only from the reminder Worker, which doesn't print them: without the key it logs "mail not configured" and counts each digest as failed (the reminder logic is covered by `tests/short-lets-launch.test.ts` with a fake mailer).

### API (`/short-lets/api`)

| Method & path | What it does |
| --- | --- |
| `POST /start` `{terms: true}` | Needs a signed-in PlainLab account; creates the host's row and starts the trial. |
| `POST /signout`, `GET /session` | Ends the PlainLab session; session (`started`, `today` included). |
| `GET /account`, `PATCH /account` `{reminders}` | Email and the reminder-emails switch. |
| `GET /billing`, `POST /billing/checkout` `{plan}`, `POST /billing/portal` | Entitlement, usage, plans and the note; Polar checkout URL (503 `billing_not_configured` without Polar); portal URL. |
| `POST /billing/webhook` | Polar, Standard Webhooks signature checked with `POLAR_WEBHOOK_SECRET_SHORTLETS` before anything is read. |
| `POST /unsubscribe?t=` | One-click unsubscribe; same answer for any token. |
| `GET /meta` | Councils (with `verified`), let types, licence statuses, certificate kinds (public). |
| `GET /dashboard` | Counts, summary line, properties soonest first with the next date and its status. |
| `POST /properties`, `GET/PUT/DELETE /properties/:id` | Properties (POST: 402 `plan_required` past the plan's limit). GET includes the licence, council card and certificates. |
| `PUT/DELETE /properties/:id/licence` | Scottish licence (409 for England). |
| `PUT/DELETE /properties/:id/certificates/:kind` | `gas`, `eicr`, `epc`, `fire`, `insurance`. An empty date clears it. |
| `GET /register`, `PUT /register/alerts` `{on}` | England register log and the alert flag. |
| `GET /export.ics`, `GET /export.csv` | Downloads. |

Security matches the RRA app: the PlainLab account session (`__Host-plainlab_sid`), origin check and `X-CSRF-Token`. Every query filters on the signed-in user's id, so another account's row gets a 404 (tested).

### Deploy (needs the owner's go; not done)

1. `npx wrangler d1 create shortlets_app`, then paste the id into the `SHORTLETS_DB` block of `apps/app/wrangler.toml`.
2. `cd apps/app && npx wrangler d1 migrations apply shortlets_app --remote` (0001–0004; `plainlab_accounts` must exist first, see the account section).
3. Deploy the `plainlab-app` Pages project as for RRA, with `POLAR_WEBHOOK_SECRET_SHORTLETS` and the `POLAR_PRODUCT_SL_*` variables.
4. Put the same `database_id` in the `SHORTLETS_DB` block of `workers/reminders/wrangler.toml` and redeploy the reminder Worker.

## CBAM Records (`/cbam/`)

PlainLab CBAM Records is the vault behind the free [CBAM calculator](https://plainlab.dev/cbam/calculator/): a saved import log, the same UK CBAM £50,000 monthly check worked out on the server with the calculator's own modules (`src/cbam/*.js` at the repo root), a read-only record of each check, and a reminder email on the 1st of each month. It is the third app in this Pages project, with its own D1 database: `CBAM_DB` → `cbam_app` (placeholder id in `wrangler.toml` and `workers/reminders/wrangler.toml`). **Not deployed.** No Cloudflare, Polar or Resend resource exists for it.

```
functions/cbam/api/[[path]].ts   routes /cbam/api/* to src/cbam/api.ts
src/cbam/              api, auth (reads the account session), engine (rows + result via the calculator's modules), plan (45-day trial, paywall), reminders
migrations/cbam/       0001 schema (users, rows, check_records with a no-UPDATE trigger, subscriptions, reminder log), 0002 accounts (drops passwords, sessions, resets)
public/cbam/           index.html, app.css, app.js (plain JS, no build), self-hosted Outfit font
scripts/cbam-smoke.mjs end-to-end check under wrangler pages dev
tests/cbam-*.test.ts   API tests and server/calculator parity
```

### What it does

- **Import log:** upload the calculator's "Download CSV" file or the template (preview first: rows with problems are listed and skipped; then add, or replace the log), or add, edit and delete rows one by one. Up to 2,000 rows, 1 MB per file. Fake sample data for a first look.
- **Monthly check:** the rolling 12-month total on the latest 1st of the month, for today or any as-of date, and which rows count and why not (same rules and GOV.UK links as the calculator). Every result is worded "Based on what you entered…", and every screen and export says "General information, not tax advice." No liability or first-return dates are shown.
- **Saved checks:** "Record this check" stores the result, the sentence and a copy of the rows with the time. A database trigger refuses any UPDATE, and there is no delete route, so the trail is read-only. Export all checks, or one check's rows, as CSV.
- **Reminder:** on the 1st of each month (UK date), one email per account with reminders on: that month's check from the log. Sent by the daily reminder Worker, keyed `cbam:<account>:<YYYY-MM>` in `reminder_log`, so a second run sends nothing. Off switch in Account and an unsubscribe link with one-click headers in every email.

### Plan and paywall

- **Free for 45 days from sign-up**, every feature. The note reads "You're on the free plan: N days left. Every feature is unlocked until the end of <date>. …"
- **From day 46 without a plan: read and export only.** The log, the monthly check and saved checks stay readable, and every CSV export and the import preview still work. Writes (add, edit, delete, upload, sample, clear, record a check) get `402 plan_required` with the plan and a checkout button, and no reminder is sent.
- **The plan:** £19/month, Polar product from `POLAR_PRODUCT_CBAM_MONTHLY` (sandbox unless `POLAR_SERVER=production`). Webhook at `/cbam/api/billing/webhook` with `POLAR_WEBHOOK_SECRET_CBAM`; a live subscription unlocks writes and reminders, and a cancelled one locks them again at period end.
- All checks are on the server (`requireWrite` in `src/cbam/api.ts`); the page only shows the note and the paywall.

### Run, test

From the repo root:

```sh
npm run app:cbam:dev       # migrates all three local D1s, serves http://localhost:8789/cbam/
npm test                   # includes tests/cbam-*.test.ts
npm run app:cbam:smoke     # throwaway D1s + wrangler pages dev on a free port: built page and CSP, signed out → launcher,
                           # fake Google sign-in, Start (terms), CSV preview
                           # and upload, vault result = calculator result, record a check, add/edit/delete a row,
                           # CSRF and origin, then day 46: reads and exports work, a new check and other writes get 402
                           # with the £19/month plan, then an email code to the same address opens the same account, and
                           # Sign out everywhere ends it. Stops everything it started.
npm run check              # runs everything, including the CBAM smoke
```

**Day 1 and after the line, by hand.** After `npm run app:cbam:dev` has migrated the local D1s once (stop it with Ctrl+C):

```sh
npm run app:build && cd apps/app && npx wrangler pages dev dist --port 8789 --binding FAKE_GOOGLE=1 --binding CBAM_TEST_TODAY=2027-01-04
```

Open http://localhost:8789/?next=/cbam/, continue with the fake Google (or an email code), press Start, choose "Try it with fake sample data" (or upload a CSV from the calculator) and record a check: the note says 45 days left. Stop it and start it again with `CBAM_TEST_TODAY=2027-02-18` (day 46): the note says the free days ended, the log, saved checks and exports still work, and "Record this check", "Add an import" or an upload show the paywall. `CBAM_TEST_TODAY` only works on localhost and only changes "today"; saved-check times are the real clock. Chromium or Firefox; Safari drops the `__Host-plainlab_sid` cookie on plain http (see the Short-lets note above). Without `RESEND_API_KEY`, sign-in codes are printed to the `wrangler pages dev` console; reminder emails come only from the reminder Worker, which logs "mail not configured" and counts each digest as failed (the reminder logic is covered by `tests/cbam-api.test.ts` with a fake mailer); without Polar settings the plan shows as not available to buy yet.

### Deploy (needs the owner's go; not done)

1. `npx wrangler d1 create cbam_app`, then paste the id into the `CBAM_DB` block of `apps/app/wrangler.toml` **and** `workers/reminders/wrangler.toml`.
2. `cd apps/app && npx wrangler d1 migrations apply cbam_app --remote` (0001–0002; `plainlab_accounts` must exist first).
3. In Polar (sandbox first): create a £19/month product and a webhook endpoint for `https://app.plainlab.dev/cbam/api/billing/webhook` (subscription events). Set `POLAR_PRODUCT_CBAM_MONTHLY` (Pages and Worker) and the secret `POLAR_WEBHOOK_SECRET_CBAM` (Pages).
4. Redeploy the `plainlab-app` Pages project and the reminder Worker (`RESEND_API_KEY` is already a secret there once set).
