-- Give subscriptions whose record_uri isn't a record's address one that is.
--
-- Some older rows hold `migrated://follows/<did>/shares` (and `/docs`) instead of
-- `at://<did>/app.skyreader.feed.subscription/<rkey>`. The sync takes the URI's
-- last segment as the rkey, so such a row went to the reader's private space under
-- "shares" or "docs": not a TID, though the lexicon's key is one, and the same rkey
-- for every row of a kind. Settings also counted them as never reaching the space.
--
-- Each gets a real TID, from its created_at (seconds; a few old rows hold
-- milliseconds) with the row id in the low microseconds so no two rows share one,
-- encoded as utils/tid.ts does. The record the space already holds for the feed
-- stays: the sync matches it to the row by feed, and agrees on the new rkey.
UPDATE subscriptions_cache
SET record_uri = 'at://' || user_did || '/app.skyreader.feed.subscription/' || (
  SELECT substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 60) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 55) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 50) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 45) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 40) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 35) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 30) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 25) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 20) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 15) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 10) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 5) & 31) + 1, 1) || substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> 0) & 31) + 1, 1)
  FROM (
    SELECT (
      (CASE WHEN subscriptions_cache.created_at > 10000000000
            THEN subscriptions_cache.created_at / 1000
            ELSE subscriptions_cache.created_at END) * 1000000
      + (subscriptions_cache.id % 1000000)
    ) << 10 AS v
  )
)
WHERE record_uri NOT LIKE 'at://%';
