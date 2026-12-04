-- One PlainLab account for every app on app.plainlab.dev (D1 database plainlab_accounts, binding
-- ACCOUNTS_DB). Each app keeps its own data in its own database, keyed by users.id from here.

-- A person. The email is the address they signed in with first (lower-cased); it's how a Google
-- sign-in and an email-code sign-in for the same verified address end up on one account.
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  created_at TEXT NOT NULL,
  last_sign_in_at TEXT
);

-- Ways to sign in to an account: ("google", Google's `sub`) or ("email", the address). The pair is
-- the key, never the email, because a Google account's email can change. "microsoft" is reserved.
CREATE TABLE identities (
  provider TEXT NOT NULL CHECK (provider IN ('google', 'email', 'microsoft')),
  subject TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_user ON identities (user_id);

-- Signed-in browsers. The cookie holds a random token; only its SHA-256 is stored here.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- An OpenID Connect sign-in in progress (10 minutes, used once). Keyed by SHA-256 of `state` and bound
-- to the browser that started it by SHA-256 of a random value in a short-lived cookie.
CREATE TABLE oidc_flows (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  next TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- The latest one-time sign-in code per email address: a salted SHA-256 of the six digits, never the code.
CREATE TABLE email_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Rate limits (keys are SHA-256 hashes; see src/shared/lockout.ts).
CREATE TABLE auth_attempts (
  key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX auth_attempts_key ON auth_attempts (key, ts);

-- Sign-in codes sent per UTC day (see sendWithBudget in src/shared/mail.ts).
CREATE TABLE mail_daily (
  day TEXT PRIMARY KEY,
  sent INTEGER NOT NULL DEFAULT 0,
  capped INTEGER NOT NULL DEFAULT 0
);
