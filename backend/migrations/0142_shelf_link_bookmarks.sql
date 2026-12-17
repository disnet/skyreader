-- Linked Shelf collections can also be linked to the reader's public bookmarks
-- with one tag (services/bookmark-tags.ts): link_provider 'bookmarks', and
-- link_uri `at://<did>/community.lexicon.bookmarks.bookmark#tag=<tag>`.
--
-- A bookmark is the membership record there, so leaving the collection takes the
-- tag off it, and deletes it only if Skyreader made it for this collection and no
-- other tag is left. This says which baseline rows Skyreader made.
ALTER TABLE shelf_link_members ADD COLUMN created_here INTEGER NOT NULL DEFAULT 0;
