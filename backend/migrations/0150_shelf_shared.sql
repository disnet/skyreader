-- Where a collection someone reads along with (POST /api/rooms/join) lies on their own
-- Shelf: its place among their collections, and whether it's pinned. That they read along
-- is the readAlong record in their own repo, not this: a row here only says where, and one
-- without a row goes last, pinned. Private to them.
CREATE TABLE shelf_shared (
  user_did TEXT NOT NULL,
  collection_uri TEXT NOT NULL,
  position INTEGER,                   -- on the same scale as shelf_collections.position; NULL is last
  pinned INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (user_did, collection_uri)
);
