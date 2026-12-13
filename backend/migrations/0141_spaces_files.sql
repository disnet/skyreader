-- Saves' PDFs and EPUBs in the reader's private saved-space, unless the reader
-- turns it off (services/spaces/snapshots-sync.ts): each kept original becomes an
-- app.skyreader.archive.file record there, the file a blob on the reader's PDS.

-- The switch: on until the reader turns it off in Settings (Remove them).
ALTER TABLE user_settings ADD COLUMN space_files INTEGER NOT NULL DEFAULT 1;

-- What Skyreader wrote, both kinds of record, moves to spaces_archive_state, keyed by
-- collection too: a file record takes its save's rkey, which says nothing about
-- the snapshot rkeys beside it. SQLite can't change a primary key in place, so
-- it's a new table.
CREATE TABLE spaces_archive_state (
  user_did TEXT NOT NULL,
  collection TEXT NOT NULL,
  rkey TEXT NOT NULL,
  save_rkey TEXT NOT NULL,
  blob_cid TEXT NOT NULL,
  size INTEGER NOT NULL,
  record_cid TEXT,
  refused INTEGER NOT NULL DEFAULT 0,
  written_at INTEGER NOT NULL,
  PRIMARY KEY (user_did, collection, rkey)
);

INSERT INTO spaces_archive_state
  (user_did, collection, rkey, save_rkey, blob_cid, size, record_cid, refused, written_at)
SELECT user_did, 'app.skyreader.archive.snapshot', rkey, save_rkey, blob_cid, size, record_cid,
       refused, written_at
  FROM spaces_snapshot_state;

-- spaces_snapshot_state stays for now: the Worker that's live while this runs (or
-- one rolled back to) still reads it. Unused from here; a later migration drops it.
