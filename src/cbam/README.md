# CBAM calculator: logic modules

These files are the logic behind the `plainlab.dev/cbam/calculator/` page (source: `src/pages/cbam/calculator/index.html`). Each is a plain ES module with JSDoc types (`// @ts-check`, typechecked by `npm run typecheck`). None of them has dependencies, DOM or network use. The build copies them unchanged into `docs/assets/cbam/`, adding a content hash to each import (`scripts/cbam-assets.mjs`). The page's UI is `src/static/assets/cbam/calculator.js`, which only reads the page, calls these modules and draws the result. Nothing is published.

| File | What it holds |
| --- | --- |
| `calc.js` | HMRC's rules: code matching, which rows count, the monthly 12-month checks, the forward test, the result sentence |
| `countries.js` + `data/countries.json` | All ISO 3166-1 countries plus `XI` (Northern Ireland), with EU/EEA/Swiss groups from GOV.UK's "Countries in the EU and EEA". It throws if the groups disagree with `calc.js`. |
| `logic.js` | What the page shows: money and date formatting, form validation, the reason a row doesn't count (with its HMRC link), the code-check view, the result as of a date, records, fake sample data |
| `csv.js` | CSV import (checks every row, up to 2,000 rows or 1 MB) and export (re-importable, with formula-injection guarding). Also `TEMPLATE_CSV`, which the build writes to `/cbam/calculator/import-template.csv`. |
| `store.js` | `localStorage` under `plainlab.cbam.rows.v1` and `plainlab.cbam.records.v1`. It checks everything it reads back, and falls back to memory if storage is blocked. |

Tests: `tests/cbam-calc.test.ts` (the rules) and `tests/cbam-page.test.ts` (CSV, storage, HMRC's £70,000 example through the page logic, reasons, the code check, the form).

`data/cbam-goods.json` is Vega's verbatim copy of HMRC's five sector goods lists (41 rows plus 13 "Except" rows). Its `source` block records the URLs, the date checked and the page update dates. The build turns it into `goods-data.js` for the page.

`calc.js` functions:

| Function | What it does |
| --- | --- |
| `checkCode(code, index)` | Matches a code to HMRC's list by prefix, applies the Except rows, and returns `in_scope` / `excepted` / `check_full_code` / `not_listed` / `invalid` |
| `classifyRow(row, index)` | Decides whether one import counts. It must be: in scope, dated on or after 1 Jan 2027, from a recognised country (`normaliseOrigin`) that isn't EU/EEA/Swiss or UK, and under the normal procedure (any case). A missing or unrecognised origin never counts. Returns every reason, and never throws on a bad row. |
| `normaliseOrigin(text)` | A known ISO 3166-1 code (`ISO_ALPHA2`, the same list as `data/countries.json`, checked by a test), `XI`, `UK` → GB, `EL` → GR (the EU's code for Greece), or an EU/EEA/Swiss/UK name. Anything else, such as "EU", "Europe" or "ZZ", returns null. |
| `lookbackWindow(firstOfMonth)` | The window from HMRC's worked example. The 1 Apr 2028 check covers 31 Mar 2027 to 1 Apr 2028, both days included. |
| `monthlyChecks(rows, index, to)` | Gives the rolling total for each first of the month from Jan 2027, whether it is at least £50,000, and `reachedOn`. `to` is capped at `LAST_CHECK_DATE` (1 Dec 2100). |
| `firstReached(checks)` | The first check that reached £50,000, with the date the total reached it |
| `forwardTest(date, expectedPence)` | The 30-day forward test (on or after 1 Jan 2027) |
| `earliestDate(lookback, forward)` | The earlier of the two dates |
| `resultSentence(first)` | "Based on what you entered, your total reached £50,000 on …" (never "liable") |

Money is integer pence. Dates are ISO `YYYY-MM-DD`.

Decisions and open points (Orion, 4 Dec 2026; see `projects/cbam/data/open-questions.md`):

- Results are reported as the first date the rolling total reached £50,000, never as a liability date. HMRC's worked example and the Policy summary disagree, so the page links to both.
- The value is "the value you enter". The page says HMRC's measure isn't confirmed and links to the Policy summary.
- Wherever the inferred "Except 7204" row decides a result, the page shows a warning (`INFERRED_7204` in `logic.js`).
- XI (Northern Ireland) is treated as UK origin, so it doesn't count.
- An origin counts only when it's a known country. "EU", "Europe" and made-up codes are row errors in the form and CSV import ("Enter the country of origin as a 2-letter code, for example DE."), and `classifyRow` never counts them.
- No first-return date is shown.
- TODOs in the code:
  - The 12-month window follows the worked example, not the Act's wording.
  - The EU/EEA/Swiss country list comes from GOV.UK's "Countries in the EU and EEA" page, because the exemption is still draft law.
  - Northern Ireland has no specific rules applied beyond counting as UK origin.
  - Returned goods relief and private use are not modelled; the log has no fields for them.
  - "Except 7204" is attached to chapter 72 by inference.
