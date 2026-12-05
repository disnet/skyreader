-- Saves taken out of Skyreader because another app deleted their record from the
-- reader's private space (services/spaces/backfill.ts, the settle phase). Kept
-- for 30 days so the reader can put one back: a listing cut short, or an app's
-- mistake, shouldn't cost them a save for good. The hourly cron deletes what's
-- older, with the files and snapshots the save kept (services/saved-trash.ts).
CREATE TABLE IF NOT EXISTS saved_trash (
  user_did TEXT NOT NULL,
  rkey TEXT NOT NULL,
  url TEXT,
  title TEXT,
  saved_at INTEGER,
  -- The saved_articles row, every column but id and content, as a JSON object.
  row_json TEXT NOT NULL,
  -- Its article text, apart: escaped into the JSON it could outgrow a row.
  content TEXT,
  -- Its places in Shelf collections: [{collection_id, position, added_at}].
  collections_json TEXT,
  trashed_at INTEGER NOT NULL,
  PRIMARY KEY (user_did, rkey)
);

CREATE INDEX IF NOT EXISTS idx_saved_trash_trashed ON saved_trash(trashed_at);
