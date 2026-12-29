// Snapshots: what a save's body was when it was captured.
//
// saved_articles.content is the body the reader reads, and a later capture can
// replace it (the extension's live-DOM upgrade of a paywall stub). A snapshot is
// the capture itself, kept as it was: the body in R2 (SAVED_FILES), plus its
// hash, the page it came from, when, and how. Each capture of a body that differs
// from the save's latest one is a new snapshot, so a save can hold several.
//
// Rows are shaped as the future app.skyreader.archive.snapshot record
// (records.ts, docs/plans/ARCHIVE_RECORDS.md). The pictures the body shows are
// kept with it (snapshot-images.ts). A capture never fails the save that carries
// it: callers run it under waitUntil, and errors are logged here.

import type { Env } from '../../types';
import { generateTid } from '../../utils/tid';
import { sha256Hex } from '../../utils/sha256';
import { log } from '../../utils/logger';
import { reportError } from '../../observability/sentry';
import type { SnapshotRow } from './records';
import {
  captureSnapshotImages,
  deleteSnapshotImageRows,
  keptImagesByUrl,
  pruneSnapshotImages,
} from './snapshot-images';
import type { StoredFileRef } from '../saved-file-store';
import { nudgeSnapshotSync } from '../spaces/snapshots-sync';

export const SNAPSHOT_METHODS = [
  'live-dom',
  'server',
  'feed',
  'record',
  'upload',
  // Not a capture of the page: the body Skyreader already held for a save made
  // before snapshots were kept (backfillSnapshots), dated when it was copied.
  'backfill',
] as const;
export type SnapshotMethod = (typeof SNAPSHOT_METHODS)[number];

export function isSnapshotMethod(value: unknown): value is SnapshotMethod {
  return typeof value === 'string' && (SNAPSHOT_METHODS as readonly string[]).includes(value);
}

// The note a save stores in place of an article nobody could fetch (backend
// emptyExtractionNote, frontend failedSaveBody, the extension's noTextNote). It
// is not a capture of the page, so it is never kept as one.
const FAILED_CAPTURE_MARKER = 'data-skyreader-note="fetch-failed"';

// Captures kept per save. Re-saving with new text skips the monthly save limit,
// so without a ceiling one save could grow without bound. The first captures are
// the ones worth keeping (the page as it was), so at the cap the newest capture
// replaces the previous newest: the snapshot list always ends with the body the
// reader is reading.
export const MAX_SNAPSHOTS_PER_SAVE = 20;

export function snapshotR2Key(did: string, saveRkey: string, rkey: string): string {
  return `snapshots/${did}/${saveRkey}/${rkey}.html`;
}

export interface CaptureInput {
  did: string;
  saveRkey: string;
  url: string;
  body: string | null | undefined;
  method: SnapshotMethod | null;
  /** When the body was taken (default now). */
  capturedAt?: number;
}

/**
 * Keep `body` as a snapshot of the save. Skips an empty body, the failed-fetch
 * note, and a body identical to the save's latest snapshot. Returns the new row,
 * or null when nothing was stored.
 */
