# PlainLab `launch` branch: behavioural re-test

**Verdict: SHIP WITH KNOWN ISSUES**

No blockers and no Medium or High findings. Four Low findings and a few Info notes, listed below. Real Polar and real Resend could not be exercised, so payments and email delivery are verified against fakes only (see "Could not be checked").

- **Commit tested:** `c71a613` (branch `launch`, worktree `~/Projects/plainlab.dev-launch`). The worktree is unchanged after testing (0 modified files).
- **Date:** 2026-12-04
- **Method:** a clean clone of c71a613, built, then run with `wrangler pages dev` (local D1, fresh state, https on localhost), a scratch Worker harness for reminders, and Playwright (Chromium 151, Firefox 153, WebKit 26.5). Test clocks were pinned through `RRA_TEST_TODAY`, `SHORTLETS_TEST_TODAY` and `CBAM_TEST_TODAY`. There was no Polar token and no Resend key; fake secrets only. Nothing was created in Cloudflare, Polar or Resend. No code was changed, deployed or merged. All servers I started were stopped by PID, and ports 8795, 8796 and 8797 are free.
- This was not a re-run of `npm run check`. Every result below comes from driving the running app or the built site.

## Results by scope item

| # | Item | Result | Evidence |
|---|------|--------|----------|
| 1 | Payments (config only) | **PASS** | Webhook signature accepted with and without the `whsec_` prefix; bad or missing signatures rejected. Duplicate events ignored. F1 retry fix: the dedupe row is written in the same batch as the upsert, so a failed apply is retried and then applies. Checkout returns 503 `billing_not_configured` on all three apps; portal without a subscription returns 404 `no_subscription`. Access follows subscription state: active, trialing and past_due can write; canceled locks writes and data stays readable. |
| 2 | Server-side paywall | **PASS** | RRA (14 days), Short-lets (14 days) and CBAM (45 days) boundaries checked. On CBAM day 46 the phase is `free` and `can_write` is false. The plan is £19/month (`cbam_month`). Every CBAM write (add, edit, import add, import replace, sample, record check) returns 402 `plan_required`. Deleting one row and clearing the log still return 200. Reads, exports, checks and a check's rows CSV still work. Saved checks survive a clear. With a live plan writes work again. A parallel race and a cancel behaved correctly (38/38 CBAM checks). |
| 3 | Email | **PASS** | Password reset on all three apps: identical 200 for known and unknown email; mail printed only for the real account (and only on localhost); token is single use; a weak password is rejected without burning the token; the old password stops working; a bad token returns 400 `invalid_token`. Per-email limit 3/hour and per-IP limit 5 (then 429). Daily cap: with limit 2, two resets sent and the rest skipped with a warning log, while sign-in, the API and sign-up kept working. Reserve: at limit 11 with 10 used exactly one more reset went out; reminders at limit 12 sent only 2 (limit minus 10), then reported capped. Reminders Worker: reruns skip rows already in `reminder_log`; a failed send releases the claim and the retry sends; a quota 429 sets `capped` and later runs that day make no Resend call; a rate-limit 429, a 500 and a thrown error all count as failed and are retried. Resend calls carry an `Idempotency-Key` and an `Authorization` header. Unsubscribe: POST works, GET returns 405. No Resend key anywhere in the repo or in the logs. |
| 4 | Lockout | **PASS** | 69/69 checks. 5 failures per 15 minutes per email and per address, the per-address cap, parallel attempts, and F2 (RRA sign-up no longer hints that an account exists in its message). |
| 5 | Three earlier minors | **PASS** | N1: the RRA import template table is a focusable, labelled region ("Template columns (scrolls sideways)") with a visible outline, and the arrow keys scroll it at 360px in Chromium, Firefox and WebKit. N-1: the CBAM print table keeps dates, codes and numbers on one line, and descriptions wrap to at most 3 lines with no overflow at 794px. N-2: the count excludes EU, unknown or empty origin, before-2027, temporary-admission and after-as-of rows. This was checked at the logic level only (8 rows, 1 counted), because short-code rows cannot be entered through the UI. The vault text reads "From 2 imports that count, of 6 imports in your log" with the £42,000 figure. |
| 6 | Legal pages | **PASS, with notes** | No unreplaced `{{…}}` placeholders in `docs/` or `apps/app/dist`. Publish dates read "4 December 2026" on the RRA, Short-lets and CBAM terms and privacy pages and on the site's /terms/ and /privacy/. Only PlainLab is named. See findings L3 and L4. |
| 7 | plainlab.dev home | **PASS** | Products: Mergram and GlowingFables, with the right links. The three Experiments rows read "Experiment · free to try". Footer has exactly Products, Experiments, Privacy, Terms, Contact. Header Sign in goes to https://app.plainlab.dev/. `sitemap.xml` lists every tool page and excludes /thanks/ (which is noindex). |
| 8 | Six tool pages | **PASS, with one finding** | Start free and Sign in on all six pages open the right screen on the running app. Prices match the paywall rule: RRA £29 and £49/month, Short-lets £9/month, £79/year and £19/month, CBAM £19/month, with the same trial lengths as item 2. No waitlist wording on the six pages except the CBAM calculator's "Email me instead" form. See L1. |
| 9 | Sign-in page and noindex | **PASS** | The sign-in page has both the `X-Robots-Tag: noindex` header and the meta tag. Its cards go to /rra/, /short-lets/ and /cbam/, and the back link goes to https://plainlab.dev/. 185/185 noindex checks across every app page and API response, error responses included. |
| 10 | Browsers, 360px and desktop | **PASS** | See the browser table below. |
| 11 | Secrets sweep | **PASS** | No env files tracked or ever added in 105 commits. No key patterns (`re_`, `whsec_`, `polar_oat_`, `sk_live`, `AKIA`, `ghp_`, private keys) in HEAD or in lines added in history. Only test placeholders such as `polar_test_token`. `.gitignore` covers `.env*`, `.dev.vars`, `.wrangler`, `dist`. Wrangler `database_id` values are placeholders. gitleaks and trufflehog are not installed, so this was grep and git only. |

