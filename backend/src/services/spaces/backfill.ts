// atproto Spaces spike: bring a reader's whole Saved list into their personal
// saved-space, and repair drift, as a queued job paced to their PDS's write
// budget (migrations/0131). The live mirror (mirror.ts) only writes the save in
// front of it, so without this a reader's existing saves never reach the space,
// and a write the PDS refused stays missing.
//
// One pass is two phases, each a chain of `spaces.backfill` hops:
//
//   scan   pages through the space's records, records each one's CID in
//          spaces_mirror_state, and deletes records whose save is gone from D1;
//   write  walks saved_articles by id and puts every record that's missing from
//          the space or differs from what D1 would write now.
//
// Reads are free against the write budget; writes aren't. Since the Nov 24
// alpha a space has its own budget on the reference PDS (5,000 points an hour,
// 35,000 a day; a create costs 3, a delete 1), separate from the public repo's.
// The pass spends at most half of the daily one, spread over the day (about 240
// new records an hour), and stops early when the PDS reports its budget under
// half or refuses a write, resuming when it resets. Other apps and the reader's
// own saves share that budget, which is why it never spends the whole thing.
//
// The chain mechanics (claim by token + seq, back off on a failed hop, stall
// after too many) follow services/backing/copy-queue.ts.

import type { Env, Session } from '../../types';
import { createPDSClient, type PdsRateLimit } from '../pds-client';
import { getBackgroundSession } from '../oauth';
import { grantsScopes } from '../scope-check';
import { SAVED_SPACE_SCOPE } from '../../config/scopes';
import { enqueueJobs } from '../jobs';
import { recordCid } from '../archive/dag-cbor';
import type { CborValue } from '../archive/dag-cbor';
import { log, serializeError } from '../../utils/logger';
import { SpacesClient } from './client';
import { SpaceXrpcError, isSpaceNotFound, sessionCall } from './transport';
import { SAVED_COLLECTION } from './refs';
import { savedRowToSpaceRecord, type SavedRowForSpace } from './record';
import {
  SAVED_ROW_COLUMNS,
  evictSpaceCapability,
  noteMirrored,
  resolveSavedSpace,
  spacesSavesEnabled,
} from './mirror';

/** Points a pass may spend an hour: half the reference PDS's daily space budget, spread evenly. */
export const BACKFILL_POINTS_PER_HOUR = (35_000 * 0.5) / 24;

/** Most write points one hop spends; the chain then waits long enough to keep the hourly pace. */
const HOP_POINTS = 150;

/** Points a putRecord can cost (a create; an update costs 2), and a deleteRecord. */
const PUT_POINTS = 3;
const DELETE_POINTS = 1;

/** The share of the PDS's reported budget a pass leaves alone (as pdsPauseSeconds). */
const RESERVE_SHARE = 0.5;

/** Listing pages one scan hop reads (100 records each). */
const SCAN_PAGES_PER_HOP = 20;

/** saved_articles rows one write hop reads. */
const WRITE_ROWS_PER_HOP = 200;

/** Longest a queue message can be held back: a longer wait is several hops. */
const MAX_QUEUE_DELAY_SECONDS = 12 * 60 * 60;

/** A chain whose next hop is this late is taken for lost, and started again. */
const STALE_RUN_MS = 15 * 60_000;

/** Longest one hop can still be running after its claim (a queue consumer's limit). */
const HOP_LEASE_MS = 15 * 60_000;

/** Wait after a failed hop, doubling per failure in a row, capped; then stop. */
const FAILED_HOP_BACKOFF_MS = 15 * 60_000;
const MAX_FAILED_HOP_BACKOFF_MS = 6 * 60 * 60_000;
const MAX_FAILED_HOPS = 12;

type Hop = { did: string; token: string; seq: number };

interface RunRow {
  token: string;
  seq: number;
  phase: 'scan' | 'write';
  list_cursor: string | null;
  after_id: number;
  next_run_at: number;
  stalled: number;
  finished_at: number | null;
}

/** What a hop needs from the outside world; tests pass their own. */
export interface BackfillDeps {
  client: SpacesClient;
  /** The write budget the reader's PDS last reported, if any. */
  rateLimit: () => PdsRateLimit | null;
}

