-- Article text in the reader's private saved-space (services/spaces/snapshots-sync.ts):
-- each snapshot the space keeps is an app.skyreader.archive.snapshot record there,
-- its body a text/html blob on the reader's PDS.

-- What Skyreader wrote: one row per record, with the blob its body is and the
-- blob's size, which is how Settings can say how much Skyreader keeps on the
-- reader's PDS (a PDS reports no storage figures). `refused` marks one the PDS
-- turned down (or whose body was gone) during the current pass, so the pass
-- moves on; the next pass tries it again.
CREATE TABLE IF NOT EXISTS spaces_snapshot_state (
  user_did TEXT NOT NULL,
  rkey TEXT NOT NULL,
  save_rkey TEXT NOT NULL,
  blob_cid TEXT NOT NULL,
  size INTEGER NOT NULL,
  record_cid TEXT,
  refused INTEGER NOT NULL DEFAULT 0,
  written_at INTEGER NOT NULL,
  PRIMARY KEY (user_did, rkey)
);

-- One pass per reader, as a chain of queued hops (token names the chain, seq the hop).
CREATE TABLE IF NOT EXISTS spaces_snapshot_runs (
  user_did TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  dirty INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER NOT NULL,
  claimed_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  stalled INTEGER NOT NULL DEFAULT 0,
  written INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  synced_at INTEGER,
  last_error TEXT,
  -- The reader's PDS's largest blob, from describeServer at the last hop.
  blob_limit INTEGER
);

CREATE INDEX IF NOT EXISTS idx_spaces_snapshot_runs_next
  ON spaces_snapshot_runs (finished_at, stalled, next_run_at);
