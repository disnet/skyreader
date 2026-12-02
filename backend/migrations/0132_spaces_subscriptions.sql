-- The private subscriptions space (services/spaces/subscription-store.ts): for a
-- reader with Atmospheric sync off, their feed list is kept, two ways, in a
-- personal atproto space on their PDS, readable only by them and apps they allow.

-- Which space records Skyreader and the space last agreed on. The space is the
-- source of truth alongside D1 (another app may edit the list there), so a sync
-- tells the two kinds of absence apart with it:
--   a record in the space, no feed here, and a row: removed here (delete the record);
--   a record in the space, no feed here, no row: added elsewhere (bring it in);
--   a feed here, no record, and a row: removed elsewhere (remove the feed);
--   a feed here, no record, no row: not backed up yet (write it).
CREATE TABLE IF NOT EXISTS spaces_subscription_state (
  user_did TEXT NOT NULL,
  rkey TEXT NOT NULL,
  PRIMARY KEY (user_did, rkey)
);

-- One row per reader: when a sync last ran against their subscriptions space, so
-- the background sync runs at most every few minutes, and what came of it, for
-- the Settings line. `status` is 'available' or why the space isn't
-- (SavedSpaceStatus in services/spaces/mirror.ts).
CREATE TABLE IF NOT EXISTS spaces_subscription_runs (
  user_did TEXT PRIMARY KEY,
  last_run_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  last_success_at INTEGER
);
