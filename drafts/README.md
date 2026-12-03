# drafts/standalone-root (reference only, not deployed)

A minimal standalone plainlab.dev root site (intro, products, /privacy, /terms) written before we
found that plainlab.dev already serves a live site from `plainlab/plainlab.dev` (see ../site).

It isn't used. It is kept for two reasons:

- `privacy/index.html` is the full UK GDPR notice the RRA section in `../site/privacy/` was condensed from.
- It is the fallback if the owner ever wants to replace the current root site. In that case, use it as
  `../site` and deploy through `projects/plainlab` (see the note below). Remove the
  `noindex` meta and the draft banners and fill `{{LEGAL_ENTITY}}`, `{{CONTACT_EMAIL}}` and `{{ADDRESS}}` first.

Updated 3 December 2026: RRA Tracker links and mentions now point to `plainlab.dev/rra` (`/rra/`) instead of the
planned `rra.plainlab.dev`, matching the decision to serve experiments in folders on the root domain. The `/rra/`
links only resolve on the combined build in `projects/plainlab`.
