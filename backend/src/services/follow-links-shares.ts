// From your follows: where one reader's link shares are kept. A table in their
// own FollowLinksPoller's SQLite, not in D1: the shares are per reader, read
// only for that reader (or by the saved-search matcher on their behalf), can be
// rebuilt from the timeline, and are dropped after a week. In D1 they were the
// heaviest table there, about 40% of its query time and of its writes.
//
// Everything here is synchronous: it runs inside the poller, on its storage.
// See docs/plans/FOLLOWS_LINKS_PLAN.md, "Storage".

import type { LinkShare, ShareKind } from './follow-links';

/** A stored share, as the surface reads it. */
export interface ShareRow {
  post_uri: string;
  sharer_did: string;
  kind: ShareKind;
  url: string;
  url_normalized: string;
  post_text: string | null;
  card_title: string | null;
  card_description: string | null;
  card_thumb: string | null;
  sharer_handle: string | null;
  sharer_name: string | null;
  sharer_avatar: string | null;
  shared_at: number;
  like_count: number | null;
}

/** A stored share with the columns the saved-search matcher walks by. */
export interface StoredShare extends ShareRow {
  likes_checked_at: number | null;
  first_seen_at: number | null;
}

/** Position in a reader's stream of new shares: `(first_seen_at, post_uri, sharer_did)`. */
export interface ReaderShareCursor {
  at: number;
  post: string;
  sharer: string;
}

const ROW_COLUMNS = `post_uri, sharer_did, kind, url, url_normalized, post_text, card_title,
  card_description, card_thumb, sharer_handle, sharer_name, sharer_avatar, shared_at, like_count`;
const STORED_COLUMNS = `${ROW_COLUMNS}, likes_checked_at, first_seen_at`;

const ALL_COLUMNS = [
  'post_uri',
  'sharer_did',
  'kind',
  'url',
  'url_normalized',
  'post_text',
  'card_title',
  'card_description',
  'card_thumb',
  'sharer_handle',
  'sharer_name',
  'sharer_avatar',
  'shared_at',
  'like_count',
  'likes_checked_at',
  'first_seen_at',
] as const;

export class ShareStore {
  constructor(
    private readonly sql: SqlStorage,
    private readonly storage: DurableObjectStorage
  ) {}