export async function captureSnapshot(env: Env, input: CaptureInput): Promise<SnapshotRow | null> {
  const { did, saveRkey, url, body, method } = input;
  if (!body || !body.trim() || body.includes(FAILED_CAPTURE_MARKER)) return null;
  if (!env.SAVED_FILES) return null;
  // Pictures only a capture the cap replaces showed, dropped once this one has
  // taken what it reuses.
  let replacedImages: StoredFileRef[] = [];
  try {
    const bytes = new TextEncoder().encode(body);
    const sha256 = await sha256Hex(bytes);
    const latest = await env.DB.prepare(
      `SELECT rkey, r2_key, sha256, method, (SELECT COUNT(*) FROM saved_snapshots WHERE user_did = ?1 AND save_rkey = ?2) AS n
       FROM saved_snapshots WHERE user_did = ?1 AND save_rkey = ?2
       ORDER BY captured_at DESC, rkey DESC LIMIT 1`
    )
      .bind(did, saveRkey)
      .first<{
        rkey: string;
        r2_key: string;
        sha256: string;
        method: SnapshotMethod | null;
        n: number;
      }>();
    const backfill = method === 'backfill';
    // Only for a save with no capture; one made since this was picked wins.
    if (latest && backfill) return null;
    if (latest?.sha256 === sha256) {
      if (latest.method !== 'backfill') return null;
      // The page still says what the backfilled copy does: this capture, with
      // its real source and its pictures, takes that copy's place.
      await env.DB.prepare('DELETE FROM saved_snapshots WHERE user_did = ? AND rkey = ?')
        .bind(did, latest.rkey)
        .run();
      await env.SAVED_FILES.delete(latest.r2_key);
    }
    // Read before the cap below can drop any: the pictures this capture shares
    // with an earlier one are reused, not downloaded again.
    const keptImages =
      !backfill && /<img\b/i.test(body) ? await keptImagesByUrl(env, did, saveRkey) : new Map();
    if (latest && latest.n >= MAX_SNAPSHOTS_PER_SAVE) {
      log.warn('snapshot_cap_reached', { method });
      const newest = await env.DB.prepare(
        `DELETE FROM saved_snapshots WHERE user_did = ?1 AND rkey = (
           SELECT rkey FROM saved_snapshots WHERE user_did = ?1 AND save_rkey = ?2
           ORDER BY captured_at DESC, rkey DESC LIMIT 1)
         RETURNING rkey, r2_key`
      )
        .bind(did, saveRkey)
        .first<{ rkey: string; r2_key: string }>();
      if (newest) {
        await env.SAVED_FILES.delete(newest.r2_key);
        replacedImages = await deleteSnapshotImageRows(env, did, { snapshotRkey: newest.rkey });
      }
    }

    const rkey = generateTid();
    const row: SnapshotRow = {
      rkey,
      save_rkey: saveRkey,
      captured_at: input.capturedAt ?? Date.now(),
      url,
      content_type: 'text/html',
      sha256,
      size: bytes.byteLength,
      r2_key: snapshotR2Key(did, saveRkey, rkey),
      method,
    };
    await env.SAVED_FILES.put(row.r2_key, bytes, {
      httpMetadata: { contentType: 'text/html; charset=utf-8' },
      customMetadata: { did, save: saveRkey, sha256 },
    });
    try {
      await env.DB.prepare(
        `INSERT INTO saved_snapshots
           (user_did, rkey, save_rkey, captured_at, url, content_type, sha256, size, r2_key, method)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          did,
          row.rkey,
          row.save_rkey,
          row.captured_at,
          row.url,
          row.content_type,
          row.sha256,
          row.size,
          row.r2_key,
          row.method
        )
        .run();
    } catch (err) {
      await env.SAVED_FILES.delete(row.r2_key).catch(() => {});
      throw err;
    }
    // Its pictures. A failure here keeps the text snapshot, which stands alone.
    // A backfill is text only: years of saves' pictures would fill the plan's
    // storage, and many are gone from their sites anyway.
    let images = 0;
    try {
      if (!backfill) {
        images = await captureSnapshotImages(env, {
          did,
          saveRkey,
          snapshotRkey: rkey,
          pageUrl: url,
          body,
          kept: keptImages,
        });
      }
    } catch (error) {
      log.error('snapshot_images_failed', { method, error: String(error) });
      reportError(error, { tags: { op: 'snapshot_images' } });
    }
    // The save may have been deleted while this ran (a capture runs after the
    // response). Its snapshots went with it, so this one must too. In the trash
    // it still has them all.
    const save = await env.DB.prepare(
      `SELECT 1 AS x FROM saved_articles WHERE user_did = ?1 AND rkey = ?2
       UNION ALL
       SELECT 1 FROM saved_trash WHERE user_did = ?1 AND rkey = ?2`
    )
      .bind(did, saveRkey)
      .first();
    if (!save) {
      await deleteSnapshots(env, did, [saveRkey]);
      return null;
    }
    log.info('snapshot_captured', { method, size: row.size, images });
    // Its text goes to the reader's private space, if they keep it there.
    // (A backfill runs inside that pass already.)
    if (!backfill) await nudgeSnapshotSync(env, did);
    return row;
  } catch (error) {
    log.error('snapshot_capture_failed', { method, error: String(error) });
    reportError(error, { tags: { op: 'snapshot_capture' } });
    return null;
  } finally {
    // The replaced capture's pictures, now that this one has taken what it
    // reuses (or failed): those no other capture shows go.
    await pruneSnapshotImages(env, did, replacedImages).catch((error) =>
      log.error('snapshot_image_prune_failed', { error: String(error) })
    );
  }
}

/** A save this new may still be making its own capture (it runs after the response). */
const BACKFILL_MIN_AGE_MS = 10 * 60_000;

/**
 * Keep a snapshot of the body Skyreader holds for up to `limit` saves that have
 * none, newest first: saves made before snapshots existed, whose text would
 * otherwise never reach the reader's private space. Run by that space's pass
 * (spaces/snapshots-sync.ts), so only for readers who keep text there. Not for
 * an imported book, whose body is its highlights and changes with each import.
 * Returns how many were kept.
 */
export async function backfillSnapshots(env: Env, did: string, limit: number): Promise<number> {
  const saves = (
    await env.DB.prepare(
      `SELECT rkey, url FROM saved_articles s
        WHERE user_did = ?1 AND record_uri IS NOT NULL AND created_at < ?4
          AND content_type IS NOT 'book'
          AND NOT EXISTS (SELECT 1 FROM saved_snapshots n
                           WHERE n.user_did = ?1 AND n.save_rkey = s.rkey)
          AND TRIM(content, char(9, 10, 11, 12, 13, 32, 160, 65279)) != '' AND INSTR(content, ?2) = 0
        ORDER BY saved_at DESC LIMIT ?3`
    )
      .bind(did, FAILED_CAPTURE_MARKER, limit, Date.now() - BACKFILL_MIN_AGE_MS)
      .all<{ rkey: string; url: string | null }>()
  ).results;
  let kept = 0;
  for (const save of saves) {
    // Dated before the body is read: a capture that replaces the body meanwhile
    // is then the later of the two.
    const capturedAt = Date.now();
    const row = await env.DB.prepare(
      'SELECT content FROM saved_articles WHERE user_did = ? AND rkey = ?'
    )
      .bind(did, save.rkey)
      .first<{ content: string | null }>();
    const snapshot = await captureSnapshot(env, {
      did,
      saveRkey: save.rkey,
      url: save.url ?? '',
      body: row?.content,
      method: 'backfill',
      capturedAt,
    });
    if (snapshot) kept++;
  }
  return kept;
}

/** A save's snapshots, oldest first. */
export async function listSnapshots(
  env: Env,
  did: string,
  saveRkey: string
): Promise<SnapshotRow[]> {
  const rows = await env.DB.prepare(
    `SELECT rkey, save_rkey, captured_at, url, content_type, sha256, size, r2_key, method
     FROM saved_snapshots WHERE user_did = ? AND save_rkey = ?
     ORDER BY captured_at ASC, rkey ASC`
  )
    .bind(did, saveRkey)
    .all<SnapshotRow>();
  return rows.results;
}

/** Drop every snapshot of these saves, and their pictures. Called after the saves' rows are deleted. */
export async function deleteSnapshots(env: Env, did: string, saveRkeys: string[]): Promise<void> {
  for (const saveRkey of saveRkeys) {
    const rows = await env.DB.prepare(
      'SELECT r2_key FROM saved_snapshots WHERE user_did = ? AND save_rkey = ?'
    )
      .bind(did, saveRkey)
      .all<{ r2_key: string }>();
    if (rows.results.length === 0) continue;
    await env.DB.prepare('DELETE FROM saved_snapshots WHERE user_did = ? AND save_rkey = ?')
      .bind(did, saveRkey)
      .run();
    const images = await deleteSnapshotImageRows(env, did, { saveRkey });
    try {
      await env.SAVED_FILES?.delete(rows.results.map((r) => r.r2_key));
      await pruneSnapshotImages(env, did, images);
    } catch (error) {
      // The rows are gone; an orphaned object costs storage, not correctness.
      log.error('snapshot_delete_failed', { error: String(error) });
      reportError(error, { tags: { op: 'snapshot_delete' } });
    }
  }
}
