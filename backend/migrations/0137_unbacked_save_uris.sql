-- Saves made while a reader's Saved list was backed by Semble or Margin carry no
-- record uri (NULL marks a backed save). Unlinking used to leave them that way,
-- so the private space's backup skipped them for good. Give the ones whose
-- reader has since unlinked the stable local identifier a native save carries;
-- unlinking now does the same (services/backing/native-uris.ts). updated_at
-- moves too, so delta readers (search index, clients' /api/saved/updates) see
-- the new uri.
UPDATE saved_articles
   SET record_uri = 'at://' || user_did || '/app.skyreader.feed.saved/' || rkey,
       updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
 WHERE record_uri IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM user_settings us
      WHERE us.user_did = saved_articles.user_did
        AND us.backing IS NOT NULL AND us.backing != 'skyreader'
   );
