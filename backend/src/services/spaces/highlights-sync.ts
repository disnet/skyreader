// atproto Spaces: the reader's highlights in their private highlights space,
// two ways. Each highlight is an `at.margin.note` there (plus Skyreader's
// sidecar, `app.skyreader.highlight.meta`, under the same key), and what
// another app the reader allows writes, edits or deletes in the space comes
// back into Skyreader. See docs/plans/SPACES_HIGHLIGHTS.md.
//
// One mechanism does it all: a pass per reader, as a chain of queued
// `spaces.highlights` hops (the chain mechanics of spaces/backfill.ts, with its queue
// bookkeeping in spaces/hop-chain.ts):
//
//   scan_notes, scan_meta  page through each collection and note each record's
//                          CID in spaces_highlight_state (reads are free);
//   reconcile              compare the space, D1 and what the two last agreed
//                          on, key by key, and do what each case needs, paced
//                          to the space's write budget. A hop that runs out of
//                          budget leaves the rest to the next; one that finds
//                          nothing left to do ends the pass.
//
// Highlights live in D1 as opaque arrays on `highlights` label rows, merged
// across alias rows by id (newest row wins), so the pass reads the reader's
// whole set each reconcile hop rather than keeping a cursor into it. A write
// that changes highlights asks for a pass (requestHighlightsSync), debounced.
// A device loading its labels has the space's listing compared with the last
// scan, at most once a minute, and a pass started when they differ, which is how
// changes made elsewhere (in Canvas, say) arrive; every half hour it gets a pass
// regardless.
//
// D1 stays what the reader reads from. The space is never awaited by a request.

import type { Env, Session } from '../../types';
import { createPDSClient, type PdsRateLimit } from '../pds-client';
import { getBackgroundSession } from '../oauth';
import { grantsScopes } from '../scope-check';
import { HIGHLIGHTS_SPACE_SCOPE } from '../../config/scopes';
import { enqueueJobs } from '../jobs';
import { recordCid, type CborValue } from '../archive/dag-cbor';
import { log, serializeError } from '../../utils/logger';
import { savedUrlKey } from '../semble-connections';
import { MERGE_HIGHLIGHTS_CONFLICT } from '../../routes/labels';
import { generateTid } from '../../utils/tid';
import { SpacesClient } from './client';
import { MAX_QUEUE_DELAY_SECONDS, hopChain, type Hop } from './hop-chain';
import {
  SpaceXrpcError,
  isRefusedForTheRecord,
  isSpaceNotFound,
  isSpaceRateLimited,
  sessionCall,
} from './transport';
import { HIGHLIGHTS_SPACE, evictSpaceCapability, resolveSpace } from './mirror';
import { budgetPauseSeconds } from './backfill';
import { HIGHLIGHT_META_COLLECTION, MARGIN_NOTE_COLLECTION } from './refs';
import {
  applyMetaEdit,
  applyNoteEdit,
  highlightFromNoteRecord,
  highlightSourceUrl,
  highlightSpaceRkey,
  highlightToMetaRecord,
  highlightToNoteRecord,
  type StoredHighlight,
} from './highlight-records';

/**
 * Write points a pass may spend an hour: a quarter of the reference PDS's daily
 * space budget (35,000), spread evenly. The saves backfill takes up to half, and
 * the reader's own writes and other apps need the rest.
 */
export const HIGHLIGHTS_POINTS_PER_HOUR = (35_000 * 0.25) / 24;

/** Most write points one hop spends; the chain then waits long enough to keep the hourly pace. */
const HOP_POINTS = 150;
/** A create costs 3 (an update 2); a delete 1. */
const PUT_POINTS = 3;
const DELETE_POINTS = 1;
/** Records a hop may fetch whole (one subrequest each) to pull or import. */
const FETCHES_PER_HOP = 100;
/** D1 statements a reconcile hop may spend on keys (the invocation allows 1,000, fetches included). */
const STATEMENTS_PER_HOP = 400;
/** Listing pages one scan hop reads (100 records each). */
const SCAN_PAGES_PER_HOP = 20;
/** Label rows read per D1 page while loading the reader's highlights. */
const LABEL_PAGE = 200;

/** A pass asked for by a write waits this long, so a burst of edits makes one pass. */
export const WRITE_DEBOUNCE_SECONDS = 120;
/** How often a device loading its labels starts a pass whether or not the space looks changed. */
export const PULL_INTERVAL_MS = 30 * 60_000;
/** How often a device loading its labels may have the space checked for changes made elsewhere. */
export const CHECK_INTERVAL_MS = 60_000;
/** Listing pages (100 notes each) one check reads; a larger space waits for the half-hourly pass. */
const CHECK_PAGES = 20;
const CHECK_ENDPOINT = 'spaces-highlights-check';

const STALE_RUN_MS = 15 * 60_000;
const HOP_LEASE_MS = 15 * 60_000;
/**
 * A pass's error while it waits for the reader to sign in: none of their
 * sessions may use the space (they signed out). Not a failure: the pass is
 * parked, retries nothing, and carries on when a sign-in can reach the space.
 */
export const SIGNED_OUT_ERROR = 'signed_out';
/** A parked pass's next_run_at: never, until a sign-in resumes it. */
const PARKED_UNTIL = 8_640_000_000_000_000;

class SignedOutError extends Error {
  constructor() {
    super(SIGNED_OUT_ERROR);
  }
}

/** Agreed records gone from a full scan past this share (and floor) look like a reset space. */
const MASS_DELETE_SHARE = 0.25;
const MASS_DELETE_FLOOR = 2;

type Phase = 'scan_notes' | 'scan_meta' | 'reconcile';
const { schedule, failedHop } = hopChain({
  table: 'spaces_highlight_runs',
  failedEvent: 'spaces_highlights_hop_failed',
  jobType: 'spaces.highlights',
});

interface RunRow {
  token: string;
  seq: number;
  phase: Phase;
  list_cursor: string | null;
  scan_complete: number;
  next_run_at: number;
  started_at: number;
  synced_at: number | null;
  finished_at: number | null;
}

export interface HighlightsSyncDeps {
  client: SpacesClient;
  rateLimit: () => PdsRateLimit | null;
}

/** Whether this session may use the reader's highlights space. */
export function sessionMayUseHighlightsSpace(
  session: Pick<Session, 'did' | 'grantedScopes'>
): boolean {
  return grantsScopes(session.grantedScopes, [HIGHLIGHTS_SPACE_SCOPE], session.did);
}

// ─── Starting a pass ──────────────────────────────────────────────────────────

