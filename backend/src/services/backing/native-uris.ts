// A leaf module (no imports), so the backfill and the routes can share it
// without an import cycle.

/**
 * Give a reader's backed saves the record uri a native save carries, once
 * their Saved list isn't backed any more. Saves made while backed by Semble or
 * Margin have none (record_uri NULL marks a backed save, and the private
 * space's mirror skips those). Conditional on the stored backing, so it is
 * safe to run at any time: unlinking runs it, and so does every restart of
 * the private backup, which also picks up a backed write that landed just
 * after an unlink. updated_at moves with the uri, so the search index and
 * clients' delta sync see the new key.
 */
export function nativeRecordUris(env: Env, did: string): D1PreparedStatement {
  return env.DB.prepare(
    `UPDATE saved_articles
        SET record_uri = 'at://' || user_did || '/app.skyreader.feed.saved/' || rkey,
            updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
      WHERE user_did = ? AND record_uri IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM user_settings us
           WHERE us.user_did = saved_articles.user_did
             AND us.backing IS NOT NULL AND us.backing != 'skyreader'
        )`
  ).bind(did);
}
