-- Sign-in moved to the shared PlainLab account (database plainlab_accounts, see migrations/accounts).
-- users.id here is now the account's id, set when the person presses "Start"; users.email is a copy
-- of the account email, kept for reminder emails. Passwords, sessions, reset links and sign-in rate
-- limits now live in the accounts database (and passwords are gone altogether).
DROP TABLE sessions;
DROP TABLE password_resets;
DROP TABLE auth_attempts;
ALTER TABLE users DROP COLUMN password_hash;
