-- atproto Spaces spike (docs/plans/SPACES_SAVES_SPIKE.md): bringing a reader's
-- whole Saved list into their personal saved-space, and keeping it there, as a
-- queued job paced to their PDS's write budget (services/spaces/backfill.ts).
-- Nothing writes these tables unless SPACES_SAVES_ENABLED is set, which it is
-- only in .dev.vars.

-- What Skyreader and the space last agreed on, per save: a row means the two
-- held the same save, `cid` the space record's CID then, and `d1_cid` the CID of
-- the record D1's row maps to then. The space is the source of truth (another
-- app may write saves there), so this is how a pass tells the cases apart:
--   a record whose `cid` moved was edited elsewhere (pull it into D1);
--   a save whose `d1_cid` moved was edited here (put it);
--   a record with no row and no save was written elsewhere (import it);
--   a row whose save is gone was deleted here (delete the record);
--   a row whose record is gone was deleted elsewhere (delete the save).
-- `seen_at` is when a scan last listed the record, or Skyreader last wrote it:
-- a row a whole scan didn't see is the last case.
CREATE TABLE IF NOT EXISTS spaces_mirror_state (
  user_did TEXT NOT NULL,
  rkey TEXT NOT NULL,
  cid TEXT NOT NULL,
  d1_cid TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (user_did, rkey)
);

-- One row per reader whose space has been backfilled. `token` names the live
-- chain of jobs and `seq` its next hop, as in backing_copy_runs: a hop claims
-- the row by bumping seq, so a replaced chain's job, or a second delivery,
-- stops. A pass is three phases: 'scan' pages through the space
-- (`list_cursor`), importing other apps' saves and edits into D1 and deleting
-- records whose save was deleted here; 'settle' deletes the saves whose record
-- a whole scan didn't find; 'write' walks saved_articles by id (`after_id`) and
-- puts every save the space doesn't have or that changed here. `finished_at`
-- is set when the pass ends, and the row kept, so a reader is backfilled once
-- rather than on every save. `synced_at` is when a pass last finished, and is
-- kept across passes: until one has, Skyreader doesn't know which records it
-- wrote, so nothing the space lacks is deleted from D1 (it's put back).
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
  imported INTEGER NOT NULL DEFAULT 0,
  pulled INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  synced_at INTEGER,
  finished_at INTEGER,
  last_error TEXT
);
