-- What changed in each reader's library, for GET /api/library/sync
-- (services/library-sync.ts): one row per save, label key or collection, moved to
-- the end each time it changes. Kept by triggers, since a dozen files write these
-- tables; a write that forgets to stamp a time, or deletes a row, is noted too.
--
-- `seq` is given out as each write commits, so "after this seq" can't skip a change
-- the way a clock can. AUTOINCREMENT never gives one out twice.
CREATE TABLE library_changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    user_did TEXT NOT NULL,
    kind TEXT NOT NULL,           -- 'save' (rkey), 'label' (item key), 'collection' (id)
    key TEXT NOT NULL,
    UNIQUE(user_did, kind, key)
);
CREATE INDEX idx_library_changes_user ON library_changes(user_did, seq);

-- A label is found its save by any of the save's names.
CREATE INDEX idx_saved_articles_record_uri ON saved_articles(user_did, record_uri);
CREATE INDEX idx_saved_articles_url ON saved_articles(user_did, url);

-- Each trigger deletes, then inserts. Not INSERT OR REPLACE: an INSERT OR IGNORE that
-- fires a trigger makes every OR clause inside it IGNORE too, and the change is lost.
-- The rows a trigger writes count in D1's meta.changes: on these tables it says whether
-- a write did anything, not how many rows it changed.

CREATE TRIGGER library_save_added AFTER INSERT ON saved_articles
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'save' AND key = NEW.rkey;
  INSERT INTO library_changes (user_did, kind, key) VALUES (NEW.user_did, 'save', NEW.rkey);
END;

-- The columns a synced save shows, or is found by. The text itself (content) stamps
-- updated_at when it changes.
CREATE TRIGGER library_save_changed AFTER UPDATE OF
  record_uri, url, url_normalized, original_url, title, author, description, content_type, domain,
  image, word_count, published_at, saved_at, source, item_guid, updated_at, doi, saved_from_url,
  saved_from_title
ON saved_articles
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'save' AND key = NEW.rkey;
  INSERT INTO library_changes (user_did, kind, key) VALUES (NEW.user_did, 'save', NEW.rkey);
END;

-- Saving again in a backed library can give the row the new save's rkey: the old one is gone.
CREATE TRIGGER library_save_rekeyed AFTER UPDATE OF rkey ON saved_articles
WHEN NEW.rkey IS NOT OLD.rkey
BEGIN
  DELETE FROM library_changes WHERE user_did = OLD.user_did AND kind = 'save' AND key IN (OLD.rkey, NEW.rkey);
  INSERT INTO library_changes (user_did, kind, key)
    VALUES (OLD.user_did, 'save', OLD.rkey), (NEW.user_did, 'save', NEW.rkey);
END;

CREATE TRIGGER library_save_removed AFTER DELETE ON saved_articles
BEGIN
  DELETE FROM library_changes WHERE user_did = OLD.user_did AND kind = 'save' AND key = OLD.rkey;
  INSERT INTO library_changes (user_did, kind, key) VALUES (OLD.user_did, 'save', OLD.rkey);
END;

-- Not `read`, by far the most written label: a save doesn't show it. Keep the list in
-- step with SAVE_LABELS in services/library-sync.ts.
CREATE TRIGGER library_label_added AFTER INSERT ON item_labels_cache
WHEN NEW.label IN ('archived', 'kept', 'tagged', 'resurface', 'readings', 'readProgress', 'pdfPlace', 'highlights')
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'label' AND key = NEW.item_key;
  INSERT INTO library_changes (user_did, kind, key) VALUES (NEW.user_did, 'label', NEW.item_key);
END;

-- The time counts too: of a save's labels under several names, the newest wins.
CREATE TRIGGER library_label_changed AFTER UPDATE OF props, deleted_at, client_updated_at ON item_labels_cache
WHEN NEW.label IN ('archived', 'kept', 'tagged', 'resurface', 'readings', 'readProgress', 'pdfPlace', 'highlights')
  AND (NEW.props IS NOT OLD.props OR NEW.deleted_at IS NOT OLD.deleted_at
    OR NEW.client_updated_at IS NOT OLD.client_updated_at)
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'label' AND key = NEW.item_key;
  INSERT INTO library_changes (user_did, kind, key) VALUES (NEW.user_did, 'label', NEW.item_key);
