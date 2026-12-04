-- For the UI: the email agents quote in chaser messages, and "Archive property" (a soft delete with Undo).
ALTER TABLE agencies ADD COLUMN chaser_email TEXT;
ALTER TABLE properties ADD COLUMN archived_at TEXT;
CREATE INDEX properties_agency_postcode ON properties (agency_id, postcode);
