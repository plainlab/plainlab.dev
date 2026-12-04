# Demo videos

Three narrated product demos recorded with PlainTake against the local build. Nothing here is published: the
videos are for the owner to review. **Never run `plaintake publish` from this folder.**

| Demo | Scenario | Length | What it shows |
| --- | --- | --- | --- |
| RRA Register Tracker | `rra-tracker.demo.ts` | 88.6 s | sign up, CSV import of 20 properties, board, mark registered, £5.34 fee estimate, chase list and chaser message, fees page, day 15 free plan (5 active), paywall, plans not on sale, editing still works, CSV export |
| Short-let licence reminders | `short-lets.demo.ts` | 82.9 s | sign up, add a Highland cottage, licence dates, Highland Council's own renewal wording, certificate dates, Due in 90 days, `.ics` export, day 15 free plan (1 property), paywall, plans not on sale, the first property stays usable |
| CBAM calculator and CBAM Records | `cbam.demo.ts` | 83.7 s | free calculator with fake sample imports, rows that don't count and why, the 12-month check against £50,000, record and export, "Start the vault free", sign up, 45 free days, upload the calculator's CSV, the same check in the vault, record it, saved checks, day 46: recording asks for the £19/month plan (not on sale), the log stays exportable and deleting a row still works |

All three are 1920×1080 (16:9) with hard subtitles, an English voice (Kokoro `af_heart`), the cursor shown,
camera zoom, and a 2.5 s teal PlainLab card at the end.

## Invented data

Everything typed or imported is made up: the agency "Northgate Lettings", the landlords in
`assets/rra-portfolio.csv`, `example.com` emails, `07700 900xxx` phone numbers, "Sample Street"-style
addresses, the licence number and every date. The CBAM rows are the calculator's own "Try fake sample data"
(every description says "fake sample"); `assets/cbam-imports.csv` is that sample exported with the calculator's
"Export CSV" button, because a recording's browser can't keep a download for the vault to upload. Billing is not set up locally, so the paywall shows "Plans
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
node demos/stage.mjs -- plaintake run demos/rra-tracker.demo.ts --output demos/out/rra-warm --base-url http://localhost:8811 --subtitles hard --speech on --voice af_heart --cursor on --camera zoom --config demos/rra-tracker.config.json
plaintake warm demos/out/rra-warm

# 3. Final take (same command, final folder), then check it
node demos/stage.mjs -- plaintake run demos/rra-tracker.demo.ts --output demos/out/rra-tracker --base-url http://localhost:8811 --subtitles hard --speech on --voice af_heart --cursor on --camera zoom --config demos/rra-tracker.config.json
plaintake verify demos/out/rra-tracker
node demos/check-pauses.mjs demos/out/rra-tracker/output/rra-tracker.mp4
```

For short-lets, use `short-lets.demo.ts`, `short-lets.config.json` and `demos/out/short-lets`; for CBAM,
`cbam.demo.ts`, `cbam.config.json` and `demos/out/cbam`.

The warm take matters. If speech synthesis is slower than the time set aside for it, the first take has
pauses and comes out longer. The final take reads every clip from the cache.

The video is written to `demos/out/<name>/output/<name>.mp4`. `demos/out/` is git-ignored.

## Checks before handing a video over

- `plaintake verify <bundle>` must print `verify ok`.
- `node demos/check-pauses.mjs <mp4>` lists spans that are both silent and frozen for 1.1 s or more. The
  only one allowed is the branding card in the last 2.5 s; anything else exits 1.
- Length 60–90 s: `ffprobe -v error -show_entries format=duration -of csv=p=0 <mp4>`.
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
| £5.34 (key `5.34`) | `five pounds thirty four` | Otherwise "five point three four" |
| .ics (key `ics`) | `dot I C S` | |
| EPC, EICR | `E P C`, `E I C R` | |
| CBAM | `C BAM` | A bare "CBAM" comes out as one syllable, "kbam" |
| HMRC | `H M R C` | Otherwise "mrk" |
| Records | `reckerds` | The dictionary stresses the verb, "re-CORDS" |
| £50,000, £42,600, £19 (keys without £) | `fifty thousand pounds`, … | The £ sign is dropped otherwise |
| 1 March 2028 | `the first of March, twenty twenty eight` | Otherwise "one March" |
| 12-month | `twelve month` | |

PlainTake's `locale` must be `en-US`. The app's own dates still show in UK format because the app formats
them itself.
