-- One row per (project, email). Per-project counts: SELECT project, COUNT(*) FROM waitlist GROUP BY project.
CREATE TABLE waitlist (
  id            INTEGER PRIMARY KEY,
  project       TEXT NOT NULL,
  email         TEXT NOT NULL,
  name          TEXT,
  company       TEXT,
  detail        TEXT,
  consent_at    TEXT NOT NULL,              -- when the consent box was ticked (ISO 8601, UTC)
  referrer_host TEXT,
  utm_source    TEXT,
  utm_medium    TEXT,
  utm_campaign  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (project, email)
);

-- Short-lived rate-limit hits: a hash of the IP (never the IP itself) and a timestamp. Rows older
-- than an hour are deleted on each submission.
CREATE TABLE rate_hits (
  key TEXT NOT NULL,
  ts  INTEGER NOT NULL
);
CREATE INDEX rate_hits_key_ts ON rate_hits (key, ts);
