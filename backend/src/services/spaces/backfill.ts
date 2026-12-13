// atproto Spaces: bring a reader's whole Saved list into their personal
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
import {
  isRefusedForTheRecord,
  isSpaceNotFound,
  isSpaceRateLimited,
  sessionCall,
} from './transport';
import { SAVED_COLLECTION } from './refs';
import { savedRowToSpaceRecord, spaceRecordToSavedRow, type SavedRowForSpace } from './record';
import { savedUrlKey } from '../semble-connections';
import { dropFromTrashStatement, trashSavesStatement } from '../saved-trash';
import { removeSavedFromCollections } from '../../routes/shelf';
import { markShelfLinkDirty } from '../shelf-link';
import { isValidRkey } from '../../utils/validation';
import {
  SAVED_ROW_COLUMNS,
  evictSpaceCapability,
  noteMirrored,
  noteRetracted,
  resolveSavedSpace,
} from './mirror';
import { nativeRecordUris } from '../backing/native-uris';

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

type Phase = 'scan' | 'settle' | 'write';

interface RunRow {
  token: string;
  seq: number;
  phase: Phase;
  started_at: number;
  synced_at: number | null;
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
  phase: Phase;
  /** records put into the space */
  written: number;
  /** records deleted from the space (their save was deleted here) */
  deleted: number;
  /** saves another app wrote, brought into D1 */
  imported: number;
  /** saves another app edited, pulled into D1 */
  pulled: number;
  /** saves deleted from D1 (another app deleted their record) */
  removed: number;
  startedAt: number;
  finishedAt: number | null;
  /** epoch ms the next hop runs */
  nextRunAt: number;
  stalled: boolean;
  lastError: string | null;
  /** When a pass last ran to the end: set, a pass under way is a repeat (another app's changes). */
  syncedAt: number | null;
}

/**
 * Start a pass for the reader unless one is under way. `restart` starts a new
 * pass even over a finished or running one (the dev route's "run it again").
 * Without it, a reader already backfilled once is left alone here: the live
 * mirror writes new saves and removals, and `maybePullSaves` runs the passes
 * that bring other apps' changes in and send edits out. `pull` is that one's
 * restart, without the scan of the reader's saves a restart starts with.
 */
export async function startSpacesBackfill(
  env: Env,
  did: string,
  now = Date.now(),
  { restart = false, firstOnly = false, pull = false } = {}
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
    await enqueueJobs(env, [{ type: 'spaces.backfill', did, token, seq: 0 }]);
    return { started: true };
  }
  const run = await env.DB.prepare(
    'SELECT next_run_at, stalled, finished_at FROM spaces_backfill_runs WHERE user_did = ?'
  )
    .bind(did)
    .first<{ next_run_at: number; stalled: number; finished_at: number | null }>();
  if (run && !restart && !pull) {
    // Under way, finished, or stopped after failing for days: none of these is
    // started over by a save (a stalled pass waits for the dev route's restart).
    const live = run.finished_at === null && !run.stalled && run.next_run_at > now - STALE_RUN_MS;
    if (live || run.finished_at !== null || run.stalled) return { started: false };
  }
  // A full pass: saves left from a Semble or Margin backup, now native, join
  // it. Only here, not on every save's start check, as it scans the reader's
  // saves.
  if (restart && !pull) await nativeRecordUris(env, did).run();
  const token = crypto.randomUUID();
  // The mirror state is kept: it's what tells the next scan which records
  // Skyreader wrote (and which ones another app did). `synced_at` is kept too.
  await env.DB.prepare(
    `INSERT INTO spaces_backfill_runs (user_did, token, next_run_at, started_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_did) DO UPDATE SET token = excluded.token, seq = 0, phase = 'scan',
       list_cursor = NULL, after_id = 0, next_run_at = excluded.next_run_at, claimed_at = NULL,
       failures = 0, stalled = 0, written = 0, deleted = 0, imported = 0, pulled = 0,
       removed = 0, started_at = excluded.started_at, finished_at = NULL, last_error = NULL`
  )
    .bind(did, token, now, now)
    .run();
  await enqueueJobs(env, [{ type: 'spaces.backfill', did, token, seq: 0 }]);
  return { started: true };
}

