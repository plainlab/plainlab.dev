-- RRA Register Tracker schema (D1 database rra_app). One shared login per agency for the MVP.
-- Every agency-owned table carries agency_id; the API filters on it in every query.

CREATE TABLE agencies (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  agency_id     INTEGER NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  email         TEXT NOT NULL UNIQUE,          -- lower-cased
  password_hash TEXT NOT NULL,                 -- pbkdf2-sha256$<iterations>$<salt>$<hash>
  created_at    TEXT NOT NULL
);

-- token_hash is the SHA-256 of the cookie token; the token itself is never stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agency_id  INTEGER NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,                 -- ms since epoch
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expires ON sessions (expires_at);

-- Sign-in failures and sign-ups for rate limiting: a hash of "ip|..." or "email|...", never the value.
CREATE TABLE auth_attempts (
  key TEXT NOT NULL,
  ts  INTEGER NOT NULL
);
CREATE INDEX auth_attempts_key_ts ON auth_attempts (key, ts);

-- GOV.UK "Regions of England and their local councils" (seeded by 0002_councils.sql).
CREATE TABLE councils (
  name       TEXT PRIMARY KEY,
  region     TEXT NOT NULL,
  note       TEXT,
  source_url TEXT NOT NULL,
  checked_on TEXT NOT NULL
);

CREATE TABLE landlords (
  id              INTEGER PRIMARY KEY,
  agency_id       INTEGER NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  email           TEXT NOT NULL,               -- lower-cased
  phone           TEXT,
  landlord_number TEXT,                        -- L-XXXX-XXXX
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (agency_id, email)
);

CREATE TABLE properties (
  id                  INTEGER PRIMARY KEY,
  agency_id           INTEGER NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  landlord_id         INTEGER NOT NULL REFERENCES landlords(id),
  address             TEXT NOT NULL,
  postcode            TEXT NOT NULL,
  council             TEXT NOT NULL REFERENCES councils(name),
  region              TEXT NOT NULL,           -- derived from council
  let_status          TEXT NOT NULL CHECK (let_status IN ('let', 'becoming_let', 'not_let')),
  status              TEXT NOT NULL DEFAULT 'not_started'
                      CHECK (status IN ('not_started', 'landlord_registered', 'agent_link_received', 'property_registered', 'record_complete')),
  registered_on       TEXT,                    -- YYYY-MM-DD
  record_completed_on TEXT,                    -- YYYY-MM-DD
  property_number     TEXT,                    -- P-XXXX-XXXX
  notes               TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX properties_agency ON properties (agency_id, landlord_id);

CREATE TABLE status_changes (
  id          INTEGER PRIMARY KEY,
  agency_id   INTEGER NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  changed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  changed_at  TEXT NOT NULL
);
CREATE INDEX status_changes_property ON status_changes (agency_id, property_id);
