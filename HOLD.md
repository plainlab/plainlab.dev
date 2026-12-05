# UK experiments: ON HOLD (5 Dec 2026)

Owner decision: the RRA Register Tracker, Short-lets and CBAM Records are on hold. In the owner's words: "they don't look plausible to me, or at least easy to clone, keep the learning process for future experiments".

- No further fixes, QA, deploys or billing/mail/cloud setup for these three apps.
- This branch (`uk_experiments`) holds all the code: launch, demos-v2, sso, redesign, design-spec, rework-landing-pages, plus the cutover tooling in `cutover/`. Other branches are kept as they were. `master` is untouched.
- Reusable for the next experiment: SSO, Polar billing, Resend mail, launcher, plaintake demo flow, QA checklists, design system.
- Retro: `notes/2026-12-uk-experiments.md`.
- Next experiment starts only after an idea passes the `experiment-selection` gates (kill sheet, clone test, demand signal), with the owner signing off at each gate.
