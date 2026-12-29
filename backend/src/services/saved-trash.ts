/**
 * The trash: saves the reader deleted (`trashSaves`), and ones another app took
 * out of their private space (services/spaces/backfill.ts, the settle phase).
 *
 * The row goes here for 30 days, whole, with its places in Shelf collections,
 * and the files and snapshots it kept stay where they are. The reader can put it
 * back, from the toast after a delete or from Settings, or delete it for good
 * there; the hourly cron deletes what's older (`purgeSavedTrash`).
 *
 * Saves backed by Semble or Margin don't land here: the row alone wouldn't bring
 * back their place in that collection, so their delete is still for good.
 */
import type { Env } from '../types';
import { enqueueJobs, JOB_CHUNK, JOB_DELAY_SECONDS, type Job } from './jobs';
import { STORED_FILE_COLUMNS, storedFileRef, type StoredFileColumns } from './saved-file-store';
import { markShelfLinkDirty } from './shelf-link';
import { log, serializeError } from '../utils/logger';

export const SAVED_TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** Most saves one restore request puts back (each may be mirrored to the space). */
export const MAX_RESTORE_PER_REQUEST = 50;
/** Saves the hourly cron deletes for good per run, and readers it does so for (a few D1 calls each). */
const PURGE_PER_RUN = 2000;
const PURGE_READERS_PER_RUN = 50;
/** Saves one statement copies to the trash, their article text with them. */
const TRASH_CHUNK = 50;

/**
 * saved_articles' columns but `id`, read from the table each time (one cheap
 * statement), so a column added later is kept in the trash and put back
 * without touching this file, and a warm isolate never holds a stale list.
 */
async function savedColumns(env: Env): Promise<string[]> {
  const info = await env.DB.prepare('PRAGMA table_info(saved_articles)').all<{ name: string }>();
  const names = info.results.map((c) => c.name).filter((n) => n !== 'id');
  if (names.length === 0) throw new Error('saved_articles has no columns');
  return names;
}

/**
 * A statement that copies the reader's saves whose rkeys `rkeysSql` selects into
 * the trash. Run it in the same batch as the DELETE, with the same selection,
 * so exactly the rows deleted are kept. `rkeysSql` is a subquery whose `?`s are
 * bound by `binds`.
 */
export async function trashSavesStatement(
  env: Env,
  did: string,
  rkeysSql: string,
  binds: unknown[],
  now: number
): Promise<D1PreparedStatement> {
  // The article text has its own column: escaped into the JSON, a body that
  // fits its row could outgrow D1's 2 MB limit and fail the whole batch.
  const cols = (await savedColumns(env)).filter((c) => c !== 'content');
  const row = `json_object(${cols.map((c) => `'${c}', s.${c}`).join(', ')})`;
  return env.DB.prepare(
    `INSERT INTO saved_trash
       (user_did, rkey, url, title, saved_at, row_json, content, collections_json, trashed_at)
     SELECT s.user_did, s.rkey, s.url, s.title, s.saved_at, ${row}, s.content,
            (SELECT json_group_array(json_object('collection_id', i.collection_id,
                                                 'position', i.position,
                                                 'added_at', i.added_at))
               FROM shelf_collection_items i
              WHERE i.user_did = s.user_did AND i.saved_rkey = s.rkey),
            ?
       FROM saved_articles s
      WHERE s.user_did = ? AND s.rkey IN (${rkeysSql})
     ON CONFLICT(user_did, rkey) DO UPDATE SET
       url = excluded.url, title = excluded.title, saved_at = excluded.saved_at,
       row_json = excluded.row_json, content = excluded.content,
       collections_json = excluded.collections_json,
       trashed_at = excluded.trashed_at`
  ).bind(now, did, ...binds);
}

/**
 * Delete saves the reader asked to: into the trash, and out of the list. One
 * batch, so the trash holds exactly the rows deleted. Their places in
 * collections are kept with them; the caller takes them out of the collections.
 */
export async function trashSaves(
  env: Env,
  did: string,
  rkeys: string[],
  now = Date.now()
): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < rkeys.length; i += TRASH_CHUNK) {
    const list = JSON.stringify(rkeys.slice(i, i + TRASH_CHUNK));
    statements.push(
      await trashSavesStatement(env, did, 'SELECT value FROM json_each(?)', [list], now),
      env.DB.prepare(
        `DELETE FROM saved_articles
          WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))`
      ).bind(did, list)
    );
  }
  if (statements.length > 0) await env.DB.batch(statements);
}

export interface TrashedSave {
  rkey: string;
  url: string | null;
  title: string | null;
  savedAt: number | null;
  trashedAt: number;
  /** when it's deleted for good */
  expiresAt: number;
}

/** Entries one list returns (`total` counts them all), and one request deletes for good. */
export const TRASH_LIST_LIMIT = 500;

