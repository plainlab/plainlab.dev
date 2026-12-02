# PlainLab (plainlab.dev)

PlainLab is the studio brand; products live on their own subdomains (first: `rra.plainlab.dev`).

| Path        | What it is |
|-------------|------------|
| `site/`     | Local clone of the live root site, GitHub repo `plainlab/plainlab.dev` (GitHub Pages, static HTML). Branch `rra-tracker` adds the RRA Tracker product card and logo, an RRA Tracker section in `/privacy/` (#rra-tracker) and a draft pilot section in `/terms/` (#rra-tracker). **Not pushed.** The push URL is deliberately set to `no-push-until-owner-approves`. |
| `DNS.md`    | Current records, the records to add (rra, www, DMARC), mail and HSTS notes. |
| `drafts/`   | A standalone root site written before the live one was found. Reference/fallback only, see `drafts/README.md`. |

## Before publishing the root-site changes

1. Fill the placeholders in `site/privacy/index.html` and `site/terms/index.html`:
   `{{LEGAL_ENTITY}}`, `{{ADDRESS}}` (the UK GDPR controller for RRA Tracker) and `{{PUBLISH_DATE}}`
   (both pages' "Last updated" line).
2. Have the RRA sections reviewed: privacy by a UK data protection adviser; terms by a lawyer.
   The terms section is marked "Draft, not reviewed by a lawyer"; remove that line after review.
3. Confirm the retention periods (pilot: 12 months after the test; checklist email: ≤ 24 months;
   visit stats: 24 months; rate-limit codes: 10 minutes).

## Preview locally

```sh
cd projects/plainlab/site
python3 -m http.server 8080 --bind 127.0.0.1   # open http://127.0.0.1:8080, Ctrl+C to stop
git diff master..rra-tracker                    # review the change
```

## Deploy (owner only, after approval)

The root stays on GitHub Pages; nothing about its hosting changes.

```sh
cd projects/plainlab/site
git remote set-url --push origin git@github.com:plainlab/plainlab.dev.git
git push -u origin rra-tracker
gh pr create --repo plainlab/plainlab.dev --base master --head rra-tracker --title "Add RRA Tracker"
# merge the PR; GitHub Pages republishes plainlab.dev within a minute or two
```

Publish the root changes **before or together with** the RRA page: the RRA page's footer and forms link to
`https://plainlab.dev/privacy` and `/terms`, and the sign-up form asks people to confirm they've read that notice.

Then, in Cloudflare (DNS.md): optionally add `www`, and add the DMARC stage-1 record. The `rra` record is
created by the RRA deploy (see `projects/rra-tracker/landing/README.md`).