/**
 * Ask for a pass. Under way: it's marked to run again when it ends, so the
 * change it may have missed is picked up. Otherwise a new one starts after
 * `delaySeconds` (a write's debounce). `ifOlderThanMs` asks only when no pass
 * has started that recently (a device's periodic pull).
 */
export async function requestHighlightsSync(
  env: Env,
  did: string,
  {
    delaySeconds = 0,
    ifOlderThanMs,
    now = Date.now(),
  }: { delaySeconds?: number; ifOlderThanMs?: number; now?: number } = {}
): Promise<{ started: boolean }> {
  const run = await env.DB.prepare(
    `SELECT token, seq, next_run_at, started_at, stalled, finished_at, claimed_at, last_error
       FROM spaces_highlight_runs WHERE user_did = ?`
  )
    .bind(did)
    .first<{
      token: string;
      seq: number;
      next_run_at: number;
      started_at: number;
      stalled: number;
      finished_at: number | null;
      claimed_at: number | null;
      last_error: string | null;
    }>();
  // Parked while the reader was signed out: carry on, since a request for a
  // pass comes from a session that may use the space.
  if (run?.last_error === SIGNED_OUT_ERROR) {
    if (await resumeHighlightsSync(env, did, { delaySeconds, now })) return { started: false };
  }
  if (run && ifOlderThanMs !== undefined && now - run.started_at < ifOlderThanMs) {
    return { started: false };
  }
  if (run && run.finished_at === null && !run.stalled) {
    // A parked pass that couldn't be resumed above isn't live: start afresh.
    const live =
      run.last_error !== SIGNED_OUT_ERROR &&
      (run.next_run_at > now - STALE_RUN_MS || (run.claimed_at ?? 0) > now - HOP_LEASE_MS);
    if (live) {
      await env.DB.prepare('UPDATE spaces_highlight_runs SET dirty = 1 WHERE user_did = ?')
        .bind(did)
        .run();
      return { started: false };
    }
  }
  const token = crypto.randomUUID();
  const at = now + delaySeconds * 1000;
  // Agreements and synced_at are kept: they're what tells the next pass which
  // records Skyreader wrote.
  await env.DB.prepare(
    `INSERT INTO spaces_highlight_runs (user_did, token, next_run_at, started_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_did) DO UPDATE SET token = excluded.token, seq = 0, phase = 'scan_notes',
       list_cursor = NULL, scan_complete = 1, dirty = 0, next_run_at = excluded.next_run_at,
       claimed_at = NULL, failures = 0, stalled = 0, written = 0, deleted = 0, imported = 0,
       pulled = 0, removed = 0, started_at = excluded.started_at, finished_at = NULL,
       last_error = NULL`
  )
    .bind(did, token, at, at)
    .run();
  await enqueueJobs(env, [{ type: 'spaces.highlights', did, token, seq: 0 }], {
    delaySeconds: Math.min(delaySeconds, MAX_QUEUE_DELAY_SECONDS),
  });
  return { started: true };
}

/**
 * Carry on a pass parked while the reader was signed out, once a session can
 * reach the space again: at sign-in, and from any request that asks for a
 * pass. Does nothing to a pass that isn't parked. True when it resumed one.
 */