/** How often a device loading its saves has Skyreader look at the space again. */
export const SAVES_PULL_INTERVAL_MS = 30 * 60_000;
/** How often a reader whose PDS had no Spaces is checked again. */
export const SAVES_UNSUPPORTED_RETRY_MS = 24 * 60 * 60_000;

/**
 * A device loading its saves: run another pass over the space, at most every
 * half hour, so what other apps added, edited or removed there comes in, and
 * edits made here go out. Only after a first pass has finished (that one is
 * started by the first save and by Settings), never over one under way or
 * stalled, and only while saves are kept on Skyreader: a reader backing them
 * with Semble or Margin has nothing mirrored. Call inside `ctx.waitUntil`;
 * never throws.
 */
export async function maybePullSaves(
  env: Env,
  session: Pick<Session, 'did' | 'grantedScopes'>,
  now = Date.now()
): Promise<void> {
  if (!grantsScopes(session.grantedScopes, [SAVED_SPACE_SCOPE], session.did)) return;
  try {
    const run = await env.DB.prepare(
      `SELECT started_at, finished_at, stalled, synced_at, last_error
         FROM spaces_backfill_runs WHERE user_did = ?`
    )
      .bind(session.did)
      .first<{
        started_at: number;
        finished_at: number | null;
        stalled: number;
        synced_at: number | null;
        last_error: string | null;
      }>();
    if (!run) return;
    // A pull that stalled is tried again, so one bad stretch doesn't end the
    // pulls for good; a first pass that stalled waits for Settings' "Try again".
    const due = run.stalled ? run.synced_at !== null : run.finished_at !== null;
    if (!due) return;
    // A PDS without Spaces may gain them, but not by the half hour.
    const interval =
      run.last_error === 'unsupported' ? SAVES_UNSUPPORTED_RETRY_MS : SAVES_PULL_INTERVAL_MS;
    if (now - run.started_at < interval) return;
    // Loaded here, not at the top: routes/settings imports this module.
    const { getUserSettings } = await import('../../routes/settings');
    const settings = await getUserSettings(env, session.did);
    if (settings.backing.provider !== 'skyreader') return;
    // Claimed by moving started_at, so two loads at once start one pass.
    const claimed = await env.DB.prepare(
      `UPDATE spaces_backfill_runs SET started_at = ?
        WHERE user_did = ? AND started_at = ? AND stalled = ?
          AND (finished_at IS NOT NULL OR stalled = 1)`
    )
      .bind(now, session.did, run.started_at, run.stalled)
      .run();
    if (!claimed.meta.changes) return;
    await startSpacesBackfill(env, session.did, now, { pull: true });
  } catch (error) {
    log.warn('spaces_saves_pull_failed', serializeError(error));
  }
}

/** The cron's pass: start again any chain that went quiet (a lost message, a hop that died). */
export async function restartStaleSpacesBackfills(env: Env, now = Date.now()): Promise<number> {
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
    `SELECT phase, written, deleted, imported, pulled, removed, started_at, finished_at,
            next_run_at, stalled, last_error, synced_at
       FROM spaces_backfill_runs WHERE user_did = ?`
  )
    .bind(did)
    .first<{
      phase: Phase;
      written: number;
      deleted: number;
      imported: number;
      pulled: number;
      removed: number;
      started_at: number;
      finished_at: number | null;
      next_run_at: number;
      stalled: number;
      last_error: string | null;
      synced_at: number | null;
    }>();
  if (!row) return null;
  return {
    phase: row.phase,
    written: row.written,
    deleted: row.deleted,
    imported: row.imported,
    pulled: row.pulled,
    removed: row.removed,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    nextRunAt: row.next_run_at,
    stalled: !!row.stalled,
    lastError: row.last_error,
    syncedAt: row.synced_at,
  };
}

/**
 * How many of the reader's mirrored saves the space holds, as far as Skyreader
 * knows (a record there, current or not), out of how many it should. Backed
 * saves (record_uri NULL) are never mirrored, so they count toward neither;
 * unlinking gives them a record uri (disableBacking), so `excluded` is only
 * ever non-zero while the Saved list is backed.
 */
