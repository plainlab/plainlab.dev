-- One sign-in code per (email, requesting network) instead of one per email (QA 2026-12-04 M1).
-- A stranger asking for a code for someone else's address no longer replaces that person's code,
-- and wrong guesses are limited per (email, network) in auth_attempts rather than counted on the
-- code, so they can't use it up either. Codes live 10 minutes, so dropping the old table loses
-- nothing that matters: anyone mid-sign-in asks for a new code.
DROP TABLE email_codes;

-- requester_hash is SHA-256 of the email and the network address that asked, so no IP is stored.
CREATE TABLE email_codes (
  email TEXT NOT NULL,
  requester_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (email, requester_hash)
);
CREATE INDEX email_codes_expiry ON email_codes (expires_at);