export interface SpacesBackfillStatus {
  phase: 'scan' | 'write';
  written: number;
  deleted: number;
  startedAt: number;
  finishedAt: number | null;
  /** epoch ms the next hop runs */
  nextRunAt: number;
  stalled: boolean;
  lastError: string | null;
}

/**
 * Start a pass for the reader unless one is under way. `restart` starts a new
 * pass even over a finished or running one (the dev route's "run it again").
 * Without it, a reader already backfilled once is left alone: the live mirror
 * keeps them current, and a pass is how drift gets repaired on demand.
 */
export async function startSpacesBackfill(
  env: Env,
  did: string,
  now = Date.now(),
  { restart = false, firstOnly = false } = {}
): Promise<{ started: boolean }> {
  if (firstOnly) {
    // Settings' load: start a pass only for a reader who has never had one. One
    // conditional insert, so two loads at once start one pass, and a pass that
    // went quiet is left to the cron, which resumes it with its cursors kept.
    const token = crypto.randomUUID();
    const inserted = await env.DB.prepare(
      `INSERT INTO spaces_backfill_runs (user_did, token, next_run_at, started_at)
       VALUES (?, ?, ?, ?) ON CONFLICT(user_did) DO NOTHING`
    )
      .bind(did, token, now, now)
      .run();
    if (!inserted.meta.changes) return { started: false };
    await env.DB.prepare('DELETE FROM spaces_mirror_state WHERE user_did = ?').bind(did).run();
    await enqueueJobs(env, [{ type: 'spaces.backfill', did, token, seq: 0 }]);
    return { started: true };
  }
  const run = await env.DB.prepare(
    'SELECT next_run_at, stalled, finished_at FROM spaces_backfill_runs WHERE user_did = ?'
  )
    .bind(did)
    .first<{ next_run_at: number; stalled: number; finished_at: number | null }>();
  if (run && !restart) {
    // Under way, finished, or stopped after failing for days: none of these is
    // started over by a save (a stalled pass waits for the dev route's restart).
    const live = run.finished_at === null && !run.stalled && run.next_run_at > now - STALE_RUN_MS;
    if (live || run.finished_at !== null || run.stalled) return { started: false };
  }
  const token = crypto.randomUUID();
  await env.DB.batch([
    // The scan rebuilds this from the space itself.
    env.DB.prepare('DELETE FROM spaces_mirror_state WHERE user_did = ?').bind(did),
    env.DB.prepare(
      `INSERT INTO spaces_backfill_runs
         (user_did, token, seq, phase, list_cursor, after_id, next_run_at, claimed_at,
          failures, stalled, written, deleted, started_at, finished_at, last_error)
       VALUES (?, ?, 0, 'scan', NULL, 0, ?, NULL, 0, 0, 0, 0, ?, NULL, NULL)
       ON CONFLICT(user_did) DO UPDATE SET token = excluded.token, seq = 0, phase = 'scan',
         list_cursor = NULL, after_id = 0, next_run_at = excluded.next_run_at, claimed_at = NULL,
         failures = 0, stalled = 0, written = 0, deleted = 0, started_at = excluded.started_at,
         finished_at = NULL, last_error = NULL`
    ).bind(did, token, now, now),
  ]);
  await enqueueJobs(env, [{ type: 'spaces.backfill', did, token, seq: 0 }]);
  return { started: true };
}

/** The cron's pass: start again any chain that went quiet (a lost message, a hop that died). */
export async function restartStaleSpacesBackfills(env: Env, now = Date.now()): Promise<number> {
  if (!spacesSavesEnabled(env)) return 0;
  const quiet = await env.DB.prepare(
    `SELECT user_did FROM spaces_backfill_runs
      WHERE finished_at IS NULL AND stalled = 0 AND next_run_at < ?
        AND (claimed_at IS NULL OR claimed_at < ?)
      ORDER BY next_run_at LIMIT 20`
  )
    // A hop that claimed the run and is still inside its lease is running, not lost.
    .bind(now - STALE_RUN_MS, now - HOP_LEASE_MS)
    .all<{ user_did: string }>();
  for (const { user_did } of quiet.results) {
    // Carry on the same pass rather than starting over: the cursors are kept.
    const run = await env.DB.prepare(
      'SELECT token, seq FROM spaces_backfill_runs WHERE user_did = ?'
    )
      .bind(user_did)
      .first<{ token: string; seq: number }>();
    if (run) await schedule(env, { did: user_did, ...run }, now, now);
  }
  return quiet.results.length;
}

