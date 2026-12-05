# PlainLab (plainlab.dev)

PlainLab is the studio brand. Since 3 December 2026 (owner decision) experiment landing pages and SEO pages live
**in folders on the root domain**: `plainlab.dev/rra/` first, later `/short-lets/` and `/cbam/`. The whole domain
is meant to be served by **one Cloudflare Pages project, `plainlab-dev`, on the free tier**: the existing root
site unchanged at `/`, each experiment in its folder, with its own Pages Functions and its own D1 database.

**Status: built and tested locally only.** Nothing is deployed. plainlab.dev still runs on GitHub Pages until
the owner does the cutover below.

| Path | What it is |
|------|------------|
| `site/` | Local clone of the live root site, GitHub repo `plainlab/plainlab.dev` (static HTML, gitignored here, its own repo). Branch `rra-tracker` adds the RRA Tracker product card (linking to `/rra/`), an RRA section in `/privacy/` (#rra-tracker) and a draft pilot section in `/terms/` (#rra-tracker). **Not pushed**: the push URL is deliberately `no-push-until-owner-approves`. |
| `build.mjs` | Assembles `dist/`: `site/` copied unchanged, `static/` extras, each experiment under `dist/<path>/`, its functions under `functions/<path>/`, plus `sitemap.xml` and `robots.txt`. |
| `static/` | Site-wide files the root repo doesn't have: `_headers` (HSTS and security headers for every path) and `404.html`. |
| `wrangler.toml` | The `plainlab-dev` Pages project: one D1 binding per experiment (`RRA_DB` → `rra_landing`), vars (`ALLOWED_ORIGINS=https://plainlab.dev`, rate limits). |
| `dist/`, `functions/` | Build output (gitignored). Never edit `functions/`: it is regenerated from each experiment's own `functions/`. |
| `DNS.md` | Current DNS records, the cutover DNS changes, DMARC plan, mail and HSTS notes. |
| `drafts/` | A standalone root site written before the live one was found. Reference only, see `drafts/README.md`. |

## How the build fits together

```
site/  (root repo, unchanged)                      ─┐
static/_headers, static/404.html                    ├─> dist/          (static, served by Pages)
../rra-tracker/landing/site/   (npm run build)     ─┘     dist/rra/
../rra-tracker/landing/functions/                   ──> functions/rra/ (/rra/api/pilot, /rra/api/checklist, ...)
```

Rules the build enforces, so one experiment can't break the root or another experiment:

- No experiment file may overwrite a root file; the experiment's folder name can't collide with one in `site/`.
- An experiment's `_headers` and `_redirects` rules must all be under `/<path>/`; they are appended to the root files.
  (Pages joins values when two rules set the same header, so the root `_headers` sets no CSP; each experiment
  sets its own strict CSP for `/<path>/*`. Root pages keep Google Fonts.)
- `robots.txt`, `sitemap.xml`, `_routes.json` and `_worker.js` come only from this build.
- Root-absolute links in an experiment's pages must stay inside `/<path>/` or go to `/`, `/privacy/`, `/terms/`
  or a root `*.svg`.
- A top-level `404.html` must exist (without one Pages answers unknown URLs with the home page).

## Add an experiment

1. Give the experiment a project folder with `npm run build` writing `site/`, every URL written as `/<path>/...`
   (see `projects/rra-tracker/landing` for the pattern, including `functions/_lib/base.ts`).
2. Add one line to `EXPERIMENTS` in `build.mjs`, e.g. `{ path: "short-lets", dir: "../short-lets/landing" }`.
3. If it has Functions with data: add its own `[[d1_databases]]` block in `wrangler.toml` (binding `SHORT_LETS_DB`,
   database `short_lets_landing`, its `migrations_dir`) and `db:migrate:*` scripts in `package.json` for it.
   The owner creates the database (`wrangler d1 create …`) before its first deploy.

## Setup and run

Node.js 20+.

```sh
cd projects/plainlab
npm install                       # wrangler
cp .dev.vars.example .dev.vars    # local-only secrets (HASH_SALT, STATS_TOKEN); gitignored
(cd ../rra-tracker/landing && npm install)

npm run build                     # dist/ and functions/ (builds each experiment first)
npm run dev                       # build + local D1 migrations + http://127.0.0.1:8788 (Ctrl+C to stop)
npm run smoke                     # end-to-end checks on / /privacy/ /terms/ and /rra/; stops its own server
```

`node build.mjs --skip-experiment-build` reuses each experiment's existing `site/`.

## Before publishing the root-site changes

1. Fill the placeholders in `site/privacy/index.html` and `site/terms/index.html`:
   `{{LEGAL_ENTITY}}`, `{{ADDRESS}}` (the UK GDPR controller for RRA Tracker) and `{{PUBLISH_DATE}}`
   (both pages' "Last updated" line).
2. Have the RRA sections reviewed: privacy by a UK data protection adviser; terms by a lawyer.
   The terms section is marked "Draft, not reviewed by a lawyer"; remove that line after review.
3. Confirm the retention periods (pilot: 12 months after the test; checklist email: ≤ 24 months;
   visit stats: 24 months; rate-limit codes: 10 minutes).
4. Fill the RRA page's own placeholders (`projects/rra-tracker/landing/README.md`).

## Cutover to Cloudflare Pages (owner only, after approval; free tier, nothing to buy)

Do the steps in this order. Until step 8 the live site stays on GitHub Pages and nothing changes for visitors.
Do the whole cutover **before any link to plainlab.dev/rra/ is published**, at a low-traffic time, with the
Cloudflare dashboard open on both DNS → Records and Workers & Pages → plainlab-dev → Custom domains.

**Risk window, stated plainly.** `.dev` is HSTS-preloaded: browsers only use HTTPS and show a hard error with no
click-through if the certificate is missing or wrong. Whether Cloudflare's custom-domain flow can replace the
existing GitHub A records in one go is **not verified**. If it can't, the fallback in step 8 (delete the A records,
then attach) leaves plainlab.dev with no working site for a few minutes, until the Pages domain shows Active.
Step 1 confirms the zone's certificate is ready first; the rollback below gets back to GitHub Pages.

```sh
cd projects/plainlab

# 1. Pre-flight: sign in to the Cloudflare account that holds the plainlab.dev zone, then in the dashboard check
#    SSL/TLS → Edge Certificates: Universal SSL enabled and a certificate covering plainlab.dev listed as Active.
npx wrangler login

# 2. The RRA database: paste the printed database_id into wrangler.toml (RRA_DB block), then apply the schema
#    (all files in ../rra-tracker/landing/migrations, including 0002_utm_content.sql)
npx wrangler d1 create rra_landing
npm run db:migrate:remote

# 3. The Pages project
npx wrangler pages project create plainlab-dev --production-branch main

# 4. Secrets (prompted for the values; use new random ones, not the local .dev.vars values)
openssl rand -hex 32 | npx wrangler pages secret put HASH_SALT --project-name plainlab-dev
openssl rand -hex 24   # keep this one somewhere safe for `npm run stats`, then:
npx wrangler pages secret put STATS_TOKEN --project-name plainlab-dev

# 5. Deploy, then check on https://plainlab-dev.pages.dev (the *.pages.dev copies send X-Robots-Tag: noindex)
npm run deploy
```

6. **Test on `https://plainlab-dev.pages.dev`**: `/`, `/privacy/`, `/terms/`, `/rra/`, both RRA forms, the PDF, and
   `STATS_TOKEN=… npm run stats -- --url https://plainlab-dev.pages.dev` (from the landing folder).
   These tests write to the **production** database (the deploy is the production branch, so it uses `RRA_DB`).
7. **Purge the test rows** before the domain goes live, so launch stats start at zero:

   ```sh
   npx wrangler d1 execute rra_landing --remote --command \
     "DELETE FROM pilot_signups; DELETE FROM checklist_requests; DELETE FROM events; DELETE FROM rate_hits;"
   npx wrangler d1 execute rra_landing --remote --command \
     "SELECT (SELECT COUNT(*) FROM pilot_signups) p, (SELECT COUNT(*) FROM checklist_requests) c, (SELECT COUNT(*) FROM events) e"
   ```

   Expect `0 0 0`. Don't run the DELETE after the launch: it wipes real sign-ups.
8. **Switch the apex** (the risk window). Workers & Pages → plainlab-dev → Custom domains → Set up a custom domain →
   `plainlab.dev`, with the 4 GitHub A records still in place.
   - If Cloudflare accepts it and replaces the A records itself: wait for the domain to show **Active**.
   - If it refuses because records exist: in DNS → Records delete the 4 A records on `@` (185.199.108–111.153),
     go straight back and attach `plainlab.dev`, and wait for **Active**. Expect a few minutes of downtime here.
   - Don't touch the MX, TXT, DKIM CNAME or `postiz` records.
9. **Check** `https://plainlab.dev/`, `/privacy/`, `/terms/`, `/rra/` in a private window, and
   `curl -sI https://plainlab.dev/rra/` (expect `content-security-policy` and `strict-transport-security`).
   If any of them fails and can't be fixed in a few minutes, roll back.
10. **About a week later**, once plainlab.dev has run cleanly on Cloudflare: retire GitHub Pages for the apex. In repo
    `plainlab/plainlab.dev` → Settings → Pages, remove the custom domain (or delete the `CNAME` file) and optionally
    unpublish. Until then, leave GitHub Pages and its custom domain exactly as they are: that is the fast rollback.

Optional follow-ups are in `DNS.md`: `www`, DMARC stage 1, and a redirect for the old `rra` subdomain (only if a link
to it was ever shared).

### Rollback (back to GitHub Pages)

Only fast while GitHub Pages still has its custom domain (before step 10).

1. DNS → Records: **delete the apex record Cloudflare created** for the custom domain (a proxied CNAME `plainlab.dev`
   → `plainlab-dev.pages.dev`). It has to go first: a CNAME can't sit beside A records on the same name.
2. Workers & Pages → plainlab-dev → Custom domains: remove `plainlab.dev`.
3. Re-add the 4 A records on `@`, **DNS only** (grey cloud): `185.199.108.153`, `185.199.109.153`,
   `185.199.110.153`, `185.199.111.153`.
4. Check `https://plainlab.dev/` in a private window. GitHub still holds its certificate if the custom domain was never
   removed there; if it shows a certificate error, re-save the custom domain in the repo's Settings → Pages and wait
   for GitHub to re-issue it (minutes to an hour). The RRA page is offline until the next cutover attempt.

### HTTPS and HSTS

The site-wide `_headers` sets `Strict-Transport-Security: max-age=63072000; includeSubDomains` (no `preload`
directive; `.dev` is already preloaded as a TLD). `includeSubDomains` means every `*.plainlab.dev` host must serve
HTTPS, which `.dev` forces anyway.

## Keeping the root repo in sync

The live site's source stays in `plainlab/plainlab.dev`; `site/` is its clone and this build copies it as is.
Edit the root site there, commit in `site/`, and redeploy from here. Pushing the `rra-tracker` branch and merging it
keeps GitHub in sync but is optional now: after the cutover GitHub Pages no longer serves plainlab.dev.

```sh
cd projects/plainlab/site
git diff master..rra-tracker                    # review the root-site change
# owner only, after approval:
git remote set-url --push origin git@github.com:plainlab/plainlab.dev.git
git push -u origin rra-tracker
```