export async function spacesBackupCounts(
  env: Env,
  did: string
): Promise<{ total: number; backedUp: number; excluded: number }> {
  // Only saves with a record uri become space records. The rest are saves held
  // in a Semble or Margin collection; Settings says so rather than counting
  // them as backed up or as waiting. Uploaded PDFs and EPUBs are saves like any
  // other here (with no web address).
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
  const { did, token, seq } = job;
  const run = await env.DB.prepare(
    `SELECT token, seq, phase, started_at, synced_at, list_cursor, after_id, next_run_at,
            stalled, finished_at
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
    // Saves moved to Semble or Margin since the pass began: they're a public
    // collection now, and nothing of theirs belongs in the space.
    const { getUserSettings } = await import('../../routes/settings');
    if ((await getUserSettings(env, did)).backing.provider !== 'skyreader') {
      await finish(env, hop, now, 'backed');
      return;
    }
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
        ? await scanHop(env, deps, hop, resolved.space, run, now)
        : run.phase === 'settle'
          ? await settleHop(env, hop, run)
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

/** Records a hop may fetch whole (getRecord, one subrequest each) to import or pull. */
const SCAN_FETCHES_PER_HOP = 100;

/** Saves the settle phase deletes per hop (each is a handful of D1 statements and R2 calls). */
const SETTLE_ROWS_PER_HOP = 50;

/**
 * A scan that finds every agreed record gone, or more than this share of them
 * (and more than MASS_DELETE_FLOOR), doesn't delete their saves: a space that
 * was reset or recreated (resolveSavedSpace recreates a missing one) looks
 * exactly like that, and the saves are put back instead. Holding wrongly costs
 * a reader a deletion made elsewhere; deleting wrongly costs them their saves.
 */
const MASS_DELETE_SHARE = 0.25;
const MASS_DELETE_FLOOR = 2;

const SAVE_INSERT_COLUMNS =
  'user_did, rkey, record_uri, url, url_key, title, author, description, content_type, domain, image, word_count, published_at, saved_at, created_at, source, item_guid, updated_at';

/**
 * Scan: list the space a page at a time and reconcile each record with D1 and
 * the mirror state (what the two last agreed on):
 *   - agreed and unchanged: note it was seen;
 *   - changed since we agreed (another app edited it): pull it into D1;
 *   - no save, no agreement (another app wrote it): import it as a save;
 *   - agreed but the save is gone (deleted here): delete the record;
 *   - a save with no agreement (first pass, or a write we never heard back
 *     from): agreed if the two match, otherwise left for the write phase.
 * A page cut short by the budget is read again next hop; each case is
 * idempotent once handled, so nothing repeats.
 */
async function scanHop(
  env: Env,
  deps: BackfillDeps,
  hop: Hop,
  space: string,
  run: RunRow,
  now: number
): Promise<HopOutcome> {
  let cursor = run.list_cursor ?? undefined;
  let points = 0;
  let fetches = 0;
  for (let page = 0; page < SCAN_PAGES_PER_HOP; page++) {
    let listing;
    try {
      listing = await deps.client.listRecords({
        space,
        repo: hop.did,
        collection: SAVED_COLLECTION,
        limit: 100,
        cursor,
      });
    } catch (error) {
      // The space went away: the next hop's resolve recreates it (and the
      // guards in endScan keep an empty new space from deleting saves).
      if (isSpaceNotFound(error)) evictSpaceCapability(hop.did);
      throw error;
    }
    const rkeys = JSON.stringify(listing.records.map((r) => r.rkey));
    const [saves, agreed] =
      listing.records.length === 0
        ? [new Map<string, SavedRowForSpace>(), new Map<string, string>()]
        : await Promise.all([
            env.DB.prepare(
              `SELECT ${SAVED_ROW_COLUMNS} FROM saved_articles
                WHERE user_did = ? AND record_uri IS NOT NULL
                  AND rkey IN (SELECT value FROM json_each(?))`
            )
              .bind(hop.did, rkeys)
              .all<SavedRowForSpace>()
              .then((r) => new Map(r.results.map((row) => [row.rkey, row]))),
            env.DB.prepare(
              `SELECT rkey, cid FROM spaces_mirror_state
                WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))`
            )
              .bind(hop.did, rkeys)
              .all<{ rkey: string; cid: string }>()
              .then((r) => new Map(r.results.map((row) => [row.rkey, row.cid]))),
          ]);

    const counts: Required<Pick<Counts, 'deleted' | 'imported' | 'pulled'>> = {
      deleted: 0,
      imported: 0,
      pulled: 0,
    };
    // Settled with one statement each per page, not one per record: a hop
    // reads up to 2,000 records against a 1,000-statement invocation.
    const seen: string[] = [];
    const matched: { rkey: string; cid: string }[] = [];
    const flush = async () => {
      await markSeen(env, hop.did, seen, now);
      await noteAgreed(env, hop.did, matched, now);
      seen.length = 0;
      matched.length = 0;
    };
    const cutShort = async (pauseSeconds?: number): Promise<HopOutcome> => {
      await flush();
      await bump(env, hop, counts);
      // Re-read this page next hop: keep the cursor where the page started.
      await saveCursor(env, hop, { list_cursor: cursor ?? null });
      return { points, pauseSeconds };
    };

    for (const listed of listing.records) {
      const save = saves.get(listed.rkey);
      const agreedCid = agreed.get(listed.rkey);
      // Listed, so not gone, whatever happens to it below (a failed fetch, an
      // unreadable edit, a failed delete): only a record the listing never
      // returns can count as deleted elsewhere.
      if (agreedCid !== undefined) seen.push(listed.rkey);

      if (save && agreedCid === listed.cid) continue;
      if (save && agreedCid === undefined) {
        const d1Cid = await recordCid(savedRowToSpaceRecord(save) as unknown as CborValue);
        // The same record on both sides: agreed. Otherwise D1's goes out in the
        // write phase (a first pass has no history to say which side moved).
        if (d1Cid === listed.cid) matched.push({ rkey: listed.rkey, cid: d1Cid });
        continue;
      }
      if (!save && agreedCid !== undefined) {
        // Deleted here since the two agreed: delete it there.
        const pause = budgetPauseSeconds(deps.rateLimit(), now);
        if (points + DELETE_POINTS > HOP_POINTS || pause !== null) {
          return cutShort(pause ?? undefined);
        }
        points += DELETE_POINTS;
        try {
          await deps.client.deleteRecord({
            space,
            repo: hop.did,
            collection: SAVED_COLLECTION,
            rkey: listed.rkey,
          });
          await noteRetracted(env, hop.did, [listed.rkey]);
          counts.deleted++;
        } catch (error) {
          if (isSpaceRateLimited(error)) return cutShort(refusedPause(deps, now));
          log.warn('spaces_backfill_delete_failed', {
            rkey: listed.rkey,
            ...serializeError(error),
          });
        }
        continue;
      }

      // Written (no save) or edited (a save, agreed on another CID) by another
      // app: bring the record into D1. Reads cost nothing against the write
      // budget, but each is a subrequest.
      if (fetches >= SCAN_FETCHES_PER_HOP) return cutShort();
      fetches++;
      let value = listed.value;
      let cid = listed.cid;
      if (!value) {
        try {
          const fetched = await deps.client.getRecord({
            space,
            repo: hop.did,
            collection: SAVED_COLLECTION,
            rkey: listed.rkey,
          });
          value = fetched.value;
          cid = fetched.cid || cid;
        } catch (error) {
          log.warn('spaces_backfill_get_failed', { rkey: listed.rkey, ...serializeError(error) });
          continue;
        }
      }
      const row = spaceRecordToSavedRow(listed.rkey, value, save?.source === 'upload');
      if (!row) {
        // Not a save we can keep (no date, nothing to point at): leave it be.
        log.warn('spaces_backfill_unreadable_record', { rkey: listed.rkey });
        continue;
      }
      // A pull keeps the save's URL and source (see pullIntoSave), so what D1
      // maps to afterwards is the record's fields over those two.
      // An upload keeps its kind too: its file is a PDF or an EPUB whatever the record says.
      const after = save
        ? {
            ...row,
            url: save.url,
            source: save.source,
            ...(save.source === 'upload' ? { content_type: save.content_type } : {}),
          }
        : row;
      const d1Cid = await recordCid(savedRowToSpaceRecord(after) as unknown as CborValue);
      if (save) {
        // Only over the agreement this page read: a live write that landed
        // since (Skyreader's own edit) is newer than the listing.
        if (!(await pullIntoSave(env, hop.did, row, agreedCid!))) continue;
        counts.pulled++;
      } else if (await importSave(env, hop.did, row, now)) {
        counts.imported++;
      } else {
        // Already saved here under another rkey (the same URL): not imported,
        // and not deleted either (it isn't Skyreader's). Looked at again next pass.
        continue;
      }
      await noteMirrored(env, hop.did, listed.rkey, cid, d1Cid, now);
    }
    await flush();
    await bump(env, hop, counts);

    // A cursor that doesn't move would page the same records forever.
    if (listing.cursor && listing.cursor === cursor) {
      log.warn('spaces_backfill_cursor_stuck', { cursor });
    }
    if (!listing.cursor) {
      // The whole space has been read.
      await endScan(env, hop, run);
      return { points };
    }
    if (listing.records.length === 0 || listing.cursor === cursor) {
      // The listing stopped short of its end, so what it didn't return may
      // still be there: delete nothing on its account, and write what's missing.
      log.warn('spaces_backfill_scan_incomplete', { cursor });
      await saveCursor(env, hop, { phase: 'write', list_cursor: null, after_id: 0 });
      return { points };
    }
    cursor = listing.cursor;
    await saveCursor(env, hop, { list_cursor: cursor });
  }
  return { points };
}

async function markSeen(env: Env, did: string, rkeys: string[], now: number) {
  if (rkeys.length === 0) return;
  await env.DB.prepare(
    `UPDATE spaces_mirror_state SET seen_at = ?
      WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))`
  )
    .bind(now, did, JSON.stringify(rkeys))
    .run();
}

/** Saves whose record already matched D1 (both CIDs the same), agreed in one statement. */
async function noteAgreed(
  env: Env,
  did: string,
  rows: { rkey: string; cid: string }[],
  now: number
) {
  if (rows.length === 0) return;
  await env.DB.prepare(
    `INSERT INTO spaces_mirror_state (user_did, rkey, cid, d1_cid, seen_at)
     SELECT ?, json_extract(value, '$.rkey'), json_extract(value, '$.cid'),
            json_extract(value, '$.cid'), ?
       FROM json_each(?)
      WHERE true -- (an upsert after SELECT needs a WHERE to parse)
     ON CONFLICT(user_did, rkey) DO UPDATE
       SET cid = excluded.cid, d1_cid = excluded.d1_cid, seen_at = excluded.seen_at`
  )
    .bind(did, now, JSON.stringify(rows))
    .run();
}

/**
 * An edit another app made, onto the save's metadata. The URL and source stay
 * (a URL change would be a different save, and the source says how it was made
 * here); so do the article body, notes and the rest, and an upload's kind (its
 * file is what it is).
 */
async function pullIntoSave(
  env: Env,
  did: string,
  row: SavedRowForSpace,
  agreedCid: string
): Promise<boolean> {
  const updated = await env.DB.prepare(
    `UPDATE saved_articles
        SET title = ?, author = ?, description = ?,
            content_type = CASE WHEN source = 'upload' THEN content_type ELSE ? END,
            domain = ?, image = ?,
            word_count = ?, published_at = ?, saved_at = ?, item_guid = ?, updated_at = ?
      WHERE user_did = ? AND rkey = ?
        AND EXISTS (SELECT 1 FROM spaces_mirror_state m
                     WHERE m.user_did = saved_articles.user_did AND m.rkey = saved_articles.rkey
                       AND m.cid = ?)`
  )
    .bind(
      row.title,
      row.author,
      row.description,
      row.content_type,
      row.domain,
      row.image,
      row.word_count,
      row.published_at,
      row.saved_at,
      row.item_guid,
      Date.now(),
      did,
      row.rkey,
      agreedCid
    )
    .run();
  return updated.meta.changes > 0;
}

/** A save another app made. False when this reader already has the URL saved. */
async function importSave(env: Env, did: string, row: SavedRowForSpace, now: number) {
  // Skyreader's routes take TID-shaped rkeys only; a save with any other
  // couldn't be edited or deleted here.
  if (!isValidRkey(row.rkey)) return false;
  // An upload in the trash under this key keeps it: its file is the upload's,
  // not a page's, so it comes back only when the reader puts it back.
  const trashedUpload = await env.DB.prepare(
    `SELECT 1 FROM saved_trash
      WHERE user_did = ? AND rkey = ? AND json_extract(row_json, '$.source') = 'upload'`
  )
    .bind(did, row.rkey)
    .first();
  if (trashedUpload) return false;
  const urlKey = row.url ? savedUrlKey(row.url) || null : null;
  if (urlKey) {
    const existing = await env.DB.prepare(
      'SELECT 1 FROM saved_articles WHERE user_did = ? AND (url_key = ? OR url = ?) LIMIT 1'
    )
      .bind(did, urlKey, row.url)
      .first();
    if (existing) return false;
  } else if (row.item_guid) {
    const existing = await env.DB.prepare(
      'SELECT 1 FROM saved_articles WHERE user_did = ? AND item_guid = ? LIMIT 1'
    )
      .bind(did, row.item_guid)
      .first();
    if (existing) return false;
  }
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO saved_articles (${SAVE_INSERT_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      did,
      row.rkey,
      `at://${did}/${SAVED_COLLECTION}/${row.rkey}`,
      row.url ?? '', // NOT NULL in D1: a feed item with no web URL is ''
      urlKey,
      row.title,
      row.author,
      row.description,
      row.content_type,
      row.domain,
      row.image,
      row.word_count,
      row.published_at,
      row.saved_at,
      now,
      row.source,
      row.item_guid,
      // Stamped, so devices that already hold the list pick it up
      // (GET /api/saved/updates): its saved_at may be older than what they have.
      // The time of the insert, not the hop's start: a hop can run past the
      // margin that route trails the clock by.
      Date.now()
    )
    .run();
  if (inserted.meta.changes === 0) return false;
  // Back under its old key: an entry in the trash from when another app
  // removed it no longer stands for anything.
  await dropFromTrashStatement(env, did, row.rkey).run();
  return true;
}

