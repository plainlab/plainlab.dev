-- PlainLab Short-lets: own database (shortlets_app), separate from the RRA app's accounts.
-- Every host-owned table carries user_id so each query can filter on the signed-in user.

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  -- "Tell me when the England register changes": a stored choice only. No email is sent yet.
  register_alerts INTEGER NOT NULL DEFAULT 0 CHECK (register_alerts IN (0, 1)),
  register_alerts_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);

-- Sign-in and sign-up rate limiting. Keys are SHA-256 hashes, never raw emails or IPs.
CREATE TABLE auth_attempts (
  key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX auth_attempts_key ON auth_attempts(key, ts);

-- The 32 Scottish councils (mygov.scot list) and, for the ones we have read, the council's own words.
CREATE TABLE scot_councils (
  name TEXT PRIMARY KEY,
  licensing_url TEXT NOT NULL,
  list_source_url TEXT NOT NULL,
  list_page_updated TEXT NOT NULL,
  list_checked_on TEXT NOT NULL,
  verified INTEGER NOT NULL CHECK (verified IN (0, 1)),
  checked_on TEXT,
  page_modified TEXT,
  renewal_url TEXT,
  fee_url TEXT,
  quotes_json TEXT,
  -- Index into quotes_json of the quote saying a renewal goes in before the licence expires, or NULL.
  submit_before_quote INTEGER,
  note TEXT,
  CHECK (verified = 0 OR (checked_on IS NOT NULL AND quotes_json IS NOT NULL))
);

CREATE TABLE properties (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  address1 TEXT NOT NULL,
  town TEXT,
  postcode TEXT NOT NULL,
  nation TEXT NOT NULL CHECK (nation IN ('england', 'scotland')),
  council TEXT,
  max_guests INTEGER NOT NULL CHECK (max_guests BETWEEN 1 AND 99),
  let_type TEXT CHECK (let_type IN ('home_letting', 'home_sharing', 'secondary_letting')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX properties_user ON properties(user_id);

-- One licence per Scottish property. Dates are exactly what the host typed; nothing is computed.
CREATE TABLE licences (
  property_id INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('licensed', 'renewal', 'temporary', 'exemption')),
  licence_number TEXT,
  issue_date TEXT,
  expiry_date TEXT,
  renewal_submitted_on TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX licences_user ON licences(user_id);

CREATE TABLE certificates (
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('gas', 'eicr', 'epc', 'fire', 'insurance')),
  due_date TEXT NOT NULL,
  note TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (property_id, kind)
);
CREATE INDEX certificates_user ON certificates(user_id);

-- England register changelog, newest first by noted_on. Quotes are word for word from GOV.UK.
CREATE TABLE register_updates (
  id INTEGER PRIMARY KEY,
  noted_on TEXT NOT NULL,
  said TEXT NOT NULL,
  quote TEXT NOT NULL,
  url TEXT NOT NULL,
  page_title TEXT NOT NULL,
  page_updated TEXT,
  checked_on TEXT NOT NULL
);
