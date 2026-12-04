-- Whether the reader has answered the one-time "private backups" dialog (Allow or
-- Not now), on any device, so it's asked once per account rather than per browser.
-- NULL until they answer.
ALTER TABLE users ADD COLUMN spaces_intro_dismissed INTEGER;