export async function listSavedTrash(
  env: Env,
  did: string
): Promise<{ saves: TrashedSave[]; total: number }> {
  // Back already: another app wrote the record again and the pull took it in, or
  // the reader has saved the page again.
  const notBack = `NOT EXISTS (SELECT 1 FROM saved_articles s
                    WHERE s.user_did = saved_trash.user_did AND s.rkey = saved_trash.rkey)
               AND NOT EXISTS (SELECT 1 FROM saved_articles s
                    WHERE s.user_did = saved_trash.user_did AND s.url = saved_trash.url
                      AND s.url <> '')`;
  const [rows, count] = await env.DB.batch([
    env.DB.prepare(
      `SELECT rkey, url, title, saved_at, trashed_at FROM saved_trash
        WHERE user_did = ? AND ${notBack}
        ORDER BY trashed_at DESC, rkey ASC LIMIT ${TRASH_LIST_LIMIT}`
    ).bind(did),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM saved_trash WHERE user_did = ? AND ${notBack}`).bind(
      did
    ),
  ]);
  const saves = (
    rows.results as Array<{
      rkey: string;
      url: string | null;
      title: string | null;
      saved_at: number | null;
      trashed_at: number;
    }>
  ).map((r) => ({
    rkey: r.rkey,
    url: r.url || null,
    title: r.title,
    savedAt: r.saved_at,
    trashedAt: r.trashed_at,
    expiresAt: r.trashed_at + SAVED_TRASH_RETENTION_MS,
  }));
  return { saves, total: (count.results[0] as { n: number } | undefined)?.n ?? saves.length };
}

/**
 * A save is written under this key again (another app put its record back and
 * the pull took it in): its old trash entry no longer stands for anything, and
 * left there it would come back into view once the reader removes the save.
 */
export function dropFromTrashStatement(env: Env, did: string, rkey: string): D1PreparedStatement {
  return env.DB.prepare('DELETE FROM saved_trash WHERE user_did = ? AND rkey = ?').bind(did, rkey);
}

export interface RestoreResult {
  restored: string[];
  /** in the trash, but the reader has saved the same page again since */
  alreadySaved: string[];
  /** not in the trash (put back already, or deleted for good) */
  missing: string[];
}

/**
 * Put saves back from the trash: the row as it was (a new id, `updated_at` now,
 * so devices and the search index pick it up), and its places in collections
 * that still exist. A save whose page the reader has saved again since stays in
 * the trash. The caller mirrors the restored saves to the space.
 */
export async function restoreSavedTrash(
  env: Env,
  did: string,
  rkeys: string[],
  now = Date.now()
): Promise<RestoreResult> {
  const result: RestoreResult = { restored: [], alreadySaved: [], missing: [] };
  const wanted = [...new Set(rkeys)].slice(0, MAX_RESTORE_PER_REQUEST);
  if (wanted.length === 0) return result;
  const cols = new Set(await savedColumns(env));
  const rows = await env.DB.prepare(
    `SELECT rkey, row_json, content, collections_json FROM saved_trash
      WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))`
  )
    .bind(did, JSON.stringify(wanted))
    .all<{
      rkey: string;
      row_json: string;
      content: string | null;
      collections_json: string | null;
    }>();
  const found = new Map(rows.results.map((r) => [r.rkey, r]));
  const relinked = new Set<string>();

  for (const rkey of wanted) {
    const t = found.get(rkey);
    if (!t) {
      result.missing.push(rkey);
      continue;
    }
    const saved = JSON.parse(t.row_json) as Record<string, unknown>;
    // Only columns the table still has; whose they are is fixed here, whatever
    // the stored row says.
    const values: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(saved)) if (cols.has(k)) values[k] = v;
    if (cols.has('content')) values.content = t.content;
    values.user_did = did;
    values.rkey = rkey;
    values.updated_at = now;
    // Saved again since, under another key: the same match a new save makes
    // (routes/saved.ts), by link or by feed item. The unique index on
    // url_normalized alone misses it, since most saves don't set that.
    const url = typeof values.url === 'string' ? values.url : '';
    const urlKey = typeof values.url_key === 'string' ? values.url_key : null;
    const guid = typeof values.item_guid === 'string' ? values.item_guid : null;
    const again = await env.DB.prepare(
      `SELECT 1 FROM saved_articles
        WHERE user_did = ?1
          AND ((?2 <> '' AND (url = ?2 OR original_url = ?2 OR (?3 IS NOT NULL AND url_key = ?3)))
               OR (?4 IS NOT NULL AND item_guid = ?4))
        LIMIT 1`
    )
      .bind(did, url, urlKey, guid)
      .first();
    if (again) {
      result.alreadySaved.push(rkey);
      continue;
    }
    const names = Object.keys(values);
    const inserted = await env.DB.prepare(
      `INSERT INTO saved_articles (${names.join(', ')})
       VALUES (${names.map(() => '?').join(', ')})
       ON CONFLICT DO NOTHING`
    )
      .bind(...names.map((n) => values[n] ?? null))
      .run();
    if (inserted.meta.changes === 0) {
      result.alreadySaved.push(rkey);
      continue;
    }
    const places = t.collections_json
      ? (JSON.parse(t.collections_json) as Array<{
          collection_id: string;
          position: number;
          added_at: number;
        }>)
      : [];
    const statements: D1PreparedStatement[] = [];
    if (places.length > 0) {
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO shelf_collection_items
             (user_did, collection_id, saved_rkey, position, added_at)
           SELECT ?1, json_extract(p.value, '$.collection_id'), ?2,
                  json_extract(p.value, '$.position'), json_extract(p.value, '$.added_at')
             FROM json_each(?3) p
            WHERE EXISTS (SELECT 1 FROM shelf_collections c
                           WHERE c.user_did = ?1
                             AND c.id = json_extract(p.value, '$.collection_id'))`
        ).bind(did, rkey, t.collections_json)
      );
      for (const p of places) relinked.add(p.collection_id);
    }
    statements.push(
      env.DB.prepare('DELETE FROM saved_trash WHERE user_did = ? AND rkey = ?').bind(did, rkey)
    );
    await env.DB.batch(statements);
    result.restored.push(rkey);
  }

  if (relinked.size > 0) {
    // A collection linked to Semble or Margin gets the save back on its next sync.
    const linked = await env.DB.prepare(
      `SELECT id FROM shelf_collections
        WHERE user_did = ? AND link_uri IS NOT NULL AND id IN (SELECT value FROM json_each(?))`
    )
      .bind(did, JSON.stringify([...relinked]))
      .all<{ id: string }>();
    await markShelfLinkDirty(
      env,
      did,
      linked.results.map((r) => r.id)
    );
  }
  return result;
}

