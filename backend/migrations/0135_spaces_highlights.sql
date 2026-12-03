-- The private highlights space (docs/plans/SPACES_HIGHLIGHTS.md,
-- services/spaces/highlights-sync.ts): each highlight as an `at.margin.note`
-- in the reader's personal space, with Skyreader's own state in an
-- `app.skyreader.highlight.meta` sidecar under the same record key, kept in
-- step both ways by a paced pass per reader.

-- Per record key, what Skyreader and the space last agreed on, and what the
-- current pass's scan listed:
--   note_cid / meta_cid        the space records' CIDs when the two last agreed
--                              (NULL: never agreed);
--   d1_note_cid / d1_meta_cid  the CIDs of the records D1's highlight mapped to then;
--   seen_note_cid / seen_meta_cid  what this pass's scan listed (NULL: not listed);
--   refused_note_cid / refused_meta_cid  a record the PDS refused, not tried again
--                              until Skyreader's copy changes.
-- So a record whose CID moved from note_cid was edited elsewhere (pull it), a
-- highlight whose records moved from d1_* was edited here (put them), a listed
-- record with no agreement and no highlight was written elsewhere (import it),
-- an agreed record the scan didn't list was deleted elsewhere (delete the
-- highlight), and an agreed record whose highlight is gone was deleted here
-- (delete the records). `highlight_id` names the highlight the key belongs to.
CREATE TABLE IF NOT EXISTS spaces_highlight_state (
  user_did TEXT NOT NULL,
  rkey TEXT NOT NULL,
  highlight_id TEXT,
  note_cid TEXT,
  meta_cid TEXT,
  d1_note_cid TEXT,
  d1_meta_cid TEXT,
  seen_note_cid TEXT,
  seen_meta_cid TEXT,
  refused_note_cid TEXT,
  refused_meta_cid TEXT,
  PRIMARY KEY (user_did, rkey)
);

-- One row per reader whose highlights have been synced. The chain mechanics
-- are spaces_backfill_runs' (token + seq claim a hop; back off, then stall).
-- A pass is 'scan_notes' then 'scan_meta' (paging through each collection by
-- `list_cursor`), then 'reconcile' until a hop finds nothing left to do.
-- `scan_complete` is 0 when a listing stopped short, so nothing it didn't list
-- counts as deleted. `dirty` is set by a highlight write while a pass runs, and
-- starts another when it finishes. `synced_at` is when a pass last finished,
-- kept across passes: until one has, an agreed record the space lacks is put
-- back rather than its highlight deleted.
CREATE TABLE IF NOT EXISTS spaces_highlight_runs (
  user_did TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  phase TEXT NOT NULL DEFAULT 'scan_notes',
  list_cursor TEXT,
  scan_complete INTEGER NOT NULL DEFAULT 1,
  dirty INTEGER NOT NULL DEFAULT 0,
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
