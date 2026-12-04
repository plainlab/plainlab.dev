-- Launch: 14-day trial then a free allowance of 1 property, Polar subscriptions, password reset by
-- email, and licence/certificate reminder emails. Same tables as migrations/rra/0004_launch.sql, with
-- the account being the user (short-lets has no agencies).

-- The trial runs 14 days from this date (existing users: their sign-up date).
ALTER TABLE users ADD COLUMN trial_started_on TEXT;
UPDATE users SET trial_started_on = substr(created_at, 1, 10);
-- Reminder emails on (1) or off (0), and the random token in their unsubscribe link.
ALTER TABLE users ADD COLUMN reminders INTEGER NOT NULL DEFAULT 1 CHECK (reminders IN (0, 1));
ALTER TABLE users ADD COLUMN unsubscribe_token TEXT;
UPDATE users SET unsubscribe_token = lower(hex(randomblob(16)));
CREATE UNIQUE INDEX users_unsubscribe_token ON users (unsubscribe_token);

-- token_hash is the SHA-256 of the emailed token; one hour, single use.
CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,                 -- ms since epoch
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);
CREATE INDEX password_resets_user ON password_resets (user_id);

-- Emails sent per UTC day (Resend's daily quota resets at midnight UTC); capped = Resend said the quota is used.
CREATE TABLE mail_daily (
  day    TEXT PRIMARY KEY,
  sent   INTEGER NOT NULL DEFAULT 0,
  capped INTEGER NOT NULL DEFAULT 0
);

-- Polar subscriptions, written only by the signature-checked webhook. account_id = users.id.
CREATE TABLE subscriptions (
  id                   TEXT PRIMARY KEY,       -- Polar subscription id
  account_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id          TEXT NOT NULL,
  product_id           TEXT NOT NULL,
  status               TEXT NOT NULL,
  current_period_end   TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  modified_at          TEXT NOT NULL,          -- Polar's modified_at; older events are ignored
  updated_at           INTEGER NOT NULL
);
CREATE INDEX subscriptions_account ON subscriptions (account_id);

-- Webhook ids already handled (Polar retries; Standard Webhooks ids are stable across retries).
CREATE TABLE billing_events (
  webhook_id  TEXT PRIMARY KEY,
  type        TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

-- Reminders already sent (or being sent), so a repeated run never sends one twice.
CREATE TABLE reminder_log (
  key        TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  state      TEXT NOT NULL,                    -- pending | sent
  sent_at    INTEGER NOT NULL
);
