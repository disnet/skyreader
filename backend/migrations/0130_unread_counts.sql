-- Whether the reader sees unread counts: the sidebar's total, each source's and
-- channel's number, the tab title's. A reader who saves first and follows a few
-- sites to see what's new doesn't want an inbox's tally, so a new account starts
-- with them off. Every account from before this keeps them, as it had them.
--
-- On users rather than user_settings: every account has a users row, and a new
-- one gets the column's default, so "new" needs no date to compare against.
ALTER TABLE users ADD COLUMN unread_counts INTEGER NOT NULL DEFAULT 0;
-- Only accounts that signed in: a users row can also be someone the firehose
-- saw (registered_at NULL, migration 0029), who is new when they first sign in.
UPDATE users SET unread_counts = 1 WHERE registered_at IS NOT NULL;