## Browsers, 360px and desktop

| Browser | Version | Result |
|---------|---------|--------|
| Chromium | 151 | Pass at 360px and desktop; 20/20 site checks |
| Firefox | 153 | Pass at 360px and desktop; 20/20 site checks |
| WebKit | 26.5 | Pass; 19/20 site checks (the one miss is a smooth-scroll animation timing artifact; the scroll does happen) |

- **No sideways page scroll** at 360px or desktop on: home, RRA tool page, CBAM calculator, Short-lets Scotland tool page, app sign-in page, vault sign-in, and vault #/log, #/checks, #/account, #/import, #/upload.
- **CBAM vault by keyboard only** (sign in, add a row, delete a row, clear the whole log) passed in all three browsers. Focus is visible at every stop. Focus lands on the results heading after a delete and on the confirm button when clearing.
- **WebKit caveats (harness, not bugs):** `__Host-` cookies need https, so the run used a self-signed certificate. Tab skips links and buttons by default in Safari, so I used Alt+Tab. Playwright's screenshot style injection is refused by the app's CSP in WebKit, which produced two console "errors".

## Findings

| ID | Severity | Finding | Repro |
|----|----------|---------|-------|
| L1 | Low | `/rra/` still has "Coming soon" and "Get an email when your council's page is live" on the council licensing guide card. The linked `/rra/councils/` has a form titled "Alert me when my council's page is live" (a waitlist). It is a guide waitlist rather than the product, but it conflicts with a "no waitlist wording" rule if that rule covers the whole page. | Open `/rra/`, find the council licensing guide card, then open `/rra/councils/`. The `/api/waitlist` function was not exercised. |
| L2 | Low | Checkout 503 message reads "Plans aren't available yet. Please try again later." (`src/shared/billing.ts:191`), while the in-app plan notes say "isn't available to buy yet". Not wrong, just inconsistent wording. | With no Polar token, POST a checkout on any app and read the message. |
| L3 | Low | "Not legal or tax advice" appears on the terms pages but is absent from the Short-lets and CBAM privacy screens. | Open the Short-lets and CBAM privacy screens and search for "legal or tax advice". |
| L4 | Low (needs your call) | There is no separate DPA document at c71a613. Processors are listed in the privacy page section "Who processes data for us". If launch needs a standalone DPA, it is missing. | Look in `docs/` and `apps/app/dist` for a DPA page; search the privacy pages for "Who processes data for us". |
| I1 | Info | A reminder digest email can list a very large number of lines (600 lines for an account with 600 properties). A trial account got 5. | Seed an RRA account with 600 properties and run the Worker. |
| I2 | Info | The reminders Worker logs the text of a fetch error, up to 200 characters. A secret inside an error message would be logged. | Make the fetcher throw an error containing a secret and read the Worker log. |
| I3 | Info | Sign-up still returns 201 versus 409, so account existence can be told from the status code. This is by design (the earlier F2 fix covered the message text only). | POST a sign-up twice with the same email. |
| I4 | Info | Unknown URLs return a 200 soft-404, with noindex. The portal returns 404 `no_subscription` for an account with no subscription even when Polar is off. A live CBAM subscription with an unknown product also unlocks writes (by design). | Request an unknown path on any app. |
| I5 | Info | The vault table wrapper scrolls sideways at 360px but is not a labelled region like the RRA import table. Keyboard users can still scroll it by focusing the Edit or Delete buttons. Some footer links on the sign-in page are under 24px tall. | Open the vault #/log at 360px, with the keyboard only. |

### Earlier findings (2026-12-04.md)

- F1 fixed (d2613af). F2 fixed (4e0ad36). F3 resolved by the README (d110f11): the Worker without a key still counts the send as `failed`, which I observed, and the README now says only resets print locally. F4 and F5 were nits and were not re-checked.

## Could not be checked

- Real Polar checkout, portal and webhooks: no token, and sandbox calls were forbidden. Webhooks were tested with synthetic events, not real Polar event shapes.
- Real Resend delivery. The 429, 500 and thrown-error behaviour used a fake fetcher.
- The deployed cron trigger (`0 7 * * *`).
- `/api/waitlist` and the forms on the static site (the static site was served by a plain file server).
- Live HTTPS and production headers on Cloudflare. `_headers` was checked through `wrangler pages dev` only.
- Real screen-reader use, 200% and 400% zoom, real iOS or Safari on a device, and a real print dialog (print media emulation only).
- `npm audit`, which was outside this scope.
- N-2 end to end through the UI (logic level only).

## Decisions for Orion

1. L4: is a standalone DPA required for launch, or is the privacy page's processor list enough?
2. L1: does the "no waitlist wording" rule cover the `/rra/councils/` guide waitlist?