export async function resumeHighlightsSync(
  env: Env,
  did: string,
  { delaySeconds = 0, now = Date.now() }: { delaySeconds?: number; now?: number } = {}
): Promise<boolean> {
  const run = await env.DB.prepare(
    `SELECT token, seq FROM spaces_highlight_runs
      WHERE user_did = ? AND last_error = ? AND finished_at IS NULL AND stalled = 0`
  )
    .bind(did, SIGNED_OUT_ERROR)
    .first<{ token: string; seq: number }>();
  if (!run || !(await backgroundSession(env, did))) return false;
  // Scan the space again: what another app changed there while the pass was
  // parked is newer than the scan it took. (D1's changes it reads as it goes.)
  await env.DB.prepare(
    `UPDATE spaces_highlight_runs SET phase = 'scan_notes', list_cursor = NULL, scan_complete = 1
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(did, run.token, run.seq)
    .run();
  await schedule(env, { did, token: run.token, seq: run.seq }, now + delaySeconds * 1000, now, {
    succeeded: true,
  });
  return true;
}

/** After a request that may have changed highlights. Call inside `ctx.waitUntil`; never throws. */
export async function nudgeHighlightsSync(env: Env, session: Session): Promise<void> {
  if (!sessionMayUseHighlightsSpace(session)) return;
  try {
    await requestHighlightsSync(env, session.did, { delaySeconds: WRITE_DEBOUNCE_SECONDS });
  } catch (error) {
    log.warn('spaces_highlights_nudge_failed', serializeError(error));
  }
}

/**
 * A device loading its labels: bring in what changed elsewhere. A pass rewrites
 * a state row per record, so between the half-hourly ones the space is only
 * listed, and a pass started when it isn't as the last one left it.
 */
export async function maybePullHighlights(
  env: Env,
  session: Pick<Session, 'did' | 'grantedScopes'>,
  now = Date.now(),
  injected?: HighlightsSyncDeps
): Promise<void> {
  if (!sessionMayUseHighlightsSpace(session)) return;
  const { did } = session;
  try {
    const { started } = await requestHighlightsSync(env, did, {
      ifOlderThanMs: PULL_INTERVAL_MS,
      now,
    });
    if (started || !(await claimCheck(env, did, now))) return;
    if (await spaceChangedSinceLastPass(env, did, injected)) {
      await requestHighlightsSync(env, did, { now });
    }
  } catch (error) {
    log.warn('spaces_highlights_pull_failed', serializeError(error));
  }
}

/** Take this minute's check, if the last pass finished well and no other request has it. */
async function claimCheck(env: Env, did: string, now: number): Promise<boolean> {
  const claimed = await env.DB.prepare(
    `INSERT INTO rate_limits (did, endpoint, window_start, count)
     SELECT ?, ?, ?, 1 FROM spaces_highlight_runs
      WHERE user_did = ? AND finished_at IS NOT NULL AND last_error IS NULL
     ON CONFLICT(did, endpoint, window_start) DO NOTHING`
  )
    .bind(did, CHECK_ENDPOINT, Math.floor(now / CHECK_INTERVAL_MS) * CHECK_INTERVAL_MS, did)
    .run();
  return claimed.meta.changes > 0;
}

/**
 * Whether the space's notes differ from what the last pass left there: one
 * added, edited or deleted by another app. Sidecars aren't looked at: only
 * Skyreader edits those, bar the Margin link Canvas adds, which can wait for the
 * half-hourly pass.
 */
async function spaceChangedSinceLastPass(
  env: Env,
  did: string,
  injected?: HighlightsSyncDeps
): Promise<boolean> {
  const seen = await env.DB.prepare(
    `SELECT rkey, seen_note_cid FROM spaces_highlight_state
      WHERE user_did = ? AND seen_note_cid IS NOT NULL`
  )
    .bind(did)
    .all<{ rkey: string; seen_note_cid: string }>();
  const known = new Map(seen.results.map((row) => [row.rkey, row.seen_note_cid]));
  if (known.size >= CHECK_PAGES * 100) return false;
  const deps = injected ?? (await liveDeps(env, did));
  const { space } = await resolveSpace({ did }, deps.client, HIGHLIGHTS_SPACE);
  if (!space) return false;
  const { records, truncated } = await deps.client.listAllRecords(
    { space, repo: did, collection: MARGIN_NOTE_COLLECTION },
    CHECK_PAGES
  );
  if (truncated) return false;
  // By key: a listing whose pages overlap names a note twice.
  const listed = new Map(records.map((r) => [r.rkey, r.cid]));
  return listed.size !== known.size || [...listed].some(([rkey, cid]) => known.get(rkey) !== cid);
}

/** Which writes can change highlights: label writes, and the imports that write labels. */
export function changesHighlights(method: string, pathname: string): boolean {
  if (method === 'GET' || method === 'OPTIONS') return false;
  // Highlight writes; label writes (an older app sends highlights as a label); and a
  // library imported from a read-later app, which writes its highlights as labels directly.
  return (
    pathname === '/api/highlights' ||
    pathname.startsWith('/api/labels') ||
    pathname === '/api/saved/import'
  );
}

/**
 * Whether a write request's body names the `highlights` label. Reads a clone, so
 * the handler still gets the body; a body it can't read counts as no.
 */
export async function requestTouchesHighlights(
  request: Request,
  pathname: string
): Promise<boolean> {
  if (pathname === '/api/saved/import' || pathname === '/api/highlights') return true;
  try {
    const body = (await request.json()) as {
      label?: unknown;
      labels?: { label?: unknown }[];
    } | null;
    if (body?.label === 'highlights') return true;
    return Array.isArray(body?.labels) && body.labels.some((l) => l?.label === 'highlights');
  } catch {
    return false;
  }
}

/** The cron's pass: carry on any chain that went quiet. */
export async function restartStaleHighlightsSyncs(env: Env, now = Date.now()): Promise<number> {
  const quiet = await env.DB.prepare(
    `SELECT user_did, token, seq FROM spaces_highlight_runs
      WHERE finished_at IS NULL AND stalled = 0 AND next_run_at < ?
        AND (claimed_at IS NULL OR claimed_at < ?)
      ORDER BY next_run_at LIMIT 20`
  )
    .bind(now - STALE_RUN_MS, now - HOP_LEASE_MS)
    .all<{ user_did: string; token: string; seq: number }>();
  for (const row of quiet.results) {
    await schedule(env, { did: row.user_did, token: row.token, seq: row.seq }, now, now);
  }
  return quiet.results.length;
}

export interface HighlightsSyncStatus {
  phase: Phase;
  written: number;
  deleted: number;
  imported: number;
  pulled: number;
  removed: number;
  startedAt: number;
  finishedAt: number | null;
  syncedAt: number | null;
  nextRunAt: number;
  stalled: boolean;
  lastError: string | null;
}

export async function highlightsSyncStatus(
  env: Env,
  did: string
): Promise<HighlightsSyncStatus | null> {
  const row = await env.DB.prepare(
    `SELECT phase, written, deleted, imported, pulled, removed, started_at, finished_at,
            synced_at, next_run_at, stalled, last_error
       FROM spaces_highlight_runs WHERE user_did = ?`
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
      synced_at: number | null;
      next_run_at: number;
      stalled: number;
      last_error: string | null;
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
    syncedAt: row.synced_at,
    nextRunAt: row.next_run_at,
    stalled: !!row.stalled,
    lastError: row.last_error,
  };
}

/**
 * For Settings: how many of the reader's highlights can go to the space, how
 * many it holds (as far as Skyreader knows), and how many stay out (no web page
 * to point at: an upload, a feed item with no link).
 */
export async function highlightsBackupCounts(
  env: Env,
  did: string
): Promise<{ total: number; backedUp: number; excluded: number }> {
  const [live, saves, agreed] = await Promise.all([
    loadLiveHighlights(env, did),
    loadSaves(env, did),
    env.DB.prepare(
      `SELECT rkey FROM spaces_highlight_state
        WHERE user_did = ? AND note_cid IS NOT NULL AND highlight_id IS NOT NULL`
    )
      .bind(did)
      .all<{ rkey: string }>()
      .then((r) => new Set(r.results.map((row) => row.rkey))),
  ]);
  const { desired } = await desiredRecords(live, itemUrls(saves));
  let backedUp = 0;
  for (const rkey of desired.keys()) if (agreed.has(rkey)) backedUp++;
  return { total: desired.size, backedUp, excluded: live.size - desired.size };
}

// ─── One hop ──────────────────────────────────────────────────────────────────

export async function runHighlightsSync(
  env: Env,
  job: Hop,
  now = Date.now(),
  injected?: HighlightsSyncDeps
): Promise<void> {
  const { did, token, seq } = job;
  const run = await env.DB.prepare(
    `SELECT token, seq, phase, list_cursor, scan_complete, next_run_at, started_at, synced_at,
            finished_at
       FROM spaces_highlight_runs WHERE user_did = ?`
  )
    .bind(did)
    .first<RunRow>();
  if (!run || run.token !== token || run.seq !== seq || run.finished_at !== null) return;

  const waiting = run.next_run_at > now + 1000;
  const claimed = await env.DB.prepare(
    `UPDATE spaces_highlight_runs SET seq = seq + 1, claimed_at = ?, next_run_at = ?
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(now, waiting ? run.next_run_at : now, did, token, seq)
    .run();
  if (!claimed.meta.changes) return;
  const hop: Hop = { did, token, seq: seq + 1 };
  if (waiting) {
    await schedule(env, hop, run.next_run_at, now);
    return;
  }

  try {
    const deps = injected ?? (await liveDeps(env, did));
    const resolved = await resolveSpace({ did }, deps.client, HIGHLIGHTS_SPACE);
    if (!resolved.space) {
      if (resolved.status === 'unsupported') {
        await finish(env, hop, now, 'unsupported');
        return;
      }
      throw new Error(`highlights space unavailable (${resolved.status})`);
    }
    if (run.phase === 'scan_notes' || run.phase === 'scan_meta') {
      await scanHop(env, deps, hop, resolved.space, run);
      await schedule(env, hop, now, now, { succeeded: true });
      return;
    }
    const outcome = await reconcileHop(env, deps, hop, resolved.space, run, now);
    if (outcome.done) {
      await finish(env, hop, now, null);
      return;
    }
    // A hop that got through every key leaves only a look that all is in step, so
    // there's nothing to pace, and no reason to hold the next pass up for it.
    const pace = outcome.throughAll
      ? 0
      : Math.ceil((outcome.points / HIGHLIGHTS_POINTS_PER_HOUR) * 3600);
    const wait = Math.max(outcome.pauseSeconds ?? 0, pace, 1);
    await schedule(env, hop, now + wait * 1000, now, { succeeded: true });
  } catch (error) {
    if (error instanceof SignedOutError) await park(env, hop);
    else await failedHop(env, hop, now, error);
  }
}

/** Hold a pass until a sign-in resumes it: no retries, and no failure counted. */
async function park(env: Env, hop: Hop): Promise<void> {
  await env.DB.prepare(
    `UPDATE spaces_highlight_runs SET next_run_at = ?, claimed_at = NULL, last_error = ?
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(PARKED_UNTIL, SIGNED_OUT_ERROR, hop.did, hop.token, hop.seq)
    .run();
  // A sign-in between the check and the park found nothing parked to resume.
  await resumeHighlightsSync(env, hop.did);
}

/** A session the background passes can use: one that may use the highlights space. */
function backgroundSession(env: Env, did: string) {
  return getBackgroundSession(env, did, (granted) =>
    grantsScopes(granted, [HIGHLIGHTS_SPACE_SCOPE], did)
  );
}

async function liveDeps(env: Env, did: string): Promise<HighlightsSyncDeps> {
  const session = await backgroundSession(env, did);
  if (!session) {
    // No session may use the space at all (signed out): park. One that may but
    // can't be used right now (a refresh backing off) is an ordinary failure.
    const rows = await env.DB.prepare('SELECT granted_scopes FROM sessions WHERE did = ?')
      .bind(did)
      .all<{ granted_scopes: string | null }>();
    const scoped = (rows.results ?? []).some((r) =>
      grantsScopes(r.granted_scopes, [HIGHLIGHTS_SPACE_SCOPE], did)
    );
    throw scoped ? new Error('no usable session for the highlights space') : new SignedOutError();
  }
  const pds = createPDSClient(session);
  return { client: new SpacesClient(sessionCall(pds)), rateLimit: () => pds.rateLimit };
}

// ─── Scan ─────────────────────────────────────────────────────────────────────

/** List one collection a hop's worth, noting what's there; then the next collection, then reconcile. */
async function scanHop(
  env: Env,
  deps: HighlightsSyncDeps,
  hop: Hop,
  space: string,
  run: RunRow
): Promise<void> {
  const notes = run.phase === 'scan_notes';
  const column = notes ? 'seen_note_cid' : 'seen_meta_cid';
  if (notes && run.list_cursor === null) {
    // A new pass: what an earlier scan listed says nothing about now.
    await env.DB.prepare(
      `UPDATE spaces_highlight_state SET seen_note_cid = NULL, seen_meta_cid = NULL
        WHERE user_did = ?`
    )
      .bind(hop.did)
      .run();
  }
  let cursor = run.list_cursor ?? undefined;
  for (let page = 0; page < SCAN_PAGES_PER_HOP; page++) {
    let listing;
    try {
      listing = await deps.client.listRecords({
        space,
        repo: hop.did,
        collection: notes ? MARGIN_NOTE_COLLECTION : HIGHLIGHT_META_COLLECTION,
        limit: 100,
        cursor,
      });
    } catch (error) {
      if (isSpaceNotFound(error)) evictSpaceCapability(hop.did, HIGHLIGHTS_SPACE);
      throw error;
    }
    const rows = listing.records
      .filter((r) => typeof r.rkey === 'string' && typeof r.cid === 'string')
      .map((r) => ({ rkey: r.rkey, cid: r.cid }));
    if (rows.length > 0) {
      await env.DB.prepare(
        `INSERT INTO spaces_highlight_state (user_did, rkey, ${column})
         SELECT ?, json_extract(value, '$.rkey'), json_extract(value, '$.cid') FROM json_each(?)
          WHERE true
         ON CONFLICT(user_did, rkey) DO UPDATE SET ${column} = excluded.${column}`
      )
        .bind(hop.did, JSON.stringify(rows))
        .run();
    }
    const stuck = !!listing.cursor && (listing.cursor === cursor || listing.records.length === 0);
    if (!listing.cursor || stuck) {
      if (stuck) log.warn('spaces_highlights_scan_incomplete', { cursor, notes });
      await saveRun(env, hop, {
        phase: notes ? 'scan_meta' : 'reconcile',
        list_cursor: null,
        ...(stuck ? { scan_complete: 0 } : {}),
      });
      return;
    }
    cursor = listing.cursor;
  }
  await saveRun(env, hop, { list_cursor: cursor ?? null });
}

// ─── Reconcile ────────────────────────────────────────────────────────────────

interface StateRow {
  rkey: string;
  highlight_id: string | null;
  note_cid: string | null;
  meta_cid: string | null;
  d1_note_cid: string | null;
  d1_meta_cid: string | null;
  seen_note_cid: string | null;
  seen_meta_cid: string | null;
  refused_note_cid: string | null;
  refused_meta_cid: string | null;
}

/** One highlight as the reader's devices see it: the newest alias row's copy. */
interface LiveHighlight {
  highlight: StoredHighlight;
  itemKey: string;
  itemType: string;
  /** Every row it's in, so an edit or a delete from elsewhere reaches them all. */
  itemKeys: string[];
  /** Each of those rows' props as this hop read them: a write back is guarded on them. */
  rowProps: Map<string, string | null>;
}

interface Desired {
  live: LiveHighlight;
  note: Record<string, unknown>;
  noteCid: string;
  meta: Record<string, unknown>;
  metaCid: string;
}

interface SaveRef {
  rkey: string;
  record_uri: string | null;
  item_guid: string | null;
  url: string | null;
  url_key: string | null;
  source: string;
}

/** The reader's highlights, merged across alias rows by id as the client merges them. */
export async function loadLiveHighlights(
  env: Env,
  did: string
): Promise<Map<string, LiveHighlight>> {
  const byId = new Map<string, LiveHighlight & { rank: [number, number] }>();
  let afterId = 0;
  for (;;) {
    const page = (
      await env.DB.prepare(
        `SELECT id, item_key, item_type, props, updated_at, client_updated_at
           FROM item_labels_cache
          WHERE user_did = ? AND label = 'highlights' AND deleted_at IS NULL AND id > ?
          ORDER BY id LIMIT ?`
      )
        .bind(did, afterId, LABEL_PAGE)
        .all<{
          id: number;
          item_key: string;
          item_type: string;
          props: string | null;
          updated_at: number;
          client_updated_at: number | null;
        }>()
    ).results;
    for (const row of page) {
      const rank: [number, number] = [row.client_updated_at ?? row.updated_at * 1000, row.id];
      for (const highlight of highlightsOf(row.props)) {
        const current = byId.get(highlight.id);
        if (!current) {
          byId.set(highlight.id, {
            highlight,
            itemKey: row.item_key,
            itemType: row.item_type,
            itemKeys: [row.item_key],
            rowProps: new Map([[row.item_key, row.props]]),
            rank,
          });
          continue;
        }
        current.itemKeys.push(row.item_key);
        current.rowProps.set(row.item_key, row.props);
        if (
          rank[0] > current.rank[0] ||
          (rank[0] === current.rank[0] && rank[1] > current.rank[1])
        ) {
          current.highlight = highlight;
          current.itemKey = row.item_key;
          current.itemType = row.item_type;
          current.rank = rank;
        }
      }
    }
    if (page.length < LABEL_PAGE) break;
    afterId = page[page.length - 1].id;
  }
  return byId;
}

function highlightsOf(props: string | null): StoredHighlight[] {
  let parsed: unknown;
  try {
    parsed = props ? JSON.parse(props) : null;
  } catch {
    return [];
  }
  const list = (parsed as { highlights?: unknown } | null)?.highlights;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (h): h is StoredHighlight =>
      typeof h === 'object' &&
      h !== null &&
      !Array.isArray(h) &&
      typeof (h as { id?: unknown }).id === 'string' &&
      !!(h as { id: string }).id
  );
}

async function loadSaves(env: Env, did: string): Promise<SaveRef[]> {
  return (
    await env.DB.prepare(
      `SELECT rkey, record_uri, item_guid, url, url_key, source FROM saved_articles WHERE user_did = ?`
    )
      .bind(did)
      .all<SaveRef>()
  ).results;
}

/** The URL of the item a highlight is filed under, when D1 knows one. */
function itemUrls(saves: SaveRef[]): Map<string, string> {
  const urls = new Map<string, string>();
  for (const save of saves) {
    if (!save.url) continue;
    for (const key of [save.record_uri, save.item_guid, save.rkey]) {
      if (key && !urls.has(key)) urls.set(key, save.url);
    }
  }
  return urls;
}

async function desiredRecords(
  live: Map<string, LiveHighlight>,
  urls: Map<string, string>
): Promise<{ desired: Map<string, Desired>; ownedRkeys: Set<string> }> {
  const desired = new Map<string, Desired>();
  // Every key a D1 highlight derives, mirrored or not: a record under one is
  // never taken for another app's.
  const ownedRkeys = new Set<string>();
  for (const entry of live.values()) {
    const rkey = await highlightSpaceRkey(entry.highlight);
    ownedRkeys.add(rkey);
    const itemUrl = urls.get(entry.itemKey) ?? entry.itemKey;
    const note = highlightToNoteRecord(
      entry.highlight,
      highlightSourceUrl(entry.highlight, itemUrl)
    );
    if (!note) continue;
    const meta = highlightToMetaRecord(entry.highlight, entry);
    try {
      const [noteCid, metaCid] = await Promise.all([
        recordCid(note as CborValue),
        recordCid(meta as CborValue),
      ]);
      if (desired.has(rkey)) {
        log.warn('spaces_highlights_rkey_collision', { rkey });
        continue;
      }
      desired.set(rkey, { live: entry, note, noteCid, meta, metaCid });
    } catch (error) {
      // Not in the atproto data model (a float, a lone surrogate): stays out.
      log.warn('spaces_highlights_unencodable', { rkey, ...serializeError(error) });
    }
  }
  return { desired, ownedRkeys };
}

interface HopOutcome {
  points: number;
  pauseSeconds?: number;
  /** It got through every key within its budget. */
  throughAll?: boolean;
  /** Nothing left to do: the pass ends. */
  done?: boolean;
}

class OutOfBudget extends Error {
  constructor(readonly pauseSeconds?: number) {
    super('out of budget');
  }
}

/** The record isn't there: a RecordNotFound answer or a 404. */
function isRecordNotFound(error: unknown): boolean {
  return (
    error instanceof SpaceXrpcError && (error.code === 'RecordNotFound' || error.status === 404)
  );
}

async function reconcileHop(
  env: Env,
  deps: HighlightsSyncDeps,
  hop: Hop,
  space: string,
  run: RunRow,
  now: number
): Promise<HopOutcome> {
  const [live, saves, stateRows] = await Promise.all([
    loadLiveHighlights(env, hop.did),
    loadSaves(env, hop.did),
    env.DB.prepare(
      `SELECT rkey, highlight_id, note_cid, meta_cid, d1_note_cid, d1_meta_cid, seen_note_cid,
              seen_meta_cid, refused_note_cid, refused_meta_cid
         FROM spaces_highlight_state WHERE user_did = ?`
    )
      .bind(hop.did)
      .all<StateRow>()
      .then((r) => r.results),
  ]);
  const { desired, ownedRkeys } = await desiredRecords(live, itemUrls(saves));
  const state = new Map(stateRows.map((row) => [row.rkey, row]));
  const scanComplete = !!run.scan_complete;

  // Agreed notes a whole scan didn't list, whose highlight is still here: another
  // app deleted them, or the space was reset. A first pass (no history of what
  // Skyreader wrote) or a mass disappearance puts them back instead.
  const agreed = stateRows.filter((s) => s.note_cid !== null && desired.has(s.rkey));
  const gone = agreed.filter((s) => s.seen_note_cid === null).length;
  // Every agreed record gone, sidecars included, looks like a space reset rather
  // than deletions (an app deleting a note leaves Skyreader's sidecar), however
  // few there are.
  const allGone =
    gone > 0 && gone === agreed.length && agreed.every((s) => s.seen_meta_cid === null);
  const massDelete =
    allGone || gone > Math.max(MASS_DELETE_FLOOR, agreed.length * MASS_DELETE_SHARE);
  const deleteElsewhereHonoured = scanComplete && run.synced_at !== null && !massDelete;
  if (gone > 0 && !deleteElsewhereHonoured) {
    log.warn('spaces_highlights_restoring_missing', {
      gone,
      agreed: agreed.length,
      firstPass: run.synced_at === null,
      scanComplete,
    });
  }

  let points = 0;
  let fetches = 0;
  /** Changes made this hop. A hop that makes none ends the pass (refused writes aren't changes). */
  let work = 0;
  const counts = { written: 0, deleted: 0, imported: 0, pulled: 0, removed: 0 };

  const spend = (cost: number) => {
    const pause = budgetPauseSeconds(deps.rateLimit(), now);
    if (points + cost > HOP_POINTS || pause !== null) throw new OutOfBudget(pause ?? undefined);
    points += cost;
  };
  /** A record, or null when it can't be read (logged). Out of fetches ends the hop. */
  const fetchRecord = async (collection: string, rkey: string) => {
    if (fetches >= FETCHES_PER_HOP) throw new OutOfBudget();
    fetches++;
    try {
      return await deps.client.getRecord({ space, repo: hop.did, collection, rkey });
    } catch (error) {
      if (!isRecordNotFound(error)) throw error; // the hop backs off and tries again
      // Gone since the scan: forget the listing, so later hops don't fetch it again.
      statements++;
      await env.DB.prepare(
        `UPDATE spaces_highlight_state SET ${collection === MARGIN_NOTE_COLLECTION ? 'seen_note_cid' : 'seen_meta_cid'} = NULL
          WHERE user_did = ? AND rkey = ?`
      )
        .bind(hop.did, rkey)
        .run();
      return null;
    }
  };
  /**
   * D1 statements this hop, which share the invocation's query limit with the
   * space calls. Keys already in step cost one or two each and no write points,
   * so they're capped here.
   */
  let statements = 0;
  /**
   * Put a record; null when the PDS refuses it. `cid` is the record's own: a
   * refused one is remembered, and not tried again until it changes, so refusals
   * can't fill every hop's budget.
   */
  const put = async (
    collection: string,
    rkey: string,
    record: Record<string, unknown>,
    cid: string
  ) => {
    const refusedColumn =
      collection === MARGIN_NOTE_COLLECTION ? 'refused_note_cid' : 'refused_meta_cid';
    const before = state.get(rkey);
    if (before && before[refusedColumn] === cid) return null;
    spend(PUT_POINTS);
    try {
      const written = await deps.client.putRecord({
        space,
        repo: hop.did,
        collection,
        rkey,
        record,
      });
      work++;
      return written.cid || (await recordCid(record as CborValue));
    } catch (error) {
      if (isSpaceRateLimited(error)) {
        throw new OutOfBudget(budgetPauseSeconds(deps.rateLimit(), now) ?? 60);
      }
      if (isSpaceNotFound(error)) {
        evictSpaceCapability(hop.did, HIGHLIGHTS_SPACE);
        throw error;
      }
      if (isRefusedForTheRecord(error)) {
        log.warn('spaces_highlights_put_refused', { rkey, collection, ...serializeError(error) });
        statements++;
        await env.DB.prepare(
          `INSERT INTO spaces_highlight_state (user_did, rkey, ${refusedColumn}) VALUES (?, ?, ?)
           ON CONFLICT(user_did, rkey) DO UPDATE SET ${refusedColumn} = excluded.${refusedColumn}`
        )
          .bind(hop.did, rkey, cid)
          .run();
        return null;
      }
      throw error;
    }
  };
  const remove = async (collection: string, rkey: string) => {
    spend(DELETE_POINTS);
    try {
      await deps.client.deleteRecord({ space, repo: hop.did, collection, rkey });
      work++;
    } catch (error) {
      if (isSpaceRateLimited(error)) {
        throw new OutOfBudget(budgetPauseSeconds(deps.rateLimit(), now) ?? 60);
      }
      throw error;
    }
  };

  const drop = (rkey: string) => {
    statements++;
    return dropState(env, hop.did, rkey);
  };

  const keys = [...new Set([...desired.keys(), ...state.keys()])].sort();
  try {
    for (const rkey of keys) {
      // Checked between keys, so a key's writes and its agreement land together.
      if (statements >= STATEMENTS_PER_HOP) throw new OutOfBudget();
      const want = desired.get(rkey);
      const s = state.get(rkey);
      if (want) {
        await reconcileOwned(rkey, want, s);
      } else if (s) {
        await reconcileUnowned(rkey, s);
      }
    }
  } catch (error) {
    if (!(error instanceof OutOfBudget)) throw error;
    await bump(env, hop, counts);
    return { points, pauseSeconds: error.pauseSeconds };
  }
  await bump(env, hop, counts);
  // Rows that name nothing (not agreed, not listed) are scan leftovers.
  await env.DB.prepare(
    `DELETE FROM spaces_highlight_state WHERE user_did = ? AND note_cid IS NULL
       AND meta_cid IS NULL AND seen_note_cid IS NULL AND seen_meta_cid IS NULL
       AND refused_note_cid IS NULL AND refused_meta_cid IS NULL`
  )
    .bind(hop.did)
    .run();
  // A hop that did nothing found the two sides in step: the pass is over.
  return { points, throughAll: true, done: work === 0 };

  async function reconcileOwned(rkey: string, want: Desired, s: StateRow | undefined) {
    let note = want;
    const listedNote = s?.seen_note_cid ?? null;
    if (s?.note_cid) {
      if (listedNote === null) {
        if (deleteElsewhereHonoured) {
          // Deleted elsewhere: delete the highlight here, and its sidecar there.
          // A row a device rewrote meanwhile keeps it, and the next pass looks again.
          if (!(await removeHighlightFromD1(env, hop.did, want.live, now))) return;
          counts.removed++;
          work++;
          if (s.seen_meta_cid !== null) await remove(HIGHLIGHT_META_COLLECTION, rkey);
          await drop(rkey);
          return;
        }
        if (!scanComplete) return; // may well be there; the listing just didn't say
        // Put it back (first pass, or the space looks reset).
        const cid = await put(MARGIN_NOTE_COLLECTION, rkey, want.note, want.noteCid);
        if (!cid) return;
        await agreeNote(rkey, want, cid, want.noteCid);
        counts.written++;
      } else if (listedNote !== s.note_cid && want.noteCid === s.d1_note_cid) {
        // Edited elsewhere only: pull the passage, note and tags into D1.
        const fetched = await fetchRecord(MARGIN_NOTE_COLLECTION, rkey);
        if (!fetched) return;
        const edited = applyNoteEdit(want.live.highlight, fetched.value);
        if (edited) {
          statements += 2 * want.live.rowProps.size;
          const after = await replaceHighlightInD1(env, hop.did, want.live, edited, now);
          if (!after) return; // a device wrote meanwhile; the next pass sees it again
          counts.pulled++;
          work++;
          const source = (want.note.target as { source: string }).source;
          const rebuilt = highlightToNoteRecord(edited, source);
          const rebuiltCid = rebuilt ? await recordCid(rebuilt as CborValue) : want.noteCid;
          await agreeNote(rkey, want, fetched.cid || listedNote, rebuiltCid);
          // What Skyreader would write now may differ (a title it trims): the next
          // hop sees that as a change here, and puts it.
          note = { ...want, live: { ...want.live, highlight: edited } };
          note.meta = highlightToMetaRecord(edited, want.live);
          note.metaCid = await recordCid(note.meta as CborValue);
        } else {
          // Not a passage note any more: Skyreader's copy goes back, so the key
          // doesn't stay stuck on a record it can't read.
          const cid = await put(MARGIN_NOTE_COLLECTION, rkey, want.note, want.noteCid);
          if (!cid) return;
          await agreeNote(rkey, want, cid, want.noteCid);
          counts.written++;
        }
      } else if (want.noteCid !== s.d1_note_cid) {
        // Edited here. Edited there too: Skyreader's edit is kept, as the Margin
        // sync keeps it.
        const cid = await put(MARGIN_NOTE_COLLECTION, rkey, want.note, want.noteCid);
        if (!cid) return;
        await agreeNote(rkey, want, cid, want.noteCid);
        counts.written++;
      }
    } else if (listedNote === want.noteCid) {
      await agreeNote(rkey, want, listedNote, want.noteCid);
    } else {
      // New here, or a first pass over a record that differs: D1's goes out.
      const cid = await put(MARGIN_NOTE_COLLECTION, rkey, want.note, want.noteCid);
      if (!cid) return;
      await agreeNote(rkey, want, cid, want.noteCid);
      counts.written++;
    }

    // The sidecar.
    const listedMeta = s?.seen_meta_cid ?? null;
    const metaInStepHere = !!s?.meta_cid && note.metaCid === s.d1_meta_cid;
    if (s?.meta_cid && listedMeta !== null && metaInStepHere) {
      if (listedMeta === s.meta_cid) return; // in step
      // Edited elsewhere only: pull Skyreader's fields into D1.
      const fetched = await fetchRecord(HIGHLIGHT_META_COLLECTION, rkey);
      if (!fetched) return;
      const edited = applyMetaEdit(note.live.highlight, fetched.value);
      if (edited) {
        statements += 2 * note.live.rowProps.size;
        if (!(await replaceHighlightInD1(env, hop.did, note.live, edited, now))) return;
        counts.pulled++;
        work++;
        const rebuilt = highlightToMetaRecord(edited, note.live);
        await agreeMeta(rkey, fetched.cid || listedMeta, await recordCid(rebuilt as CborValue));
        return;
      }
      // One Skyreader can't read: its own copy goes back (below).
    }
    if (!s?.meta_cid && listedMeta === note.metaCid) {
      await agreeMeta(rkey, listedMeta, note.metaCid);
      return;
    }
    if (s?.meta_cid && listedMeta === null && !scanComplete) return;
    const cid = await put(HIGHLIGHT_META_COLLECTION, rkey, note.meta, note.metaCid);
    if (cid) await agreeMeta(rkey, cid, note.metaCid);
  }

  async function reconcileUnowned(rkey: string, s: StateRow) {
    if (s.note_cid !== null && s.highlight_id === null) {
      // Another app's note Skyreader can't show (a bookmark, say), looked at
      // before. Looked at again only once it changes; forgotten once it's gone.
      if (s.seen_note_cid === null && scanComplete) await drop(rkey);
      else if (s.seen_note_cid !== null && s.seen_note_cid !== s.note_cid) {
        statements++;
        await env.DB.prepare(
          'UPDATE spaces_highlight_state SET note_cid = NULL WHERE user_did = ? AND rkey = ?'
        )
          .bind(hop.did, rkey)
          .run();
      }
      return;
    }
    if (s.note_cid !== null) {
      // Agreed once, and its highlight is gone here: deleted here. (Or it can't
      // be mirrored any more, which removes it from the space just the same.)
      if (s.seen_note_cid !== null) {
        await remove(MARGIN_NOTE_COLLECTION, rkey);
        counts.deleted++;
      }
      if (s.seen_meta_cid !== null) await remove(HIGHLIGHT_META_COLLECTION, rkey);
      if (scanComplete || (s.seen_note_cid !== null && s.seen_meta_cid !== null)) {
        await drop(rkey);
      }
      return;
    }
    if (s.seen_note_cid === null && s.seen_meta_cid === null && !ownedRkeys.has(rkey)) {
      // Only a refusal remembered, for a highlight that's gone.
      if (s.refused_note_cid !== null || s.refused_meta_cid !== null) await drop(rkey);
      return;
    }
    if (s.seen_note_cid === null || ownedRkeys.has(rkey)) return;
    // Written by another app: a new highlight here.
    const fetched = await fetchRecord(MARGIN_NOTE_COLLECTION, rkey);
    if (!fetched) return;
    const highlight = highlightFromNoteRecord(rkey, fetched.value);
    if (!highlight) {
      // Not a passage note on a web page (a bookmark, say): not Skyreader's to show.
      statements++;
      await env.DB.prepare(
        `UPDATE spaces_highlight_state SET note_cid = ?, d1_note_cid = ''
          WHERE user_did = ? AND rkey = ?`
      )
        .bind(fetched.cid || s.seen_note_cid, hop.did, rkey)
        .run();
      return;
    }
    const item = importTarget(highlight.sourceUrl as string, saves);
    statements++;
    await env.DB.prepare(
      `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, props, rkey, created_at, updated_at, client_updated_at)
       VALUES (?, ?, ?, 'highlights', ?, ?, ?, ?, ?)
       ${MERGE_HIGHLIGHTS_CONFLICT}`
    )
      .bind(
        hop.did,
        item.itemKey,
        item.itemType,
        JSON.stringify({ highlights: [highlight] }),
        generateTid(),
        deltaTime(),
        deltaTime(),
        now
      )
      .run();
    counts.imported++;
    work++;
    const ourNote = highlightToNoteRecord(highlight, highlight.sourceUrl as string);
    const ourCid = ourNote ? await recordCid(ourNote as CborValue) : '';
    statements++;
    await env.DB.prepare(
      `UPDATE spaces_highlight_state SET highlight_id = ?, note_cid = ?, d1_note_cid = ?
        WHERE user_did = ? AND rkey = ?`
    )
      .bind(highlight.id, fetched.cid || s.seen_note_cid, ourCid, hop.did, rkey)
      .run();
    // Its sidecar goes out on the next hop, which sees it as a highlight of ours.
  }

  async function agreeNote(rkey: string, want: Desired, cid: string, d1Cid: string) {
    statements++;
    await env.DB.prepare(
      `INSERT INTO spaces_highlight_state (user_did, rkey, highlight_id, note_cid, d1_note_cid, seen_note_cid)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_did, rkey) DO UPDATE SET highlight_id = excluded.highlight_id,
         note_cid = excluded.note_cid, d1_note_cid = excluded.d1_note_cid,
         seen_note_cid = excluded.seen_note_cid`
    )
      .bind(hop.did, rkey, want.live.highlight.id, cid, d1Cid, cid)
      .run();
  }

  async function agreeMeta(rkey: string, cid: string, d1Cid: string) {
    statements++;
    await env.DB.prepare(
      `UPDATE spaces_highlight_state SET meta_cid = ?, d1_meta_cid = ?, seen_meta_cid = ?
        WHERE user_did = ? AND rkey = ?`
    )
      .bind(cid, d1Cid, cid, hop.did, rkey)
      .run();
  }
}

/** Where a highlight another app made lands: on the save of its page, else under the page's URL. */
function importTarget(url: string, saves: SaveRef[]): { itemKey: string; itemType: string } {
  const key = savedUrlKey(url);
  const save = saves.find((s) => (key && s.url_key === key) || s.url === url);
  if (save) {
    return {
      itemKey: save.item_guid || save.record_uri || save.rkey,
      itemType:
        save.source === 'document' ? 'document' : save.source === 'feed' ? 'article' : 'saved',
    };
  }
  // As Margin's import files a note on a page that isn't saved (marginHighlightImport.ts).
  return { itemKey: key || url, itemType: 'article' };
}

/**
 * `updated_at` for a row written now, not when the hop began: a hop's fetches can
 * take a while, and a device that pulled labels meanwhile has its cursor past
 * the hop's start, so a row stamped with that would never reach it.
 */
function deltaTime(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Swap one highlight for its edited copy in every row that holds it. Each row is
 * rewritten only if it hasn't changed since this hop read it (a device's write in
 * between wins, and the next pass sees the edit again).
 */
async function replaceHighlightInD1(
  env: Env,
  did: string,
  live: LiveHighlight,
  edited: StoredHighlight | null,
  now: number
): Promise<boolean> {
  let changed = false;
  let skipped = false;
  for (const [itemKey, props] of live.rowProps) {
    // The row as this hop read it, so a device's write since (which the copy
    // being applied hasn't seen) is never overwritten.
    const row = { props };
    let parsed: { highlights?: unknown };
    try {
      parsed = row.props ? (JSON.parse(row.props) as { highlights?: unknown }) : {};
    } catch {
      continue;
    }
    if (!Array.isArray(parsed.highlights)) continue;
    const list = parsed.highlights as unknown[];
    const index = list.findIndex(
      (h) => typeof h === 'object' && h !== null && (h as { id?: unknown }).id === live.highlight.id
    );
    if (index === -1) continue;
    const next = edited
      ? list.map((h, i) => (i === index ? edited : h))
      : list.filter((_, i) => i !== index);
    const nextProps = JSON.stringify({ ...parsed, highlights: next });
    // updated_at moves, so the label delta takes the row to every device;
    // client_updated_at doesn't, so a device's queued write from before still lands.
    const updated = await env.DB.prepare(
      `UPDATE item_labels_cache SET props = ?, updated_at = ?
        WHERE user_did = ? AND item_key = ? AND label = 'highlights' AND deleted_at IS NULL
          AND props IS ?`
    )
      .bind(nextProps, deltaTime(), did, itemKey, row.props)
      .run();
    if (updated.meta.changes > 0) {
      changed = true;
      live.rowProps.set(itemKey, nextProps);
    } else {
      skipped = true;
    }
  }
  // Every row or none counts: a row a device rewrote still holds the highlight,
  // and the next pass looks again.
  return changed && !skipped;
}

function removeHighlightFromD1(
  env: Env,
  did: string,
  live: LiveHighlight,
  now: number
): Promise<boolean> {
  return replaceHighlightInD1(env, did, live, null, now);
}

async function dropState(env: Env, did: string, rkey: string) {
  await env.DB.prepare('DELETE FROM spaces_highlight_state WHERE user_did = ? AND rkey = ?')
    .bind(did, rkey)
    .run();
}

// ─── Chain bookkeeping ────────────────────────────────────────────────────────

async function saveRun(
  env: Env,
  hop: Hop,
  fields: { phase?: Phase; list_cursor?: string | null; scan_complete?: number }
): Promise<void> {
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, value] of Object.entries(fields)) {
    sets.push(`${key} = ?`);
    values.push(value as string | number | null);
  }
  await env.DB.prepare(
    `UPDATE spaces_highlight_runs SET ${sets.join(', ')}
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(...values, hop.did, hop.token, hop.seq)
    .run();
}

