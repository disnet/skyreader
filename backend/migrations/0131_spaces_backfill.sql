-- atproto Spaces spike (docs/plans/SPACES_SAVES_SPIKE.md): bringing a reader's
-- whole Saved list into their personal saved-space, and keeping it there, as a
-- queued job paced to their PDS's write budget (services/spaces/backfill.ts).
-- Nothing writes these tables unless SPACES_SAVES_ENABLED is set, which it is
-- only in .dev.vars.

-- What the space holds, as far as Skyreader knows: each mirrored save's record
-- CID. A backfill's scan rebuilds it from the space's own listing, and every
-- write keeps it current, so a pass writes only the saves whose record is
-- missing or out of date.
CREATE TABLE IF NOT EXISTS spaces_mirror_state (
  user_did TEXT NOT NULL,
  rkey TEXT NOT NULL,
  cid TEXT NOT NULL,
  PRIMARY KEY (user_did, rkey)
);

-- One row per reader whose space has been backfilled. `token` names the live
-- chain of jobs and `seq` its next hop, as in backing_copy_runs: a hop claims
-- the row by bumping seq, so a replaced chain's job, or a second delivery,
-- stops. A pass is two phases: 'scan' pages through the space (`list_cursor`),
-- recording what's there and deleting records whose save is gone; 'write'
-- walks saved_articles by id (`after_id`) and puts every record that's missing
-- or stale. `finished_at` is set when the pass ends, and the row kept, so a
-- reader is backfilled once rather than on every save.
CREATE TABLE IF NOT EXISTS spaces_backfill_runs (
  user_did TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  phase TEXT NOT NULL DEFAULT 'scan',
  list_cursor TEXT,
  after_id INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER NOT NULL,
  claimed_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  stalled INTEGER NOT NULL DEFAULT 0,
  written INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  last_error TEXT
);