/**
 * The listing is done. Every agreed record it didn't see is gone from the space:
 * one whose save is gone too just drops its row; one whose save is here was
 * deleted by another app, and the settle phase deletes the save. Unless this is
 * the reader's first full pass (no history says Skyreader wrote those records),
 * or so many are gone that the space was more likely reset than pruned: then
 * the rows are dropped and the write phase puts the saves back.
 */
async function endScan(env: Env, hop: Hop, run: RunRow) {
  await env.DB.prepare(
    `DELETE FROM spaces_mirror_state
      WHERE user_did = ? AND seen_at < ?
        AND NOT EXISTS (SELECT 1 FROM saved_articles s
                         WHERE s.user_did = spaces_mirror_state.user_did
                           AND s.rkey = spaces_mirror_state.rkey AND s.record_uri IS NOT NULL)`
  )
    .bind(hop.did, run.started_at)
    .run();
  const tally = await env.DB.prepare(
    `SELECT COUNT(*) AS agreed, SUM(CASE WHEN seen_at < ? THEN 1 ELSE 0 END) AS gone
       FROM spaces_mirror_state WHERE user_did = ?`
  )
    .bind(run.started_at, hop.did)
    .first<{ agreed: number; gone: number | null }>();
  const gone = tally?.gone ?? 0;
  const agreed = tally?.agreed ?? 0;
  // Every agreed record gone is a reset space at any size; short of that, a
  // large share of a large library.
  const massDelete =
    gone === agreed || gone > Math.max(MASS_DELETE_FLOOR, agreed * MASS_DELETE_SHARE);
  if (gone > 0 && (run.synced_at === null || massDelete)) {
    log.warn('spaces_backfill_restoring_missing', {
      gone,
      agreed,
      firstPass: run.synced_at === null,
    });
    await env.DB.prepare('DELETE FROM spaces_mirror_state WHERE user_did = ? AND seen_at < ?')
      .bind(hop.did, run.started_at)
      .run();
    await saveCursor(env, hop, { phase: 'write', list_cursor: null, after_id: 0 });
    return;
  }
  await saveCursor(env, hop, {
    phase: gone > 0 ? 'settle' : 'write',
    list_cursor: null,
    after_id: 0,
  });
}