export async function spacesBackfillStatus(
  env: Env,
  did: string
): Promise<SpacesBackfillStatus | null> {
  const row = await env.DB.prepare(
    `SELECT phase, written, deleted, started_at, finished_at, next_run_at, stalled, last_error
       FROM spaces_backfill_runs WHERE user_did = ?`
  )
    .bind(did)
    .first<{
      phase: 'scan' | 'write';
      written: number;
      deleted: number;
      started_at: number;
      finished_at: number | null;
      next_run_at: number;
      stalled: number;
      last_error: string | null;
    }>();
  if (!row) return null;
  return {
    phase: row.phase,
    written: row.written,
    deleted: row.deleted,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    nextRunAt: row.next_run_at,
    stalled: !!row.stalled,
    lastError: row.last_error,
  };
}

/**
 * How many of the reader's mirrored saves the space holds, as far as Skyreader
 * knows (a record there, current or not), out of how many it should. Backed
 * saves (record_uri NULL) are never mirrored, so they count toward neither.
 */
export async function spacesBackupCounts(
  env: Env,
  did: string
): Promise<{ total: number; backedUp: number; excluded: number }> {
  // Only saves with a record uri become space records. The rest are saves left
  // behind by a Semble or Margin backup that was turned off; Settings says so
  // rather than counting them as backed up or as waiting.
  const row = await env.DB.prepare(
    `SELECT SUM(CASE WHEN s.record_uri IS NOT NULL THEN 1 ELSE 0 END) AS total,
            SUM(CASE WHEN s.record_uri IS NOT NULL AND EXISTS (
              SELECT 1 FROM spaces_mirror_state m WHERE m.user_did = s.user_did AND m.rkey = s.rkey
            ) THEN 1 ELSE 0 END) AS backed_up,
            SUM(CASE WHEN s.record_uri IS NULL THEN 1 ELSE 0 END) AS excluded
       FROM saved_articles s WHERE s.user_did = ?`
  )
    .bind(did)
    .first<{ total: number | null; backed_up: number | null; excluded: number | null }>();
  return {
    total: row?.total ?? 0,
    backedUp: row?.backed_up ?? 0,
    excluded: row?.excluded ?? 0,
  };
}

