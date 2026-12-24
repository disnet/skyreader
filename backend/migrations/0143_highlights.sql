-- Each highlight as a row of its own, with its own deletion and a time for each of
-- its fields (services/highlight-store.ts), so two devices that change one item's
-- highlights while offline don't undo each other.
--
-- The `highlights` row in item_labels_cache stays, as the list these rows make,
-- because search, export, the private space and apps opened before this read it.
-- Nothing is copied over here: an item's rows are made from its list the first
-- time a highlight on it changes.
CREATE TABLE IF NOT EXISTS highlights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_did TEXT NOT NULL,
    item_key TEXT NOT NULL,
    highlight_id TEXT NOT NULL,
    item_type TEXT NOT NULL,
    data TEXT NOT NULL,           -- the highlight, JSON ('{}' if it was deleted before it arrived)
    clocks TEXT NOT NULL,         -- JSON: field -> when the reader last set it (unix ms); '*' for the rest
    put_at INTEGER NOT NULL,      -- when it was made, or put back (unix ms)
    deleted_at INTEGER,           -- when it was removed (unix ms); NULL while it's there
    moved_to TEXT,                -- not removed: kept under this other key of the item now
    updated_at INTEGER NOT NULL,  -- when this row was written (unix seconds)
    UNIQUE(user_did, item_key, highlight_id),
    FOREIGN KEY (user_did) REFERENCES users(did) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_highlights_deleted ON highlights(updated_at) WHERE deleted_at IS NOT NULL;
