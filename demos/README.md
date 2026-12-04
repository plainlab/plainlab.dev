# Demo videos

Three narrated product demos recorded with PlainTake against the local build. Nothing here is published: the
videos are for the owner to review. **Never run `plaintake publish` from this folder.**

| Demo | Scenario | Length | What it shows |
| --- | --- | --- | --- |
| RRA Register Tracker | `rra-tracker.demo.ts` (`rra-tracker-v2`) | 89.7 s | the register's cost (£65 a year, up to £7,000, 24 minutes), sign in with Google at app.plainlab.dev, CSV import of 20 properties, mark registered on 11 Mar 2027 (28-day clock: 21 days left), £20.77 fee estimate, chase list and chaser, day 15 free plan (5 active), paywall, plans not on sale, £29 against Landlord Logbook's £35 per property |
| Short-let licence reminders | `short-lets.demo.ts` (`short-lets-v2`) | 87.2 s | the licence's cost (up to £2,500 and a one-year ban, Edinburgh's £653 or £1,053), sign in with Google, add a Highland cottage, licence dates, Highland Council's own renewal wording, certificate dates, `.ics` export, day 15 free plan (1 property), paywall, plans not on sale, £9 against YourCompliance's £29.95 for five |
| CBAM Records | `cbam.demo.ts` (`cbam-v2`) | 84.7 s | the duty (£50,000 in 12 months, checked monthly from 1 January 2027; £500 for not keeping records; over 80% fall below), sign in with Google, 45 free days, upload the imports CSV, the monthly check, record it, saved checks, day 46 paywall, plans not on sale, £19 against Oremly's £149 a month and Dubrink Starter's £1,990 a year |

All three are 1920×1080 (16:9) with hard subtitles, an English voice (Kokoro `af_heart`, speed 1.2), the
cursor shown, camera zoom, and a 2.5 s teal card at the end with each product's own name. The v1 videos
(email sign-up, no "why" sections) are in git history.

Each video follows the same order: the problem and its cost (about 15 s, slides), the job end to end
starting from app.plainlab.dev and "Continue with Google", the free plan and the paywall, then the price
against the cost (slide), ending on the card.

## Slides and sourced numbers

