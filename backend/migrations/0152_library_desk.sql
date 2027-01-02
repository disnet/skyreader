-- A piece pinned to the Desk is a label, `desk`, on its save: { "place": n }, the lower the
-- further left. A synced save shows it, so a change to one is a change to the save: the two
-- label triggers of migration 0144 again, with it in their lists.
DROP TRIGGER library_label_added;
DROP TRIGGER library_label_changed;

-- Not `read`, by far the most written label: a save doesn't show it. Keep the list in
-- step with SAVE_LABELS in services/library-sync.ts.
CREATE TRIGGER library_label_added AFTER INSERT ON item_labels_cache
WHEN NEW.label IN ('archived', 'kept', 'tagged', 'desk', 'resurface', 'readings', 'readProgress', 'pdfPlace', 'highlights')
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'label' AND key = NEW.item_key;
  INSERT INTO library_changes (user_did, kind, key) VALUES (NEW.user_did, 'label', NEW.item_key);
END;

-- The time counts too: of a save's labels under several names, the newest wins.
CREATE TRIGGER library_label_changed AFTER UPDATE OF props, deleted_at, client_updated_at ON item_labels_cache
WHEN NEW.label IN ('archived', 'kept', 'tagged', 'desk', 'resurface', 'readings', 'readProgress', 'pdfPlace', 'highlights')
  AND (NEW.props IS NOT OLD.props OR NEW.deleted_at IS NOT OLD.deleted_at
    OR NEW.client_updated_at IS NOT OLD.client_updated_at)
BEGIN
  DELETE FROM library_changes WHERE user_did = NEW.user_did AND kind = 'label' AND key = NEW.item_key;
  INSERT INTO library_changes (user_did, kind, key) VALUES (NEW.user_did, 'label', NEW.item_key);
END;
