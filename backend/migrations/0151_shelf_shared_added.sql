-- 1 when the reader put someone's collection on their Shelf (PUT /api/shelf/shared). Theirs
-- alone to know. A readAlong record in their own repo, which is public, puts one there too,
-- with or without a row here.
ALTER TABLE shelf_shared ADD COLUMN added INTEGER NOT NULL DEFAULT 0;
