# plainlab.dev DNS

Checked on 2 December 2026 with public DNS and HTTP lookups only. Nothing has been changed.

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
record yet.

**Don't** replace the apex records or add the anti-spoofing records from the original brief
(`v=spf1 -all`, DMARC `p=reject`) as they stand. The first would take the live root site down. The
second would make iCloud mail sent from hi@plainlab.dev fail, because the owner already sends mail
from the domain. The staged plan below gets to the same protection safely.

## Records to add

TTL "Auto" is Cloudflare's default: 300 seconds for proxied records and for DNS-only records.

| # | Type  | Host (name) | Value | TTL  | Proxy | When / where the value comes from |
|---|-------|-------------|-------|------|-------|-----------------------------------|
| 1 | CNAME | `rra`       | `{{PAGES_SUBDOMAIN}}.pages.dev` (expected `rra-tracker-landing.pages.dev`) | Auto | **Proxied** (orange) | Created for you in step 4 of the RRA deploy (`projects/rra-tracker/landing/README.md`): Workers & Pages → rra-tracker-landing → Custom domains → Set up a custom domain → `rra.plainlab.dev`. Because the zone is on the same Cloudflare account, Cloudflare adds this record and the certificate itself. The value is the project's `*.pages.dev` hostname, shown after `wrangler pages project create`; Cloudflare adds a suffix if `rra-tracker-landing` is taken. Add it by hand only if the dashboard asks you to. |
| 2 | CNAME | `www`       | `plainlab.github.io` | Auto | **DNS only** (grey) | Optional, but recommended so `www.plainlab.dev` works. GitHub Pages then redirects www to the apex and issues the certificate itself. It must stay grey or GitHub can't issue it. After adding it, check repo Settings → Pages shows the custom domain `plainlab.dev` as verified and tick "Enforce HTTPS". |
| 3 | TXT   | `_dmarc`    | `v=DMARC1; p=none; sp=none; rua=mailto:{{DMARC_RUA}}; fo=1` | Auto | n/a | Stage 1 (now). `{{DMARC_RUA}}` is where aggregate reports go. Either use Cloudflare's free Email → DMARC Management, which creates this record with its own report address, or use an alias such as `dmarc@plainlab.dev` set up in iCloud. Reports show who sends mail as plainlab.dev before anything is blocked. |

### Anti-spoofing: staged rollout instead of `-all` / `p=reject` straight away

1. **Stage 1 (now).** Add record 3 (`p=none`). Keep the SPF record as it is.
2. **After 2–4 weeks of reports.** Check that every legitimate sender passes DKIM or SPF *aligned* with
   plainlab.dev: iCloud (hi@plainlab.dev), plus anything else the reports reveal. Postiz on `postiz.plainlab.dev`
   may send sign-up or notification email; check what address it sends from. Then change:
   - `_dmarc` → `v=DMARC1; p=quarantine; sp=reject; rua=mailto:{{DMARC_RUA}}; fo=1`
   - SPF on `@` → `v=spf1 include:icloud.com -all` (keep the include; only `~all` becomes `-all`)
3. **A few weeks later, with clean reports.** `_dmarc` → `v=DMARC1; p=reject; sp=reject; rua=mailto:{{DMARC_RUA}}; fo=1`.

`sp=reject` is what protects `rra.plainlab.dev` and other subdomains that never send mail. `rra` is
a CNAME, so it can't also carry its own SPF TXT record; DNS doesn't allow other records beside a
CNAME. The organisational DMARC record covers it instead.

If the owner ever stops using the domain for mail altogether, the strict set from the brief applies:
`@` TXT `v=spf1 -all`, `_dmarc` TXT `v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s`, and delete the
iCloud MX/DKIM records (or replace the MX with a null MX `0 .`).

### Optional: CAA

Not needed. If you add one, allow every CA in use, or certificates will fail to renew:
`@` CAA `0 issue "letsencrypt.org"` (GitHub Pages). As I understand Cloudflare's docs, when CAA
records exist and Universal SSL is on, Cloudflare adds the CAA records for its own CAs automatically.
Check this in the dashboard after adding, because I haven't verified it.

## Receiving mail

Mail to `@plainlab.dev` is already received by **iCloud Mail** (custom email domain): MX records
point to iCloud, and DKIM and SPF are set up for sending. I didn't test delivery. hi@plainlab.dev is
the public contact on the live site, and I suggest using it as `{{CONTACT_EMAIL}}` on the RRA page
too. For a separate `privacy@` or `dmarc@` address, add it as an alias under iCloud Settings → Custom
Email Domain. Don't enable Cloudflare Email Routing: it would replace the iCloud MX records and
break the current mailbox.

## .dev is HSTS-preloaded

Every `.dev` name is on the browsers' built-in HSTS preload list, so browsers only ever connect over
HTTPS. `http://` links are upgraded automatically and there is no plain-HTTP fallback. In practice:

- A host doesn't work at all until its certificate is issued. Cloudflare Pages issues it when the
  custom domain is added, usually within minutes. GitHub Pages issues it after the DNS check passes.
- You can't test a new host over plain HTTP, for example while waiting for a certificate.
- Cookies, if any are ever added, should be `Secure`. The RRA page sets none.

## Hosting map (one site per host)

| Host               | Host type                                     | Source                                           | DNS record          |
|--------------------|-----------------------------------------------|--------------------------------------------------|---------------------|
| `plainlab.dev`     | GitHub Pages (unchanged)                      | repo `plainlab/plainlab.dev` → `projects/plainlab/site` | 4 × A (existing)    |
| `www.plainlab.dev` | GitHub Pages redirect to apex                 | same repo                                        | CNAME (new, #2)     |
| `rra.plainlab.dev` | Cloudflare Pages + Functions + D1, free tier  | `projects/rra-tracker/landing`                   | CNAME (new, #1)     |
| future `<app>.plainlab.dev` | its own Cloudflare Pages project     | `projects/<app>/…`                               | CNAME via Pages custom domain |

Why keep the root on GitHub Pages: plainlab.dev already runs there with live product pages, privacy
and terms. Mergram and GlowingFables link to them, and probably app store listings and Google OAuth
consent screens too. Moving it would risk breaking those links for no gain; the RRA tracker needs
nothing from the root host except the shared /privacy and /terms pages, which the `rra-tracker`
branch in `projects/plainlab/site` adds. None of this needs a nameserver move: DNS is already on
Cloudflare, so Cloudflare Pages subdomains (which need a Cloudflare zone or a plain CNAME) and the
GitHub Pages apex sit side by side in one zone.
