# Lessons: UK experiments (RRA, Short-lets, CBAM), 2–5 Dec 2026

**Status: ON HOLD (owner, 5 Dec 2026).** Owner's words: "hold all three, they don't look plausible to me, or at least easy to clone, keep the learning process for future experiments".
Code: `plainlab/plainlab.dev` branch **`uk_experiments`** (11cac96) has every branch merged. Live `master` (ae7cff0) never listed them, so nothing was taken down. Nothing was deployed, bought or set up in Cloudflare, Polar, Google Cloud, Resend or DNS.

## What happened
- 2 Dec: research sprints 1–4 picked UK compliance deadlines (Renters' Rights Act register, short-let licences, UK CBAM £50k threshold) under the "early trigger + distribution advantage" rule.
- 3 Dec: landing pages and waitlists were planned first, with "build an app only when day-30 numbers say go".
- 4 Dec: that gate was skipped. Three full apps were built in about a day and a half, then a redesign, single sign-on and demo videos. That came to 386 tests and about 15 branches.
- 4 Dec, after the build: the owner asked "would users pay?". Vega's evidence (`research/wtp/*.md`) came back as: RRA plausible (medium-low), Short-lets weak, CBAM weak.
- 5 Dec: all three put on hold.

## Why they failed the bar
1. **Willingness to pay was checked last, not first.** Each weakest assumption could have been tested with a page and five buyer conversations before any code:
   - RRA: a small agency pays £29–49 a month instead of using a spreadsheet or a feature in software it already has. Landlord Logbook already sells this.
   - Short-lets: hosts forget expiry dates. A free phone calendar does the same job, and so does our own free .ics feed.
   - CBAM: over 80% of importers stay under £50k, nothing is filed until 2028, and the only published penalty is £500.
2. **Easy to clone.** Each app is a reminder and tracker over public government rules. Any agency software, landlord tool or accountant can add it as a feature in a week. The "distribution advantage" we claimed (council pages, a trade-body angle) was never secured, only assumed.
3. **Small, deferred pain.** Fines were low, far off or uncertain, so there was no urgent reason to pay now.
4. **Speed was spent on polish before signal.** The redesign, SSO and videos made weak bets look finished, which hid the real question.

## Rules for the next experiment (see the "experiment-selection" skill)
- **Gate 0, kill sheet (½ day, Vega):** buyer's cost of the problem with sources, who already pays for what and how much, the weakest assumption, and a candid verdict. A weak verdict means stop, without building.
- **Clone test:** name who could ship it as a feature in under a month (incumbent software, a free tool, a spreadsheet template) and what stops them. "Nothing" means stop.
- **Gate 1, demand signal before code:** a landing page with a price on it plus outreach to real buyers. Go only on a pre-set number (e.g. ≥10 qualified sign-ups or ≥3 people agreeing to pay or pre-order). Set the number before launch.
- **Gate 2, thin MVP:** one app, one job, no redesign or SSO until there are paying users.
- The owner signs off at each gate. Speed doesn't skip a gate.

## Reusable pieces on `uk_experiments` (don't rebuild these)
- **One PlainLab account:** a shared accounts D1, a `__Host-` cookie, Google OIDC (state + PKCE + nonce), email one-time code fallback, per email-and-network lockout, a fake Google for tests. Google Cloud steps are in `apps/app/README.md`.
- **Billing:** a Polar module (checkout, webhook with retry-safe events, portal, server-side paywall, "every feature first" entitlement).
- **Mail:** a Resend module with a fake mailer, separate daily budgets for sign-in and reminders, and a reminder Worker with unsubscribe.
- **Launcher:** app.plainlab.dev, which lists a user's apps and plan status.
- **Pipeline:** the plaintake demo flow (16:9, burned-in subtitles, four-part "problem → job → free plan → price vs cost" script), Rigel's QA checklists in `projects/*/qa/`, and Iris's redesign plus the web-design-guidelines review.
- **Research:** `research/wtp/*.md` is the template for a kill sheet.

## Before reusing a piece: what was never proven live (Kai, 5 Dec)
Everything above passed tests and local runs only (386 unit tests, smoke suites, Chromium and WebKit through Playwright). None of it has run against the real services.
- **Sign-in:** real Google OAuth, a real Resend email code, and the `__Host-` cookie on the real app.plainlab.dev domain. The lockout is per instance, so it isn't shared across Workers (QA N2, still open).
- **Billing:** Polar was only exercised with fakes. A real checkout, webhook signature and portal are untested.
- **Devices:** not tried on a real iPhone or Android, or with a screen reader.
- **Demo flow lessons:** burned-in subtitles cover the page unless it is given a caption band (record with `--camera off`, page in the top 880px). Pin the test date and keep the narration true to the screen. Prefetch a page's data so reloads don't flash a skeleton. Run `plaintake verify`, the pause check and a frame review on every take. See `demos/README.md` and `demos/rra-tracker.demo.ts` on `uk_experiments`.
- **Cost of the build:** roughly 15 branches and 12 local worktrees for three unvalidated apps. For a Gate 2 MVP, use one branch and one app folder, and keep the shared pieces as they are.