/**
 * Settle: take out the saves another app deleted (agreed records the scan didn't
 * find), without retracting anything (the record is already gone). Each goes to
 * the trash for 30 days (services/saved-trash.ts) with its files and snapshots
 * kept, so the reader can put it back. A save written to the space since the
 * scan began has a newer `seen_at`, so it's never mistaken for one.
 */
async function settleHop(env: Env, hop: Hop, run: RunRow): Promise<HopOutcome> {
  const gone = (
    await env.DB.prepare(
      `SELECT rkey FROM spaces_mirror_state WHERE user_did = ? AND seen_at < ? LIMIT ?`
    )
      .bind(hop.did, run.started_at, SETTLE_ROWS_PER_HOP)
      .all<{ rkey: string }>()
  ).results.map((r) => r.rkey);
  if (gone.length > 0) {
    const json = JSON.stringify(gone);
    // Re-checked in the statements themselves: a save written back since the
    // SELECT (the live mirror refreshes seen_at) stays. One batch, so the trash
    // holds exactly the rows deleted.
    const stillGone = `SELECT rkey FROM spaces_mirror_state
                        WHERE user_did = ? AND seen_at < ? AND rkey IN (SELECT value FROM json_each(?))`;
    const binds = [hop.did, run.started_at, json];
    // A Shelf collection linked to Semble/Margin is marked for its next sync
    // (no request here to run one in). Read before the trash takes the places.
    const linked = await env.DB.prepare(
      `SELECT DISTINCT i.collection_id FROM shelf_collection_items i
         JOIN shelf_collections c ON c.user_did = i.user_did AND c.id = i.collection_id
        WHERE i.user_did = ? AND c.link_uri IS NOT NULL
          AND i.saved_rkey IN (SELECT value FROM json_each(?))`
    )
      .bind(hop.did, json)
      .all<{ collection_id: string }>();
    const [, deletedRows] = await env.DB.batch([
      await trashSavesStatement(env, hop.did, stillGone, binds, Date.now()),
      env.DB.prepare(
        `DELETE FROM saved_articles WHERE user_did = ? AND rkey IN (${stillGone}) RETURNING rkey`
      ).bind(hop.did, ...binds),
    ]);
    const removed = (deletedRows.results as Array<{ rkey: string }>).map((r) => r.rkey);
    await removeSavedFromCollections(env, hop.did, removed);
    await markShelfLinkDirty(
      env,
      hop.did,
      linked.results.map((r) => r.collection_id)
    );
    await noteRetracted(env, hop.did, gone);
    await bump(env, hop, { removed: removed.length });
    log.info('spaces_backfill_removed_saves', { count: removed.length });
  }
  if (gone.length < SETTLE_ROWS_PER_HOP) {
    await saveCursor(env, hop, { phase: 'write', after_id: 0 });
  }
  return { points: 0 };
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
        .join(', ')}, m.d1_cid AS mirrored_cid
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
        // Only while this chain is still the pass: a pass restarted while this
        // hop ran has a later start, so an agreement noted here (seen before
        // it) would read as a record deleted elsewhere. Left unnoted, its scan
        // or write phase settles the record instead.
        if (!(await chainIsCurrent(env, hop))) return { points };
        await noteMirrored(env, hop.did, row.rkey, put.cid || cid, cid, now);
        written++;
      } catch (error) {
        if (isSpaceRateLimited(error)) {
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
        if (!isRefusedForTheRecord(error)) failed++;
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

async function chainIsCurrent(env: Env, hop: Hop): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT 1 FROM spaces_backfill_runs WHERE user_did = ? AND token = ? AND seq = ?'
  )
    .bind(hop.did, hop.token, hop.seq)
    .first();
  return row !== null;
}

