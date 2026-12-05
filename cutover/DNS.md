# plainlab.dev DNS

Records checked on 2 December 2026 with public DNS and HTTP lookups only. Updated 3 December 2026 for the owner's
decision to serve experiments in folders on the root domain (plainlab.dev/rra/) from one Cloudflare Pages project.
Nothing has been changed in DNS.

## What is already there (keep it)

plainlab.dev's DNS is already hosted on **Cloudflare** (nameservers `kevin.ns.cloudflare.com` and
`vita.ns.cloudflare.com`). So no nameserver move is needed: every change below is made in the
Cloudflare dashboard (plainlab.dev → DNS → Records), not at the registrar.

| Type  | Host (name)        | Value                                                   | Used by                                  |
|-------|--------------------|---------------------------------------------------------|------------------------------------------|
| A     | `@`                | `185.199.108.153`                                       | Live root site on GitHub Pages (repo `plainlab/plainlab.dev`) |
| A     | `@`                | `185.199.109.153`                                       | same                                     |
| A     | `@`                | `185.199.110.153`                                       | same                                     |
| A     | `@`                | `185.199.111.153`                                       | same                                     |
| A     | `postiz`           | `45.128.222.83`                                         | Self-hosted Postiz (social scheduling)   |
| MX    | `@`                | `10 mx01.mail.icloud.com`                               | Receiving mail (iCloud custom domain, e.g. hi@plainlab.dev) |
| MX    | `@`                | `10 mx02.mail.icloud.com`                               | same                                     |
| TXT   | `@`                | `v=spf1 include:icloud.com ~all`                        | SPF for sending through iCloud           |
| CNAME | `sig1._domainkey`  | `sig1.dkim.plainlab.dev.at.icloudmailadmin.com`         | DKIM for iCloud mail                     |
| TXT   | `@`                | `apple-domain=…`                                        | iCloud domain verification               |
| TXT   | `@`                | `google-site-verification=…`                            | Google verification                      |
| TXT   | `@`                | `tiktok-developers-site-verification=…`                 | TikTok verification                      |

The apex A records resolve to GitHub's addresses, so they are **DNS only** (grey cloud) today, which
is what GitHub Pages needs to issue its certificate. There is no `www`, no `rra`, no DMARC and no CAA
record yet. No `rra` record is needed any more: the RRA page is at `plainlab.dev/rra/`.

**Don't** replace the apex records outside the cutover below, or add the anti-spoofing records from the original brief
(`v=spf1 -all`, DMARC `p=reject`) as they stand. The first would take the live root site down. The
second would make iCloud mail sent from hi@plainlab.dev fail, because the owner already sends mail
from the domain. The staged plan below gets to the same protection safely.

## Hosting map (after the cutover)

