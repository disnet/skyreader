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
