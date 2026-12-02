# drafts/standalone-root (reference only, not deployed)

A minimal standalone plainlab.dev root site (intro, products, /privacy, /terms) written before we
found that plainlab.dev already serves a live site from `plainlab/plainlab.dev` (see ../site).

It isn't used. It is kept for two reasons:

- `privacy/index.html` is the full UK GDPR notice the RRA section in `../site/privacy/` was condensed from.
- It is the fallback if the owner ever wants to replace the current root site. In that case, deploy it
  on GitHub Pages (same as today) or as a Cloudflare Pages project on the existing zone. Remove the
  `noindex` meta and the draft banners and fill `{{LEGAL_ENTITY}}`, `{{CONTACT_EMAIL}}` and `{{ADDRESS}}` first.
