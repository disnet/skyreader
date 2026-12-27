-- How each site a reader follows stands on the phone app's Feeds page (services/sites.ts):
-- how much room it takes there, and which of its posts stay off it. Keyed by the
-- subscription's rkey, in a table of its own: subscription rows are replaced whole by some
-- writers, and an unfollow undone (the same rkey again) finds this as it was. Only
-- Skyreader has it; nothing here goes to the reader's PDS.
CREATE TABLE site_layouts (
  user_did TEXT NOT NULL,
  rkey TEXT NOT NULL,
  room INTEGER NOT NULL DEFAULT 2,  -- 0 off the page, 1 a line, 2 some, 3 lots
  rules TEXT,                       -- JSON array of {"title": words} or {"under": word count}
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (user_did, rkey)
);