/** Move the pass's cursors, if the chain is still this one. */
async function saveCursor(
  env: Env,
  hop: Hop,
  fields: { phase?: Phase; list_cursor?: string | null; after_id?: number }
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

type Counts = Partial<Record<'written' | 'deleted' | 'imported' | 'pulled' | 'removed', number>>;

async function bump(env: Env, hop: Hop, counts: Counts) {
  if (!Object.values(counts).some(Boolean)) return;
  await env.DB.prepare(
    `UPDATE spaces_backfill_runs
        SET written = written + ?, deleted = deleted + ?, imported = imported + ?,
            pulled = pulled + ?, removed = removed + ?
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(
      counts.written ?? 0,
      counts.deleted ?? 0,
      counts.imported ?? 0,
      counts.pulled ?? 0,
      counts.removed ?? 0,
      hop.did,
      hop.token,
      hop.seq
    )
    .run();
}

async function finish(env: Env, hop: Hop, now: number, lastError: string | null) {
  // A pass that ran to the end leaves the two sides agreed: from here on, a
  // record the space lacks was deleted there (see the settle phase).
  await env.DB.prepare(
    `UPDATE spaces_backfill_runs SET finished_at = ?, claimed_at = NULL, last_error = ?,
            synced_at = CASE WHEN ? IS NULL THEN ? ELSE synced_at END
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(now, lastError, lastError, now, hop.did, hop.token, hop.seq)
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