END;

CREATE TRIGGER library_collection_added AFTER INSERT ON shelf_collections
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'collection' AND key = NEW.id;
  INSERT INTO library_changes (user_did, kind, key) VALUES (NEW.user_did, 'collection', NEW.id);
END;

-- Reordering a collection's saves stamps its updated_at, which stands for all of them
-- here: a trigger on each save's position would write the same row 2,000 times.
CREATE TRIGGER library_collection_changed AFTER UPDATE OF
  name, description, position, pinned, updated_at
ON shelf_collections
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'collection' AND key = NEW.id;
  INSERT INTO library_changes (user_did, kind, key) VALUES (NEW.user_did, 'collection', NEW.id);
END;

CREATE TRIGGER library_collection_removed AFTER DELETE ON shelf_collections
BEGIN
  DELETE FROM library_changes WHERE user_did = OLD.user_did AND kind = 'collection' AND key = OLD.id;
  INSERT INTO library_changes (user_did, kind, key) VALUES (OLD.user_did, 'collection', OLD.id);
END;

-- A save lists the collections it's in, and a collection its saves in order, so
-- joining or leaving changes both.
CREATE TRIGGER library_member_added AFTER INSERT ON shelf_collection_items
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did
    AND ((kind = 'save' AND key = NEW.saved_rkey) OR (kind = 'collection' AND key = NEW.collection_id));
  INSERT INTO library_changes (user_did, kind, key)
    VALUES (NEW.user_did, 'save', NEW.saved_rkey), (NEW.user_did, 'collection', NEW.collection_id);
END;

CREATE TRIGGER library_member_removed AFTER DELETE ON shelf_collection_items
BEGIN
  DELETE FROM library_changes WHERE user_did = OLD.user_did
    AND ((kind = 'save' AND key = OLD.saved_rkey) OR (kind = 'collection' AND key = OLD.collection_id));
  INSERT INTO library_changes (user_did, kind, key)
    VALUES (OLD.user_did, 'save', OLD.saved_rkey), (OLD.user_did, 'collection', OLD.collection_id);
END;

-- A save kept in a Semble or Margin collection takes its uri, a name for its labels, and
-- details it lacks from its card there.
CREATE TRIGGER library_card_added AFTER INSERT ON backed_collection_members
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'save' AND key IN (
    SELECT rkey FROM saved_articles WHERE user_did = NEW.user_did AND url_normalized = NEW.url_normalized);
  INSERT INTO library_changes (user_did, kind, key)
    SELECT user_did, 'save', rkey FROM saved_articles
     WHERE user_did = NEW.user_did AND url_normalized = NEW.url_normalized;
END;

CREATE TRIGGER library_card_changed AFTER UPDATE OF url, external_item_uri, metadata ON backed_collection_members
WHEN NEW.url IS NOT OLD.url OR NEW.external_item_uri IS NOT OLD.external_item_uri
  OR NEW.metadata IS NOT OLD.metadata
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'save' AND key IN (
    SELECT rkey FROM saved_articles WHERE user_did = NEW.user_did AND url_normalized = NEW.url_normalized);
  INSERT INTO library_changes (user_did, kind, key)
    SELECT user_did, 'save', rkey FROM saved_articles
     WHERE user_did = NEW.user_did AND url_normalized = NEW.url_normalized;
END;

CREATE TRIGGER library_card_removed AFTER DELETE ON backed_collection_members
BEGIN
  DELETE FROM library_changes WHERE user_did = OLD.user_did AND kind = 'save' AND key IN (
    SELECT rkey FROM saved_articles WHERE user_did = OLD.user_did AND url_normalized = OLD.url_normalized);
  INSERT INTO library_changes (user_did, kind, key)
    SELECT user_did, 'save', rkey FROM saved_articles
     WHERE user_did = OLD.user_did AND url_normalized = OLD.url_normalized;
END;