/**
 * Delete saves in the trash for good, if they went in before `before`: their
 * entries and their files' rows now, the files' bytes and their snapshots in a
 * job (services/jobs.ts), queued first so nothing is orphaned if the queue can't
 * take it. A save that's live again under the same key keeps its files.
 */
export async function deleteFromTrash(
  env: Env,
  did: string,
  rkeys: string[],
  before: number
): Promise<void> {
  const doomed = `SELECT t.rkey FROM saved_trash t
                   WHERE t.user_did = ? AND t.trashed_at < ?
                     AND t.rkey IN (SELECT value FROM json_each(?))
                     AND NOT EXISTS (SELECT 1 FROM saved_articles s
                                      WHERE s.user_did = t.user_did AND s.rkey = t.rkey)`;
  const binds = [did, before, JSON.stringify(rkeys)];
  const [gone, files] = await env.DB.batch([
    env.DB.prepare(doomed).bind(...binds),
    env.DB.prepare(
      `SELECT rkey, ${STORED_FILE_COLUMNS} FROM saved_files
        WHERE user_did = ? AND rkey IN (${doomed})`
    ).bind(did, ...binds),
  ]);
  const fileFor = new Map(
    (files.results as Array<StoredFileColumns & { rkey: string }>).map((f) => [
      f.rkey,
      storedFileRef(f),
    ])
  );
  const goneRkeys = (gone.results as Array<{ rkey: string }>).map((r) => r.rkey);
  const jobs: Job[] = [];
  for (let i = 0; i < goneRkeys.length; i += JOB_CHUNK) {
    const chunk = goneRkeys.slice(i, i + JOB_CHUNK);
    jobs.push({
      type: 'saved.cleanup',
      did,
      rkeys: chunk,
      files: chunk.flatMap((rkey) => {
        const ref = fileFor.get(rkey);
        return ref ? [{ rkey, ref }] : [];
      }),
    });
  }
  await enqueueJobs(env, jobs, { delaySeconds: JOB_DELAY_SECONDS });
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM saved_files WHERE user_did = ? AND rkey IN (${doomed})`).bind(
      did,
      ...binds
    ),
    env.DB.prepare(
      `DELETE FROM saved_trash
        WHERE user_did = ? AND trashed_at < ? AND rkey IN (SELECT value FROM json_each(?))`
    ).bind(...binds),
  ]);
}

/**
 * Delete for good what's been in the trash past its 30 days. Called from the
 * hourly cron; a backlog drains over the following runs.
 */
export async function purgeSavedTrash(env: Env, now = Date.now()): Promise<number> {
  const cutoff = now - SAVED_TRASH_RETENTION_MS;
  const due = await env.DB.prepare(
    `SELECT user_did, rkey FROM saved_trash WHERE trashed_at < ? ORDER BY trashed_at LIMIT ?`
  )
    .bind(cutoff, PURGE_PER_RUN)
    .all<{ user_did: string; rkey: string }>();
  const byReader = new Map<string, string[]>();
  for (const { user_did: did, rkey } of due.results) {
    byReader.set(did, [...(byReader.get(did) ?? []), rkey]);
  }
  for (const [did, rkeys] of [...byReader].slice(0, PURGE_READERS_PER_RUN)) {
    try {
      await deleteFromTrash(env, did, rkeys, cutoff);
    } catch (error) {
      // One reader's that fails doesn't hold up the rest; the next run tries again.
      log.error('saved_trash_purge_failed', { count: rkeys.length, ...serializeError(error) });
    }
  }
  return due.results.length;
}