  /** Create the table if it isn't there. Cheap enough to run on every construction. */
  migrate(): void {
    // One row per (post, sharer). A repost is keyed on the reposted post and the
    // reposter, so two follows reposting the same post are two shares.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS shares (
      post_uri TEXT NOT NULL,
      sharer_did TEXT NOT NULL,
      kind TEXT NOT NULL,
      url TEXT NOT NULL,
      url_normalized TEXT NOT NULL,
      post_text TEXT,
      card_title TEXT,
      card_description TEXT,
      card_thumb TEXT,
      sharer_handle TEXT,
      sharer_name TEXT,
      sharer_avatar TEXT,
      shared_at INTEGER NOT NULL,
      like_count INTEGER,
      likes_checked_at INTEGER,
      first_seen_at INTEGER,
      PRIMARY KEY (post_uri, sharer_did)
    )`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS shares_time ON shares(shared_at)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS shares_url ON shares(url_normalized, shared_at)`);
    this.sql.exec(
      `CREATE INDEX IF NOT EXISTS shares_first_seen ON shares(first_seen_at, post_uri, sharer_did)`
    );
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  }

  getMeta(key: string): string | null {
    const rows = this.sql.exec(`SELECT value FROM meta WHERE key = ?`, key).toArray();
    return rows.length ? (rows[0].value as string) : null;
  }

  setMeta(key: string, value: string): void {
    this.sql.exec(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      value
    );
  }

  /** Write one page of shares from the timeline, all or nothing. */
  upsert(shares: LinkShare[], now: number): void {
    this.storage.transactionSync(() => {
      for (const s of shares) {
        const sharedAt = Date.parse(s.sharedAt);
        this.sql.exec(
          `INSERT INTO shares
             (post_uri, sharer_did, kind, url, url_normalized, post_text,
              card_title, card_description, card_thumb, sharer_handle, sharer_name, sharer_avatar,
              shared_at, like_count, likes_checked_at, first_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(post_uri, sharer_did) DO UPDATE SET
             like_count = COALESCE(excluded.like_count, like_count),
             likes_checked_at = COALESCE(excluded.likes_checked_at, likes_checked_at),
             post_text = excluded.post_text,
             card_title = COALESCE(excluded.card_title, card_title),
             card_description = COALESCE(excluded.card_description, card_description),
             card_thumb = COALESCE(excluded.card_thumb, card_thumb),
             sharer_handle = excluded.sharer_handle,
             sharer_name = excluded.sharer_name,
             sharer_avatar = excluded.sharer_avatar`,
          s.postUri,
          s.sharer.did,
          s.kind,
          s.url,
          s.urlNormalized,
          s.text,
          s.card?.title ?? null,
          s.card?.description ?? null,
          s.card?.thumb ?? null,
          s.sharer.handle ?? null,
          s.sharer.displayName ?? null,
          s.sharer.avatar ?? null,
          Number.isFinite(sharedAt) ? sharedAt : now,
          s.likeCount,
          s.likeCount === null ? null : now,
          // When the row was written: the saved-search matcher walks new shares
          // by it, a little behind the clock.
          Date.now()
        );
      }
    });
  }

  /** Put stored rows back as they were (the move out of D1, and tests). Existing rows win. */
  insertStored(rows: Partial<StoredShare>[]): void {
    this.storage.transactionSync(() => {
      for (const row of rows) {
        this.sql.exec(
          `INSERT OR IGNORE INTO shares (${ALL_COLUMNS.join(', ')})
           VALUES (${ALL_COLUMNS.map(() => '?').join(', ')})`,
          ...ALL_COLUMNS.map((c) => row[c] ?? null)
        );
      }
    });
  }

  /**
   * Posts whose like counts are stale and decide something: the worded shares of
   * links that two or more follows shared with words. Newest first, capped.
   */
  staleLikeUris(since: number, staleBefore: number, limit: number): string[] {
    return this.sql
      .exec(
        `SELECT DISTINCT post_uri FROM shares
          WHERE kind != 'repost' AND post_text IS NOT NULL AND shared_at >= ?1
            AND (likes_checked_at IS NULL OR likes_checked_at < ?2)
            AND url_normalized IN (
              SELECT url_normalized FROM shares
               WHERE kind != 'repost' AND post_text IS NOT NULL AND shared_at >= ?1
               GROUP BY url_normalized HAVING COUNT(DISTINCT sharer_did) > 1)
          ORDER BY shared_at DESC
          LIMIT ?3`,
        since,
        staleBefore,
        limit
      )
      .toArray()
      .map((r) => r.post_uri as string);
  }

  /** Record what the appview said; a post it didn't answer for keeps its last count. */
  markLikes(uris: string[], counts: Map<string, number>, now: number): void {
    this.storage.transactionSync(() => {
      for (const uri of uris) {
        this.sql.exec(
          `UPDATE shares SET like_count = COALESCE(?, like_count), likes_checked_at = ?
            WHERE post_uri = ?`,
          counts.get(uri) ?? null,
          now,
          uri
        );
      }
    });
  }

  /** The newest shares in the window, newest first. */
  recent(since: number, limit: number): ShareRow[] {
    return this.sql
      .exec(
        `SELECT ${ROW_COLUMNS} FROM shares WHERE shared_at >= ? ORDER BY shared_at DESC LIMIT ?`,
        since,
        limit
      )
      .toArray() as unknown as ShareRow[];
  }

  /**
   * One page of links by first share, newest first: a keyset on first share,
   * then URL, after `cursor`. Returns `limit` rows; ask for one more than the page.
   */
  linksByFirstShare(
    since: number,
    cursor: { firstSharedAt: number; urlNormalized: string } | null,
    limit: number
  ): { url_normalized: string; first_shared_at: number }[] {
    return this.sql
      .exec(
        `SELECT url_normalized, MIN(shared_at) AS first_shared_at
           FROM shares
          WHERE shared_at >= ?1
          GROUP BY url_normalized
         HAVING ?2 IS NULL OR first_shared_at < ?2 OR (first_shared_at = ?2 AND url_normalized < ?3)
          ORDER BY first_shared_at DESC, url_normalized DESC
          LIMIT ?4`,
        since,
        cursor?.firstSharedAt ?? null,
        cursor?.urlNormalized ?? null,
        limit
      )
      .toArray() as unknown as { url_normalized: string; first_shared_at: number }[];
  }

  /** Every share in the window of these links, newest first. */
  ofUrls(since: number, urls: string[]): ShareRow[] {
    return this.sql
      .exec(
        `SELECT ${ROW_COLUMNS} FROM shares
          WHERE shared_at >= ? AND url_normalized IN (SELECT value FROM json_each(?))
          ORDER BY shared_at DESC`,
        since,
        JSON.stringify(urls)
      )
      .toArray() as unknown as ShareRow[];
  }

  /** Every share of one link in the window, newest first, with the matcher's columns. */
  ofUrl(urlNormalized: string, since: number): StoredShare[] {
    return this.sql
      .exec(
        `SELECT ${STORED_COLUMNS} FROM shares
          WHERE url_normalized = ? AND shared_at >= ?
          ORDER BY shared_at DESC`,
        urlNormalized,
        since
      )
      .toArray() as unknown as StoredShare[];
  }

  /** Drop shares older than `before`. Returns how many went. */
  purge(before: number): number {
    return this.sql.exec(`DELETE FROM shares WHERE shared_at < ? RETURNING 1`, before).toArray()
      .length;
  }

  count(): number {
    return this.sql.exec(`SELECT COUNT(*) AS n FROM shares`).one().n as number;
  }

  /** The newest position in the stream of new shares, or null with none. */
  head(): ReaderShareCursor | null {
    const rows = this.sql
      .exec(
        `SELECT first_seen_at AS at, post_uri AS post, sharer_did AS sharer FROM shares
          WHERE first_seen_at IS NOT NULL
          ORDER BY first_seen_at DESC, post_uri DESC, sharer_did DESC LIMIT 1`
      )
      .toArray();
    return rows.length ? (rows[0] as unknown as ReaderShareCursor) : null;
  }

  /** The shares written after `cursor` and before `settledBefore`, oldest first. */
  since(cursor: ReaderShareCursor, settledBefore: number, limit: number): StoredShare[] {
    return this.sql
      .exec(
        `SELECT ${STORED_COLUMNS} FROM shares
          WHERE (first_seen_at, post_uri, sharer_did) > (?, ?, ?) AND first_seen_at < ?
          ORDER BY first_seen_at, post_uri, sharer_did LIMIT ?`,
        cursor.at,
        cursor.post,
        cursor.sharer,
        settledBefore,
        limit
      )
      .toArray() as unknown as StoredShare[];
  }

  /** The window's shares newest first, after `after` (by shared_at, post, sharer). */
  newestFirst(
    since: number,
    after: { at: number; post: string; sharer: string } | null,
    limit: number
  ): StoredShare[] {
    return this.sql
      .exec(
        `SELECT ${STORED_COLUMNS} FROM shares
          WHERE shared_at >= ?1
            AND (?2 IS NULL OR (shared_at, post_uri, sharer_did) < (?2, ?3, ?4))
          ORDER BY shared_at DESC, post_uri DESC, sharer_did DESC LIMIT ?5`,
        since,
        after?.at ?? null,
        after?.post ?? '',
        after?.sharer ?? '',
        limit
      )
      .toArray() as unknown as StoredShare[];
  }
}