| Host | Served by | Source | DNS record |
|------|-----------|--------|------------|
| `plainlab.dev` | **Cloudflare Pages project `plainlab-dev`** (free tier): root site at `/`, experiments in folders with their own Functions and D1 | `projects/plainlab` (`build.mjs`: `site/` + `../rra-tracker/landing` → `/rra/`) | apex CNAME to `plainlab-dev.pages.dev` created by the Pages custom domain (proxied); the 4 GitHub A records are removed |
| `plainlab.dev/rra/` | same project, Functions under `/rra/api/*`, D1 `rra_landing` (binding `RRA_DB`) | `projects/rra-tracker/landing` | none of its own |
| later `/short-lets/`, `/cbam/` | same project, one D1 database each | `projects/<app>/…`, one line in `build.mjs` | none |
| `www.plainlab.dev` | optional: second custom domain on `plainlab-dev`, or a redirect rule to the apex (#2 below) | n/a | CNAME (new, optional) |
| `postiz.plainlab.dev` | self-hosted Postiz (unchanged) | n/a | A (existing) |
| GitHub Pages | kept with its custom domain for about a week after the cutover as the rollback, then **retired for the apex**; the repo `plainlab/plainlab.dev` stays the root site's source | `projects/plainlab/site` | none after the cutover |

Why move the apex: the owner wants experiment and SEO pages in folders on the root domain, so they share its
authority and need no extra DNS. GitHub Pages can't run the forms' backend (Functions and D1) or set per-path
headers, so one Cloudflare Pages project serves the whole domain. The root pages are copied unchanged, so the
links from Mergram, GlowingFables, app store listings and OAuth consent screens to `/`, `/privacy/` and `/terms/`
keep working. DNS is already on Cloudflare, so no nameserver move is needed.

## Cutover DNS changes (owner only, in this order)

The full sequence, including creating the project, database and secrets, testing on `*.pages.dev` and purging the
test rows, is in `README.md` ("Cutover to Cloudflare Pages"). Do it before any link to plainlab.dev/rra/ is
published, at a low-traffic time, with the dashboard open on DNS → Records and on the Pages project's Custom domains.

1. **Pre-flight.** SSL/TLS → Edge Certificates: Universal SSL enabled and a certificate covering `plainlab.dev`
   listed as Active. The project is deployed and tested on `plainlab-dev.pages.dev`, and the test rows are purged.
2. **Attach `plainlab.dev` as a custom domain** on the Pages project with the 4 GitHub A records still in place.
   If Cloudflare replaces them itself, wait for **Active**. That it does so is **not verified**.
3. **If it refuses**, delete the 4 apex A records (`185.199.108.153`, `185.199.109.153`, `185.199.110.153`,
   `185.199.111.153`) and attach `plainlab.dev` again straight away. Cloudflare creates a proxied apex CNAME to
   `plainlab-dev.pages.dev` (flattened at the apex) and issues the certificate.
   **Risk window:** between deleting the A records and the custom domain becoming Active, plainlab.dev serves no
   site. `.dev` is HSTS-preloaded, so browsers show a hard error with no way past it. Expect a few minutes.
   Don't touch the MX, TXT, DKIM CNAME or `postiz` records.
4. Check `https://plainlab.dev/`, `/privacy/`, `/terms/`, `/rra/` in a browser and with `curl -sI`.
5. **Keep GitHub Pages and its custom domain for about a week** as the fast rollback, then remove the custom domain in
   repo Settings → Pages (or delete the `CNAME` file).

**Rollback** (fast only while GitHub Pages still has its custom domain):

1. Delete the apex record Cloudflare created for the custom domain (proxied CNAME `plainlab.dev` →
   `plainlab-dev.pages.dev`) **first**: a CNAME can't coexist with A records on the same name.
2. Remove `plainlab.dev` from the Pages project's Custom domains.
3. Re-add the 4 A records above on `@` as **DNS only** (grey cloud).
4. Check `https://plainlab.dev/`. If GitHub shows a certificate error, re-save the custom domain in the repo's
   Settings → Pages and wait for it to re-issue the certificate (minutes to an hour).

## Other records

TTL "Auto" is Cloudflare's default: 300 seconds for proxied records and for DNS-only records.

| # | Type  | Host (name) | Value | TTL  | Proxy | When / where the value comes from |
|---|-------|-------------|-------|------|-------|-----------------------------------|
| 1 | CNAME | `@`         | `plainlab-dev.pages.dev`, created by attaching the custom domain | Auto | **Proxied** | Cutover steps 2–3. Not added by hand. Delete it first when rolling back. |
| 2 | CNAME | `www`       | `plainlab-dev.pages.dev` | Auto | **Proxied** | Optional, after the cutover, so `www.plainlab.dev` works. Simplest: add `www.plainlab.dev` as a second custom domain on `plainlab-dev` (Cloudflare adds this record), then a free Redirect Rule (Rules → Redirect Rules) from `www.plainlab.dev/*` to `https://plainlab.dev/${1}`, 301, preserving the query string, so there's one canonical host. No longer `plainlab.github.io`. The value is the project's `*.pages.dev` hostname; Cloudflare adds a suffix if `plainlab-dev` is taken. |
| 3 | TXT   | `_dmarc`    | `v=DMARC1; p=none; sp=none; rua=mailto:{{DMARC_RUA}}; fo=1` | Auto | n/a | Stage 1 (now; independent of the cutover). `{{DMARC_RUA}}` is where aggregate reports go. Either use Cloudflare's free Email → DMARC Management, which creates this record with its own report address, or an alias such as `dmarc@plainlab.dev` set up in iCloud. Reports show who sends mail as plainlab.dev before anything is blocked. |

### Anti-spoofing: staged rollout instead of `-all` / `p=reject` straight away

1. **Stage 1 (now).** Add record 3 (`p=none`). Keep the SPF record as it is.
2. **After 2–4 weeks of reports.** Check that every legitimate sender passes DKIM or SPF *aligned* with
   plainlab.dev: iCloud (hi@plainlab.dev), plus anything else the reports reveal. Postiz on `postiz.plainlab.dev`
   may send sign-up or notification email; check what address it sends from. Then change:
   - `_dmarc` → `v=DMARC1; p=quarantine; sp=reject; rua=mailto:{{DMARC_RUA}}; fo=1`
   - SPF on `@` → `v=spf1 include:icloud.com -all` (keep the include; only `~all` becomes `-all`)
3. **A few weeks later, with clean reports.** `_dmarc` → `v=DMARC1; p=reject; sp=reject; rua=mailto:{{DMARC_RUA}}; fo=1`.

`sp=reject` protects subdomains that never send mail. With experiments now in folders there are few of them
(`www`, `postiz`, and any future app subdomains, e.g. a real product app later); the organisational DMARC record
covers them without per-host SPF records.

If the owner ever stops using the domain for mail altogether, the strict set from the brief applies:
`@` TXT `v=spf1 -all`, `_dmarc` TXT `v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s`, and delete the
iCloud MX/DKIM records (or replace the MX with a null MX `0 .`).

### Optional: CAA

Not needed. If you add one after the cutover, it must allow the CAs Cloudflare uses for Universal SSL and Pages
certificates, or certificates will fail to renew. `letsencrypt.org` for GitHub Pages is no longer needed once
GitHub Pages stops serving the apex (Cloudflare also uses Let's Encrypt among others). As I understand Cloudflare's
docs, when CAA records exist and Universal SSL is on, Cloudflare adds the CAA records for its own CAs automatically.
Check this in the dashboard after adding, because I haven't verified it. Adding none is the safe default.

### Optional: redirect the old `rra` subdomain

`rra.plainlab.dev` was planned but never created, and no link to it was published as far as we know. Only if a
link to it was ever shared: add `rra` as a proxied record (e.g. `AAAA` `100::`, Cloudflare's placeholder for
redirect-only hosts) and a free Redirect Rule from `rra.plainlab.dev/*` to `https://plainlab.dev/rra/${1}`, 301,
preserving the query string. Otherwise create nothing.

## Receiving mail

Mail to `@plainlab.dev` is already received by **iCloud Mail** (custom email domain): MX records
point to iCloud, and DKIM and SPF are set up for sending. I didn't test delivery. hi@plainlab.dev is
the public contact on the live site, and I suggest using it as `{{CONTACT_EMAIL}}` on the RRA page
too. For a separate `privacy@` or `dmarc@` address, add it as an alias under iCloud Settings → Custom
Email Domain. Don't enable Cloudflare Email Routing: it would replace the iCloud MX records and
break the current mailbox. Moving the website to Cloudflare Pages doesn't touch the mail records.

## .dev is HSTS-preloaded

Every `.dev` name is on the browsers' built-in HSTS preload list, so browsers only ever connect over
HTTPS. `http://` links are upgraded automatically and there is no plain-HTTP fallback. For the cutover:

- **HTTPS can't be skipped.** Check that Universal SSL is on for the zone (SSL/TLS → Edge Certificates) before
  starting. Cloudflare issues the Pages certificate for `plainlab.dev` when the custom domain is attached, usually
  within minutes. If the A records have to be deleted first (cutover step 3), the site is down with a hard browser
  error until the domain is Active: do it at a quiet time, before any link is published, and check right after.
- You can't test the new host over plain HTTP, so test on the `*.pages.dev` preview first.
- The site sends `Strict-Transport-Security: max-age=63072000; includeSubDomains` on every path, which `.dev`
  already enforces in browsers.
- Cookies, if any are ever added, should be `Secure`. The RRA page sets none.
