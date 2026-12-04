-- PlainLab CBAM Records (the vault): own database (cbam_app), separate from the other apps' accounts.
-- Accounts, sessions, rate limits, password resets, the mail budget, Polar subscriptions and the
-- reminder log follow the short-lets tables (migrations/short-lets/0001 and 0003). Every user-owned
-- table carries user_id so each query can filter on the signed-in user.

CREATE TABLE users (
  id                INTEGER PRIMARY KEY,
  email             TEXT NOT NULL UNIQUE,
  password_hash     TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  -- Every feature is free for 45 days from this date (vault sign-up).
  trial_started_on  TEXT NOT NULL,
  -- The 1st-of-the-month reminder email on (1) or off (0), and the random token in its unsubscribe link.
  reminders         INTEGER NOT NULL DEFAULT 1 CHECK (reminders IN (0, 1)),
  unsubscribe_token TEXT NOT NULL UNIQUE
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- Sign-in, sign-up and reset rate limiting. Keys are SHA-256 hashes, never raw emails or IPs.
CREATE TABLE auth_attempts (
  key TEXT NOT NULL,
  ts  INTEGER NOT NULL
);
CREATE INDEX auth_attempts_key ON auth_attempts (key, ts);

-- token_hash is the SHA-256 of the emailed token; one hour, single use.
CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);
CREATE INDEX password_resets_user ON password_resets (user_id);

-- Emails sent per UTC day; capped = Resend said the quota is used.
CREATE TABLE mail_daily (
  day    TEXT PRIMARY KEY,
  sent   INTEGER NOT NULL DEFAULT 0,
  capped INTEGER NOT NULL DEFAULT 0
);

-- Polar subscriptions, written only by the signature-checked webhook. account_id = users.id.
CREATE TABLE subscriptions (
  id                   TEXT PRIMARY KEY,
  account_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id          TEXT NOT NULL,
  product_id           TEXT NOT NULL,
  status               TEXT NOT NULL,
  current_period_end   TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  modified_at          TEXT NOT NULL,
  updated_at           INTEGER NOT NULL
);
CREATE INDEX subscriptions_account ON subscriptions (account_id);

CREATE TABLE billing_events (
  webhook_id  TEXT PRIMARY KEY,
  type        TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

-- Reminders already sent (or being sent): key cbam:<user>:<YYYY-MM>, so a month's email goes once.
CREATE TABLE reminder_log (
  key        TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  state      TEXT NOT NULL,
  sent_at    INTEGER NOT NULL
);

-- The import log: one row per import, the same fields as the calculator's log (src/cbam/logic.js Row).
CREATE TABLE import_rows (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,                     -- tax-point date, YYYY-MM-DD
  code        TEXT NOT NULL,                     -- commodity code, 8 to 10 digits
  description TEXT NOT NULL DEFAULT '',
  value_pence INTEGER NOT NULL CHECK (value_pence > 0),
  kg          REAL,
  origin      TEXT NOT NULL,                     -- 2-letter country code (or XI)
  procedure   TEXT NOT NULL CHECK (procedure IN ('normal', 'temporary_or_special')),
  notes       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX import_rows_user ON import_rows (user_id, date);

-- Saved checks: the audit trail. A snapshot of the result and of the rows it was worked out from, so
-- later log edits never change it. Rows are only ever inserted; updates are refused here as well as
-- in the API. They go only with the account (ON DELETE CASCADE).
CREATE TABLE check_records (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  saved_at       TEXT NOT NULL,                  -- ISO timestamp, set by the server
  as_of          TEXT NOT NULL,                  -- the date the check was run as of
  check_date     TEXT,                           -- the monthly check used (null before 2027)
  total_pence    INTEGER NOT NULL,
  reached        INTEGER NOT NULL CHECK (reached IN (0, 1)),
  first_reached  TEXT,                           -- the date the rolling total reached £50,000, if it did
  row_count      INTEGER NOT NULL,
  counting_count INTEGER NOT NULL,
  sentence       TEXT,                           -- the result sentence shown when it was saved
  goods_list_checked TEXT NOT NULL,              -- the date the HMRC goods list in use was copied
  rows_json      TEXT NOT NULL                   -- the log rows as they were
);
CREATE INDEX check_records_user ON check_records (user_id, id);
CREATE TRIGGER check_records_read_only BEFORE UPDATE ON check_records
BEGIN
  SELECT RAISE(ABORT, 'saved checks are read-only');
END;