async function bump(
  env: Env,
  hop: Hop,
  counts: { written: number; deleted: number; imported: number; pulled: number; removed: number }
) {
  if (!Object.values(counts).some(Boolean)) return;
  await env.DB.prepare(
    `UPDATE spaces_highlight_runs
        SET written = written + ?, deleted = deleted + ?, imported = imported + ?,
            pulled = pulled + ?, removed = removed + ?
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(
      counts.written,
      counts.deleted,
      counts.imported,
      counts.pulled,
      counts.removed,
      hop.did,
      hop.token,
      hop.seq
    )
    .run();
}

async function finish(env: Env, hop: Hop, now: number, lastError: string | null) {
  const row = await env.DB.prepare(
    `UPDATE spaces_highlight_runs SET finished_at = ?, claimed_at = NULL, last_error = ?,
            synced_at = CASE WHEN ? IS NULL THEN ? ELSE synced_at END
      WHERE user_did = ? AND token = ? AND seq = ? RETURNING dirty`
  )
    .bind(now, lastError, lastError, now, hop.did, hop.token, hop.seq)
    .first<{ dirty: number }>();
  log.info('spaces_highlights_finished', { lastError });
  // A highlight changed while this pass ran: go again.
  if (row?.dirty && lastError === null) {
    await requestHighlightsSync(env, hop.did, { delaySeconds: WRITE_DEBOUNCE_SECONDS, now });
  }
}