/** One hop of a reader's chain: claim it, do a budget's worth of work, queue the next. */
export async function runSpacesBackfill(
  env: Env,
  job: Hop,
  now = Date.now(),
  injected?: BackfillDeps
): Promise<void> {
  if (!spacesSavesEnabled(env)) return;
  const { did, token, seq } = job;
  const run = await env.DB.prepare(
    `SELECT token, seq, phase, list_cursor, after_id, next_run_at, stalled, finished_at
       FROM spaces_backfill_runs WHERE user_did = ?`
  )
    .bind(did)
    .first<RunRow>();
  if (!run || run.token !== token || run.seq !== seq || run.finished_at !== null) return;

  const waiting = run.next_run_at > now + 1000;
  const claimed = await env.DB.prepare(
    `UPDATE spaces_backfill_runs SET seq = seq + 1, claimed_at = ?, next_run_at = ?
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(now, waiting ? run.next_run_at : now, did, token, seq)
    .run();
  if (!claimed.meta.changes) return; // another delivery got here first
  const hop: Hop = { did, token, seq: seq + 1 };
  if (waiting) {
    // Still inside a wait longer than one message could be held back.
    await schedule(env, hop, run.next_run_at, now);
    return;
  }

  try {
    const deps = injected ?? (await liveDeps(env, did));
    // Given a client, resolveSavedSpace reads only the session's DID.
    const resolved = await resolveSavedSpace({ did } as Session, deps.client);
    if (!resolved.space) {
      if (resolved.status === 'unsupported') {
        // This PDS has no Spaces. Nothing to retry; the pass ends here.
        await finish(env, hop, now, 'unsupported');
        return;
      }
      throw new Error(`saved-space unavailable (${resolved.status})`);
    }
    const outcome =
      run.phase === 'scan'
        ? await scanHop(env, deps, hop, resolved.space, run.list_cursor, now)
        : await writeHop(env, deps, hop, resolved.space, run.after_id, now);
    if (outcome.finished) {
      await finish(env, hop, now, null);
      return;
    }
    const pace = Math.ceil((outcome.points / BACKFILL_POINTS_PER_HOUR) * 3600);
    const wait = Math.max(outcome.pauseSeconds ?? 0, pace);
    await schedule(env, hop, now + wait * 1000, now, { succeeded: true });
  } catch (error) {
    await failedHop(env, hop, now, error);
  }
}

async function liveDeps(env: Env, did: string): Promise<BackfillDeps> {
  const session = await getBackgroundSession(env, did, (granted) =>
    grantsScopes(granted, [SAVED_SPACE_SCOPE], did)
  );
  if (!session) throw new Error('no session with the space scope');
  const pds = createPDSClient(session);
  return { client: new SpacesClient(sessionCall(pds)), rateLimit: () => pds.rateLimit };
}

interface HopOutcome {
  /** Write points spent (refused writes count: a PDS may still charge them). */
  points: number;
  /** Set when the PDS's budget is low or it refused a write: seconds until it resets. */
  pauseSeconds?: number;
  /** The whole pass is done. */
  finished?: boolean;
}

/** Seconds to wait before writing more, or null while the PDS's budget has room. */
export function budgetPauseSeconds(rl: PdsRateLimit | null, now = Date.now()): number | null {
  if (!rl || rl.resetAt <= now || rl.remaining > rl.limit * RESERVE_SHARE) return null;
  return Math.max(1, Math.ceil((rl.resetAt - now) / 1000));
}

function refusedPause(deps: BackfillDeps, now: number): number {
  return budgetPauseSeconds(deps.rateLimit(), now) ?? 60;
}

function isRateLimited(error: unknown): boolean {
  return error instanceof SpaceXrpcError && error.status === 429;
}

/**
 * A 400 about this save (an invalid record, say), as opposed to the space being
 * gone, or the session or the PDS failing (401, 403, 5xx, no answer).
 */
function isRefusedForTheSave(error: unknown): boolean {
  return error instanceof SpaceXrpcError && error.status === 400 && !isSpaceNotFound(error);
}

/**
 * Scan: list the space a page at a time, note each record's CID, and delete the
 * records whose save is gone from D1. A page whose deletes ran out of budget is
 * read again next hop (its deleted records are gone by then, so nothing repeats).
 */
async function scanHop(
  env: Env,
  deps: BackfillDeps,
  hop: Hop,
  space: string,
  startCursor: string | null,
  now: number
): Promise<HopOutcome> {
  let cursor = startCursor ?? undefined;
  let points = 0;
  for (let page = 0; page < SCAN_PAGES_PER_HOP; page++) {
    const listing = await deps.client.listRecords({
      space,
      repo: hop.did,
      collection: SAVED_COLLECTION,
      limit: 100,
      cursor,
    });
    const rkeys = listing.records.map((r) => r.rkey);
    const saved = new Set(
      rkeys.length === 0
        ? []
        : (
            await env.DB.prepare(
              `SELECT rkey FROM saved_articles
                WHERE user_did = ? AND record_uri IS NOT NULL
                  AND rkey IN (SELECT value FROM json_each(?))`
            )
              .bind(hop.did, JSON.stringify(rkeys))
              .all<{ rkey: string }>()
          ).results.map((r) => r.rkey)
    );
    const kept = listing.records.filter((r) => saved.has(r.rkey));
    if (kept.length > 0) {
      await env.DB.prepare(
        `INSERT INTO spaces_mirror_state (user_did, rkey, cid)
         SELECT ?, json_extract(value, '$.rkey'), json_extract(value, '$.cid') FROM json_each(?)
          WHERE true -- (an upsert after SELECT needs a WHERE to parse)
         ON CONFLICT(user_did, rkey) DO UPDATE SET cid = excluded.cid`
      )
        .bind(hop.did, JSON.stringify(kept.map((r) => ({ rkey: r.rkey, cid: r.cid }))))
        .run();
    }

    const orphans = rkeys.filter((rkey) => !saved.has(rkey));
    let deleted = 0;
    for (const rkey of orphans) {
      const pause = budgetPauseSeconds(deps.rateLimit(), now);
      if (points + DELETE_POINTS > HOP_POINTS || pause !== null) {
        await bump(env, hop, { deleted });
        // Re-read this page next hop: keep the cursor where the page started.
        await saveCursor(env, hop, { list_cursor: cursor ?? null });
        return { points, pauseSeconds: pause ?? undefined };
      }
      points += DELETE_POINTS;
      try {
        await deps.client.deleteRecord({
          space,
          repo: hop.did,
          collection: SAVED_COLLECTION,
          rkey,
        });
        deleted++;
      } catch (error) {
        if (isRateLimited(error)) {
          await bump(env, hop, { deleted });
          await saveCursor(env, hop, { list_cursor: cursor ?? null });
          return { points, pauseSeconds: refusedPause(deps, now) };
        }
        log.warn('spaces_backfill_delete_failed', { rkey, ...serializeError(error) });
      }
    }
    await bump(env, hop, { deleted });

    // A cursor that doesn't move would page the same records forever.
    if (listing.cursor && listing.cursor === cursor) {
      log.warn('spaces_backfill_cursor_stuck', { cursor });
    }
    if (!listing.cursor || listing.records.length === 0 || listing.cursor === cursor) {
      // The space is fully read: on to writing what's missing.
      await saveCursor(env, hop, { phase: 'write', list_cursor: null, after_id: 0 });
      return { points };
    }
    cursor = listing.cursor;
    await saveCursor(env, hop, { list_cursor: cursor });
  }
  return { points };
}

/**
 * Write: walk the reader's mirrored saves by id and put each one whose record
 * the space doesn't hold as D1 would write it now (missing, or a stale title or
 * word count). A save the PDS refuses for its own reasons is skipped, and the
 * next pass tries it again.
 */
async function writeHop(
  env: Env,
  deps: BackfillDeps,
  hop: Hop,
  space: string,
  afterId: number,
  now: number
): Promise<HopOutcome> {
  const rows = (
    await env.DB.prepare(
      `SELECT s.id AS id, ${SAVED_ROW_COLUMNS.split(', ')
        .map((c) => `s.${c} AS ${c}`)
        .join(', ')}, m.cid AS mirrored_cid
         FROM saved_articles s
         LEFT JOIN spaces_mirror_state m ON m.user_did = s.user_did AND m.rkey = s.rkey
        WHERE s.user_did = ? AND s.record_uri IS NOT NULL AND s.id > ?
        ORDER BY s.id LIMIT ?`
    )
      .bind(hop.did, afterId, WRITE_ROWS_PER_HOP)
      .all<SavedRowForSpace & { id: number; mirrored_cid: string | null }>()
  ).results;
  if (rows.length === 0) return { points: 0, finished: true };

  let points = 0;
  let written = 0;
  /** Writes refused for a reason that isn't the save's: a 5xx, or no answer at all. */
  let failed = 0;
  let lastHandled = afterId;
  for (const row of rows) {
    const record = savedRowToSpaceRecord(row);
    const cid = await recordCid(record as unknown as CborValue);
    if (cid !== row.mirrored_cid) {
      const pause = budgetPauseSeconds(deps.rateLimit(), now);
      if (points + PUT_POINTS > HOP_POINTS || pause !== null) {
        await bump(env, hop, { written });
        await saveCursor(env, hop, { after_id: lastHandled });
        return { points, pauseSeconds: pause ?? undefined };
      }
      points += PUT_POINTS;
      try {
        const put = await deps.client.putRecord({
          space,
          repo: hop.did,
          collection: SAVED_COLLECTION,
          rkey: row.rkey,
          record: record as unknown as Record<string, unknown>,
        });
        await noteMirrored(env, hop.did, row.rkey, put.cid || cid);
        written++;
      } catch (error) {
        if (isRateLimited(error)) {
          await bump(env, hop, { written });
          await saveCursor(env, hop, { after_id: lastHandled });
          return { points, pauseSeconds: refusedPause(deps, now) };
        }
        if (isSpaceNotFound(error)) {
          // The space went away mid-pass: the next hop's resolve recreates it.
          evictSpaceCapability(hop.did);
          throw error;
        }
        // A 400 is about this save: skip it, and let a later pass try again.
        // Anything else counts against the PDS.
        if (!isRefusedForTheSave(error)) failed++;
        log.warn('spaces_backfill_put_failed', { rkey: row.rkey, ...serializeError(error) });
      }
    }
    lastHandled = row.id;
  }
  // Several writes failed and none went through, not for the budget and not for
  // the saves: the PDS is down. Back off without moving past them.
  if (written === 0 && failed >= 2) throw new Error('every write in the hop failed');
  await bump(env, hop, { written });
  await saveCursor(env, hop, { after_id: lastHandled });
  return { points };
}

/** Move the pass's cursors, if the chain is still this one. */
async function saveCursor(
  env: Env,
  hop: Hop,
  fields: { phase?: 'scan' | 'write'; list_cursor?: string | null; after_id?: number }
): Promise<void> {
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, value] of Object.entries(fields)) {
    sets.push(`${key} = ?`);
    values.push(value as string | number | null);
  }
  await env.DB.prepare(
    `UPDATE spaces_backfill_runs SET ${sets.join(', ')}
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(...values, hop.did, hop.token, hop.seq)
    .run();
}

async function bump(env: Env, hop: Hop, counts: { written?: number; deleted?: number }) {
  if (!counts.written && !counts.deleted) return;
  await env.DB.prepare(
    `UPDATE spaces_backfill_runs SET written = written + ?, deleted = deleted + ?
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(counts.written ?? 0, counts.deleted ?? 0, hop.did, hop.token, hop.seq)
    .run();
}

async function finish(env: Env, hop: Hop, now: number, lastError: string | null) {
  await env.DB.prepare(
    `UPDATE spaces_backfill_runs SET finished_at = ?, claimed_at = NULL, last_error = ?
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(now, lastError, hop.did, hop.token, hop.seq)
    .run();
  log.info('spaces_backfill_finished', { lastError });
}

/** A hop that failed outright: try again later, or stop after too many in a row. */
async function failedHop(env: Env, hop: Hop, now: number, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const row = await env.DB.prepare(
    `UPDATE spaces_backfill_runs SET failures = failures + 1, last_error = ?
      WHERE user_did = ? AND token = ? AND seq = ? RETURNING failures`
  )
    .bind(message.slice(0, 300), hop.did, hop.token, hop.seq)
    .first<{ failures: number }>();
  if (!row) return; // replaced meanwhile
  log.warn('spaces_backfill_hop_failed', { failures: row.failures, ...serializeError(error) });
  if (row.failures >= MAX_FAILED_HOPS) {
    await env.DB.prepare(
      `UPDATE spaces_backfill_runs SET stalled = 1, claimed_at = NULL
        WHERE user_did = ? AND token = ? AND seq = ?`
    )
      .bind(hop.did, hop.token, hop.seq)
      .run();
    return;
  }
  const wait = Math.min(FAILED_HOP_BACKOFF_MS * 2 ** (row.failures - 1), MAX_FAILED_HOP_BACKOFF_MS);
  await schedule(env, hop, now + wait, now);
}

/** Queue the chain's next hop for `at`, if the chain is still this one. */
async function schedule(
  env: Env,
  hop: Hop,
  at: number,
  now: number,
  { succeeded = false } = {}
): Promise<void> {
  const updated = await env.DB.prepare(
    `UPDATE spaces_backfill_runs
        SET next_run_at = ?, claimed_at = NULL,
            failures = CASE WHEN ? THEN 0 ELSE failures END,
            last_error = CASE WHEN ? THEN NULL ELSE last_error END
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(at, succeeded ? 1 : 0, succeeded ? 1 : 0, hop.did, hop.token, hop.seq)
    .run();
  if (!updated.meta.changes) return;
  const delaySeconds = Math.min(Math.max(0, Math.ceil((at - now) / 1000)), MAX_QUEUE_DELAY_SECONDS);
  await enqueueJobs(env, [{ type: 'spaces.backfill', ...hop }], { delaySeconds });
}
