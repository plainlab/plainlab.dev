# CBAM calculator: calculation module

`calc.js` is the pure logic behind the planned `plainlab.dev/cbam/calculator/` page. It is a plain ES module with JSDoc types (`// @ts-check`, typechecked by `npm run typecheck`). It has no dependencies, DOM or network use, so the static page can import it unchanged. The page and UI are not built yet. Nothing is published.

- `data/cbam-goods.json`: Vega's verbatim copy of HMRC's five sector goods lists (41 rows plus 13 "Except" rows). Its `source` block records the URLs, the date checked and the page update dates. The page loads this file and passes it to `buildGoodsIndex`.
- Tests: `tests/cbam-calc.test.ts` (`npm test`).

| Function | What it does |
| --- | --- |
| `checkCode(code, index)` | Matches a code to HMRC's list by prefix, applies the Except rows, and returns `in_scope` / `excepted` / `check_full_code` / `not_listed` / `invalid` |
| `classifyRow(row, index)` | Decides whether one import counts. It must be: in scope, dated on or after 1 Jan 2027, not of EU/EEA/Swiss or UK origin, and under the normal procedure. Returns every reason. |
| `lookbackWindow(firstOfMonth)` | The window from HMRC's worked example. The 1 Apr 2028 check covers 31 Mar 2027 to 1 Apr 2028, both days included. |
| `monthlyChecks(rows, index, to)` | Gives the rolling total for each first of the month from Jan 2027, whether it is at least £50,000, and `reachedOn`. |
| `firstReached(checks)` | The first check that reached £50,000, with the date the total reached it |
| `forwardTest(date, expectedPence)` | The 30-day forward test (on or after 1 Jan 2027) |
| `earliestDate(lookback, forward)` | The earlier of the two dates |
| `resultSentence(first)` | "Based on what you entered, your total reached £50,000 on …" (never "liable") |

Money is integer pence. Dates are ISO `YYYY-MM-DD`.

Decisions and open points (Orion, 4 Dec 2026; see `projects/cbam/data/open-questions.md`):

- Results are reported as the first date the rolling total reached £50,000, never as a liability date. HMRC's worked example and the Policy summary disagree, so the page links to both.
- The value is "the value you enter". `VALUE_NOTE` explains this and links to the Policy summary.
- No first-return date is shown.
- TODOs in the code:
  - The 12-month window follows the worked example, not the Act's wording.
  - The EU/EEA/Swiss country list comes from GOV.UK's "Countries in the EU and EEA" page, because the exemption is still draft law.
  - Northern Ireland has no specific rules applied.
  - Returned goods relief and private use are not modelled; the log has no fields for them.
  - "Except 7204" is attached to chapter 72 by inference.