`slides/*.html` are static pages the stage serves on the app's origin, styled with the app's own CSS. Every
number on them comes from `research/wtp/<product>.md` section 4 ("On-screen numbers" and the "Honest
comparison line"), was re-opened at its source on 4 December 2026, and carries a source line under it. The
price slides keep the "price only, theirs does more" and "arithmetic is ours" caveats on screen. The card
being read is highlighted with the URL hash (`:target`), because the slides' CSP blocks inline script, and
slide steps declare no camera target so the whole slide stays in frame.

## Sign-in

The stage binds `FAKE_GOOGLE=1`, so "Continue with Google" opens the app's localhost-only stand-in picker
("This is the local stand-in for Google sign-in. It only runs on localhost."). The scenarios pick
"Sam Taylor" and say on screen that it is a stand-in. No Google account is used.

## Pinned dates

The app's test dates move "today" on the server. For CBAM, a saved check's time still comes from the
server's real clock, so `cbam.demo.ts` fixes the browser clock to the test day (`page.clock.setFixedTime`)
and rewrites `saved_at` in the API responses the page receives (`page.route`) to 4 Jan 2027, 09:42. That
is recording-only; the app and its database are unchanged. `rra-tracker.demo.ts` does the same for the
property's status history: the browser clock is fixed to 18 Mar 2027 (1 Apr 2027 after the day-15 step),
and `changed_at` is rewritten to that day, so no real date is on screen.

## Invented data

Everything typed or imported is made up: the agency "Northgate Lettings", the landlords in
`assets/rra-portfolio.csv`, `example.com` emails, `07700 900xxx` phone numbers, "Sample Street"-style
addresses, the licence number and every date. The CBAM rows are the calculator's own "Try fake sample data"
(every description says "fake sample"); `assets/cbam-imports.csv` is that sample exported with the calculator's
"Export CSV" button, because a recording's browser can't keep a download for the vault to upload. Sam Taylor (`sam@example.co.uk`) is the stand-in Google account. The short-let cottage is "Glen View Cottage". Billing is not set up locally, so the paywall shows "Plans
aren't available to buy yet" and nothing is charged or faked. The Highland Council quote is the app's own
verified text from the council's page.

## Requirements

- PlainTake 1.38+ (`~/.local/bin/plaintake`), with `ffmpeg` and `ffprobe` on PATH. Camera zoom needs Pro.
- `npm install` at the repo root (for `wrangler`).

## The stage: `stage.mjs`

`node demos/stage.mjs -- <command…>` builds the app, applies the D1 migrations to a fresh temp folder,
starts `wrangler pages dev` on 127.0.0.1:8813 and a relay on **http://localhost:8811**, serves the static site
(`docs/`, where the free CBAM calculator lives) on **http://localhost:8812**, runs the command, then stops
everything and deletes the database. Run it without `--` to serve until Ctrl+C.

- **Moving the date.** The app reads its test dates (`RRA_TEST_TODAY`, `SHORTLETS_TEST_TODAY`,
  `CBAM_TEST_TODAY`, localhost only) from bindings fixed when wrangler starts. `POST /__demo/day/15` (or
  `/46` for CBAM) restarts wrangler on the same database with that day's dates. That takes about a second, and the scenarios call it inside a narrated
  step, so the video never sits silent.

  | | RRA | Short-lets | CBAM |
  | --- | --- | --- | --- |
  | Day 1 | 2027-03-18 | 2027-01-04 | 2027-01-04 |
  | Day 15 | 2027-04-01 | 2027-01-18 | |
  | Day 46 | | | 2027-02-18 |

- **The site.** The site server sends the CSP from `docs/_headers` and rewrites `https://app.plainlab.dev` in
  its pages to `http://localhost:8811`, so "Start the vault free" opens the local app. The demo never
  reaches the live app. The calculator keeps its data in the browser, and the recorded check's time is
  the real clock, not the test date.

- **CSP.** PlainTake injects one fixed `<style data-plaintake>` element (no animations, no caret, no
  scrollbars) so takes are reproducible. The app's `style-src 'self'` blocks it and logs a console error
  on every page, which fails `plaintake check`. The relay adds only that stylesheet's hash to `style-src`,
  and only for the recording. The app and its `_headers` file are unchanged.

Ports 8811, 8812, 8813 and 9313 (inspector) must be free.

## Recording

Each config in this folder sets the branding card for one product. The root `plaintake.config.json` holds
the shared defaults.

```sh
# 1. Dry run: every step and assertion, no video
node demos/stage.mjs -- plaintake check demos/rra-tracker.demo.ts --output demos/out/rra-check --base-url http://localhost:8811 --config demos/rra-tracker.config.json

# 2. Warm take, so every narration clip is synthesised and cached
node demos/stage.mjs -- plaintake run demos/rra-tracker.demo.ts --output demos/out/rra-warm --base-url http://localhost:8811 --subtitles hard --speech on --voice af_heart --cursor on --camera off --config demos/rra-tracker.config.json
plaintake warm demos/out/rra-warm

# 3. Final take (same command, final folder), then check it
node demos/stage.mjs -- plaintake run demos/rra-tracker.demo.ts --output demos/out/rra-v2 --base-url http://localhost:8811 --subtitles hard --speech on --voice af_heart --cursor on --camera off --config demos/rra-tracker.config.json
plaintake verify demos/out/rra-v2
node demos/check-pauses.mjs demos/out/rra-v2/output/rra-tracker-v2.mp4
```

RRA records with `--camera off`: during its recording the page scrolls inside the top 880px and the bottom
200px stays empty for the burned-in subtitles, so they never cover a table or form (QA V2). A zoomed camera
would crop that band away and put the subtitles back over the page. Short-lets and CBAM still use
`--camera zoom`.

For short-lets, use `short-lets.demo.ts`, `short-lets.config.json` and `demos/out/short-lets-v2`; for CBAM,
`cbam.demo.ts`, `cbam.config.json` and `demos/out/cbam-v2`. The video is named after the scenario id
(`<id>.mp4`) and its captions are in `captions/captions.srt`.

The warm take matters. If speech synthesis is slower than the time set aside for it, the first take has
pauses and comes out longer. The final take reads every clip from the cache.

`demos/out/` is git-ignored.

## Checks before handing a video over

- `plaintake verify <bundle>` must print `verify ok`.
- `node demos/check-pauses.mjs <mp4>` lists spans that are both silent and frozen for 1.1 s or more. The
  only one allowed is the branding card in the last 2.5 s; anything else exits 1.
- Length 60–90 s: `ffprobe -v error -show_entries format=duration -of csv=p=0 <mp4>`.
- Listen, or transcribe: `ffmpeg -i <mp4> -ar 16000 -ac 1 a.wav && whisper-cli -m ggml-base.en.bin -f a.wav`.
  Numbers, names and the first line should read back as written. Whisper doesn't know brand names; give
  them as `--prompt` to tell a bad voice from a bad guess.
- Look at frames, for example `ffmpeg -ss 44.5 -i <mp4> -frames:v 1 still.png`. The camera eases toward
  each step's target, so a step that clicks a top-right button and then shows a panel needs a second
  `point` step aimed at the panel. That's why RRA has a separate `not-on-sale` step.

## Pronunciation

Subtitles are written as captions. The voice reads them through each scenario's `pronunciations`. Keys
match whole words, case-insensitive, longest first. A key that starts with punctuation never matches, so
the key is `ics`, not `.ics`. Each mapping below was checked against PlainTake's phonemizer.

| Written | Spoken as | Why |
| --- | --- | --- |
| RRA | `R R ay` | A bare "RRA" ends in a schwa ("R R uh") |
| CSV | `C S V` | Otherwise it isn't spelled out |
| GOV.UK | `guv dot U K` | |
| PlainLab | `Plain Lab` | One word comes out unstressed |
| £20.77 (key `20.77`) | `twenty pounds seventy seven` | Same pattern as the earlier £5.34 key, which otherwise read "five point three four" |
| .ics (key `ics`) | `dot I C S` | |
| EPC, EICR | `E P C`, `E I C R` | |
| CBAM | `C BAM` | A bare "CBAM" comes out as one syllable, "kbam" |
| HMRC | `H M R C` | Otherwise "mrk" |
| Records | `reckerds` | The dictionary stresses the verb, "re-CORDS" |
| £50,000, £42,600, £19 (keys without £) | `fifty thousand pounds`, … | The £ sign is dropped otherwise |
| 1 March 2028 | `the first of March, twenty twenty eight` | Otherwise "one March" |
| 12-month | `twelve month` | |
| app.plainlab.dev | `app dot plain lab dot dev` | |
| £653, £1,053 | `six hundred fifty-three pounds`, `one thousand and fifty-three pounds` | With "and" the first split into "£600 and £53" |
| £5.99, £29.95 | `five ninety nine`, `twenty nine ninety five` | "five pounds ninety nine" was heard as "5, £99" |
| £1,990 | `one thousand, nine hundred and ninety pounds` | Without the comma it was heard as "190 pounds" |
| 80% (key `80`) | `eighty percent` | The % sign is dropped, like £ |
| Oremly, Dubrink | `Orrem-lee`, `Doo-brink` | |
| 11 March 2027, 1 January 2027 | `the eleventh of March, twenty twenty seven`, … | |

**Loch.** Kokoro has no Scottish /x/: every respelling of "Loch" tried came out as "lock". The v2 short-lets cottage is "Glen View Cottage" instead, so the word isn't said at all.

**Chapters.** Each `demo.chapter` adds about 1.3 s of silence, so v2 keeps only the first. A step without a
`target` keeps the previous zoom; target `body` (or `#main`) to zoom out before a full-page screen.

PlainTake's `locale` must be `en-US`. The app's own dates still show in UK format because the app formats
them itself.
