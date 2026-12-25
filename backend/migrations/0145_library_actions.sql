-- Actions an app has sent that are done (POST /api/library/actions), by the id the app
-- gave each. A phone that never heard back sends one again: without this, an old "add
-- this tag" could undo what the reader did since on another device. Kept 90 days.
CREATE TABLE library_actions (
    user_did TEXT NOT NULL,
    id TEXT NOT NULL,
    done_at INTEGER NOT NULL,     -- unix seconds
    PRIMARY KEY (user_did, id)
) WITHOUT ROWID;
CREATE INDEX idx_library_actions_done ON library_actions(done_at);

-- Saving a page again in a backed library gives the save a new rkey. An app that was
-- offline still sends what the reader did to it under the old one.
CREATE TABLE saved_rekeys (
    user_did TEXT NOT NULL,
    old_rkey TEXT NOT NULL,
    rkey TEXT NOT NULL,           -- what it goes by now
    PRIMARY KEY (user_did, old_rkey)
) WITHOUT ROWID;
CREATE INDEX idx_saved_rekeys_rkey ON saved_rekeys(user_did, rkey);

CREATE TRIGGER saved_rekeyed AFTER UPDATE OF rkey ON saved_articles
WHEN NEW.rkey IS NOT OLD.rkey
BEGIN
  UPDATE saved_rekeys SET rkey = NEW.rkey WHERE user_did = NEW.user_did AND rkey = OLD.rkey;
  DELETE FROM saved_rekeys WHERE user_did = NEW.user_did AND old_rkey IN (OLD.rkey, NEW.rkey);
  INSERT INTO saved_rekeys (user_did, old_rkey, rkey) VALUES (NEW.user_did, OLD.rkey, NEW.rkey);
END;
