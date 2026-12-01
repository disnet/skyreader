-- "New since your last visit" in Feeds, shared across a reader's devices: when they
-- last looked at Feeds and where the current visit's line goes (both unix ms).
-- The client keeps the fresher copy; a write only lands when it's newer.
ALTER TABLE users ADD COLUMN feeds_last_seen INTEGER;
ALTER TABLE users ADD COLUMN feeds_visit_marker INTEGER;
