// atproto Spaces: the text of the reader's saves in their private saved-space.
//
// Each snapshot (services/archive/snapshots.ts) the space keeps becomes an
// `app.skyreader.archive.snapshot` record beside its save, with the captured
// HTML as a `text/html` blob. One way: Skyreader writes and deletes these
// records and reads none back. R2 stays the source of truth for the bodies.
//
// A save keeps two captures there: its first (the page as it was saved) and its
// latest (what the reader reads), which are the same capture for most saves. The
// space holds at most SNAPSHOT_SPACE_CAP_BYTES of them, newest saves first, and
// never a body larger than the reader's PDS takes as one blob
// (`describeServer`'s `blobUploadLimit`). What doesn't fit stays on Skyreader.
//
// A pass per reader, as a chain of queued `spaces.snapshots` hops (the chain
// mechanics of spaces/highlights-sync.ts). Each hop works out the set the space
// should hold, deletes the records Skyreader wrote that left it, and writes the
// missing ones, paced well below the PDS's budgets: an eighth of the space
// writes and half the daily blob uploads, which the reader's other apps share.
// Two captures with the same bytes share one blob, which is uploaded once.
//
// `spaces_snapshot_state` is what Skyreader wrote: the record, its blob and the
// blob's size, so the bytes Skyreader keeps on the reader's PDS can be shown (a
// PDS reports no storage figures of its own). A pass is asked for when a
// capture is made, and a device loading its saves asks at most every half hour,
// which is how removals (a deleted save, a capture past the cap) reach the space.

import type { Env, Session } from '../../types';
import { CID } from 'multiformats/cid';
import * as raw from 'multiformats/codecs/raw';
import * as Digest from 'multiformats/hashes/digest';
import { sha256 } from 'multiformats/hashes/sha2';
import { createPDSClient, type BlobRef, type PdsRateLimit } from '../pds-client';
import { getBackgroundSession } from '../oauth';
import { grantsScopes } from '../scope-check';
import { SNAPSHOT_BLOB_SCOPE, SNAPSHOTS_SPACE_SCOPE } from '../../config/scopes';
import { enqueueJobs } from '../jobs';
import { log, serializeError } from '../../utils/logger';
import { SpacesClient } from './client';
import {
  SpaceXrpcError,
  isRefusedForTheRecord,
  isSpaceNotFound,
  isSpaceRateLimited,
  sessionCall,
} from './transport';
import { SAVED_SPACE, evictSpaceCapability, resolveSpace } from './mirror';
import { budgetPauseSeconds } from './backfill';
import { SNAPSHOT_COLLECTION } from './refs';

/** The most article text a reader's space holds; older saves' captures past it stay on Skyreader. */
export const SNAPSHOT_SPACE_CAP_BYTES = 100 * 1024 * 1024;
/** The reference PDS's default blob limit, for a PDS that doesn't say. */
export const DEFAULT_BLOB_LIMIT = 5 * 1024 * 1024;

/** Space write points a pass may spend an hour: an eighth of the daily 35,000. */
export const SNAPSHOT_POINTS_PER_HOUR = (35_000 * 0.125) / 24;
/** Blob uploads a pass may make an hour: half of the reference PDS's 1,000 a day. */
export const SNAPSHOT_UPLOADS_PER_HOUR = 500 / 24;

const HOP_UPLOADS = 20;
const HOP_POINTS = 150;
const PUT_POINTS = 3;
const DELETE_POINTS = 1;

/** A pass asked for by a capture waits this long, so a burst of saves makes one pass. */
export const CAPTURE_DEBOUNCE_SECONDS = 120;
/** How often a device loading its saves may start a pass. */
export const SNAPSHOT_PULL_INTERVAL_MS = 30 * 60_000;

const MAX_QUEUE_DELAY_SECONDS = 12 * 60 * 60;
const STALE_RUN_MS = 15 * 60_000;
const HOP_LEASE_MS = 15 * 60_000;
const FAILED_HOP_BACKOFF_MS = 15 * 60_000;
const MAX_FAILED_HOP_BACKOFF_MS = 6 * 60 * 60_000;
const MAX_FAILED_HOPS = 12;

/** A pass's error when no session may use the space and upload: it ends, and a sign-in's request starts the next. */
export const SIGNED_OUT_ERROR = 'signed_out';

const BODY_MIME = 'text/html';

type Hop = { did: string; token: string; seq: number };

export interface SnapshotSyncDeps {
  client: SpacesClient;
  /** Upload the body; throws a SpaceXrpcError when the PDS refuses. */
  uploadBlob(bytes: ArrayBuffer): Promise<BlobRef>;
  /** The PDS's largest blob, in bytes. */
  blobLimit(): Promise<number>;
  /** The budget the latest response reported. */
  rateLimit(): PdsRateLimit | null;
}

/** What a session needs to keep article text in the space. */
export function sessionMayKeepSnapshots(session: Pick<Session, 'did' | 'grantedScopes'>): boolean {
  return grantsScopes(
    session.grantedScopes,
    [SNAPSHOTS_SPACE_SCOPE, SNAPSHOT_BLOB_SCOPE],
    session.did
  );
}

/** The CID a PDS gives a blob of these bytes: CIDv1, raw, sha2-256, from the hex digest. */
export function blobCidFromSha256(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return CID.create(1, raw.code, Digest.create(sha256.code, bytes)).toString();
}

// ─── What the space should hold ───────────────────────────────────────────────

export interface WantedSnapshot {
  rkey: string;
  save_rkey: string;
  captured_at: number;
  url: string;
  sha256: string;
  size: number;
  r2_key: string;
  method: string | null;
}

export interface WantedSet {
  /** In order: newest saves first. */
  want: WantedSnapshot[];
  /** Captures larger than the PDS takes as one blob. */
  tooLarge: number;
  /** Captures left out because the space reached its cap. */
  overCap: number;
}

/**
 * The captures the space should hold: each mirrored save's first and latest
 * (saves Skyreader mirrors: not uploads, and not ones a Semble/Margin backup
 * left without a record uri), newest saves first, up to the cap.
 */
export async function wantedSnapshots(
  env: Env,
  did: string,
  blobLimit: number,
  cap = SNAPSHOT_SPACE_CAP_BYTES
): Promise<WantedSet> {
  const rows = (
    await env.DB.prepare(
      `WITH ranked AS (
         SELECT sn.rkey, sn.save_rkey, sn.captured_at, sn.url, sn.sha256, sn.size, sn.r2_key,
                sn.method, s.saved_at,
                ROW_NUMBER() OVER (PARTITION BY sn.save_rkey
                                   ORDER BY sn.captured_at, sn.rkey) AS first_n,
                ROW_NUMBER() OVER (PARTITION BY sn.save_rkey
                                   ORDER BY sn.captured_at DESC, sn.rkey DESC) AS last_n
           FROM saved_snapshots sn
           JOIN saved_articles s ON s.user_did = sn.user_did AND s.rkey = sn.save_rkey
          WHERE sn.user_did = ? AND s.record_uri IS NOT NULL AND s.source != 'upload')
       SELECT rkey, save_rkey, captured_at, url, sha256, size, r2_key, method
         FROM ranked WHERE first_n = 1 OR last_n = 1
        ORDER BY saved_at DESC, save_rkey, captured_at, rkey`
    )
      .bind(did)
      .all<WantedSnapshot>()
  ).results;
  const want: WantedSnapshot[] = [];
  const counted = new Set<string>();
  let bytes = 0;
  let tooLarge = 0;
  let overCap = 0;
  // Once a capture doesn't fit, the space is full: it and everything older stay
  // on Skyreader, so smaller, older captures can't take a newer one's place.
  let full = false;
  for (const row of rows) {
    if (row.size > blobLimit) {
      tooLarge++;
      continue;
    }
    // A blob two captures share counts once.
    const cid = blobCidFromSha256(row.sha256);
    const extra = counted.has(cid) ? 0 : row.size;
    if (full || bytes + extra > cap) {
      full = true;
      overCap++;
      continue;
    }
    bytes += extra;
    counted.add(cid);
    want.push(row);
  }
  return { want, tooLarge, overCap };
}

/** The record for one capture, its body the given blob. */
export function snapshotSpaceRecord(row: WantedSnapshot, body: BlobRef): Record<string, unknown> {
  return {
    $type: SNAPSHOT_COLLECTION,
    save: row.save_rkey,
    capturedAt: new Date(row.captured_at).toISOString(),
    url: row.url,
    sha256: row.sha256,
    size: row.size,
    ...(row.method ? { method: row.method } : {}),
    body,
  };
}

// ─── Starting a pass ──────────────────────────────────────────────────────────

/** Recent answers of anySessionMayKeep, per isolate: a burst of captures asks once. */
const mayKeepCache = new Map<string, { may: boolean; at: number }>();
const MAY_KEEP_TTL_MS = 60_000;

/** Test seam. */
export function clearSnapshotSessionCache(): void {
  mayKeepCache.clear();
}

/** Whether any of the reader's sessions may keep article text in the space (no refresh, one read). */
async function anySessionMayKeep(env: Env, did: string, now = Date.now()): Promise<boolean> {
  const cached = mayKeepCache.get(did);
  if (cached && now - cached.at < MAY_KEEP_TTL_MS) return cached.may;
  const may = await readAnySessionMayKeep(env, did);
  for (const [key, entry] of mayKeepCache) {
    if (now - entry.at >= MAY_KEEP_TTL_MS) mayKeepCache.delete(key);
  }
  mayKeepCache.set(did, { may, at: now });
  return may;
}

async function readAnySessionMayKeep(env: Env, did: string): Promise<boolean> {
  const rows = await env.DB.prepare('SELECT granted_scopes FROM sessions WHERE did = ?')
    .bind(did)
    .all<{ granted_scopes: string | null }>();
  return (rows.results ?? []).some((r) =>
    sessionMayKeepSnapshots({ did, grantedScopes: r.granted_scopes ?? undefined })
  );
}

/**
 * Ask for a pass. Under way: it's marked to run again when it ends. Otherwise a
 * new one starts after `delaySeconds`. `ifOlderThanMs` asks only when no pass
 * has started that recently, and never restarts one that stalled (Settings'
 * "Try again" does). `retryRefused` (that button) sends again what a PDS turned
 * down; otherwise a refused capture waits for it, rather than being uploaded
 * again on every pass. A reader none of whose sessions may keep article text in
 * the space gets no pass.
 */
export async function requestSnapshotSync(
  env: Env,
  did: string,
  {
    delaySeconds = 0,
    ifOlderThanMs,
    now = Date.now(),
    checked = false,
    retryRefused = false,
  }: {
    delaySeconds?: number;
    ifOlderThanMs?: number;
    now?: number;
    checked?: boolean;
    retryRefused?: boolean;
  } = {}
): Promise<{ started: boolean }> {
  const run = await env.DB.prepare(
    `SELECT seq, next_run_at, started_at, stalled, finished_at, claimed_at
       FROM spaces_snapshot_runs WHERE user_did = ?`
  )
    .bind(did)
    .first<{
      seq: number;
      next_run_at: number;
      started_at: number;
      stalled: number;
      finished_at: number | null;
      claimed_at: number | null;
    }>();
  if (run && ifOlderThanMs !== undefined && (run.stalled || now - run.started_at < ifOlderThanMs)) {
    return { started: false };
  }
  if (retryRefused) {
    await env.DB.prepare('DELETE FROM spaces_snapshot_state WHERE user_did = ? AND refused = 1')
      .bind(did)
      .run();
  }
  if (run && run.finished_at === null && !run.stalled) {
    const live = run.next_run_at > now - STALE_RUN_MS || (run.claimed_at ?? 0) > now - HOP_LEASE_MS;
    // A pass that hasn't begun yet will see this change anyway.
    if (live && run.seq === 0 && run.claimed_at === null) return { started: false };
    if (live) {
      // Unless the pass finished in between: then start the next one below.
      const marked = await env.DB.prepare(
        'UPDATE spaces_snapshot_runs SET dirty = 1 WHERE user_did = ? AND finished_at IS NULL'
      )
        .bind(did)
        .run();
      if (marked.meta.changes) return { started: false };
    }
  }
  if (!checked && !(await anySessionMayKeep(env, did))) return { started: false };
  const token = crypto.randomUUID();
  const at = now + delaySeconds * 1000;
  await env.DB.prepare(
    `INSERT INTO spaces_snapshot_runs (user_did, token, next_run_at, started_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_did) DO UPDATE SET token = excluded.token, seq = 0, dirty = 0,
       next_run_at = excluded.next_run_at, claimed_at = NULL, failures = 0, stalled = 0,
       written = 0, deleted = 0, started_at = excluded.started_at, finished_at = NULL,
       last_error = NULL`
  )
    .bind(did, token, at, at)
    .run();
  await enqueueJobs(env, [{ type: 'spaces.snapshots', did, token, seq: 0 }], {
    delaySeconds: Math.min(delaySeconds, MAX_QUEUE_DELAY_SECONDS),
  });
  return { started: true };
}

/** After a capture. Never throws. */
export async function nudgeSnapshotSync(env: Env, did: string): Promise<void> {
  try {
    await requestSnapshotSync(env, did, { delaySeconds: CAPTURE_DEBOUNCE_SECONDS });
  } catch (error) {
    log.warn('spaces_snapshots_nudge_failed', serializeError(error));
  }
}

/** A device loading its saves: at most every half hour. Call inside `ctx.waitUntil`; never throws. */
export async function maybeSyncSnapshots(env: Env, session: Session): Promise<void> {
  if (!sessionMayKeepSnapshots(session)) return;
  try {
    await requestSnapshotSync(env, session.did, {
      ifOlderThanMs: SNAPSHOT_PULL_INTERVAL_MS,
      checked: true,
    });
  } catch (error) {
    log.warn('spaces_snapshots_pull_failed', serializeError(error));
  }
}

/** The cron's pass: carry on any chain that went quiet. */
export async function restartStaleSnapshotSyncs(env: Env, now = Date.now()): Promise<number> {
  const quiet = await env.DB.prepare(
    `SELECT user_did, token, seq FROM spaces_snapshot_runs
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

// ─── Status, for Settings ─────────────────────────────────────────────────────

export interface SnapshotSyncStatus {
  written: number;
  deleted: number;
  startedAt: number;
  finishedAt: number | null;
  syncedAt: number | null;
  nextRunAt: number;
  stalled: boolean;
  lastError: string | null;
}

export interface SnapshotSpaceStatus {
  run: SnapshotSyncStatus | null;
  /** Captures the space should hold. */
  total: number;
  /** Of those, how many it holds. */
  stored: number;
  /** Of those, how many the reader's PDS turned down (sent again on "Try again"). */
  refused: number;
  /** Bytes of article text Skyreader keeps on the reader's PDS (each blob once). */
  bytes: number;
  tooLarge: number;
  overCap: number;
  /** Whether this sign-in may keep article text in the space. */
  scopeGranted: boolean;
}

export async function snapshotSpaceStatus(
  env: Env,
  session: Pick<Session, 'did' | 'grantedScopes'>
): Promise<SnapshotSpaceStatus> {
  const did = session.did;
  const row = await env.DB.prepare(
    `SELECT written, deleted, started_at, finished_at, synced_at, next_run_at, stalled,
            last_error, blob_limit
       FROM spaces_snapshot_runs WHERE user_did = ?`
  )
    .bind(did)
    .first<{
      written: number;
      deleted: number;
      started_at: number;
      finished_at: number | null;
      synced_at: number | null;
      next_run_at: number;
      stalled: number;
      last_error: string | null;
      blob_limit: number | null;
    }>();
  const [wanted, state] = await Promise.all([
    wantedSnapshots(env, did, row?.blob_limit ?? DEFAULT_BLOB_LIMIT),
    readState(env, did),
  ]);
  let stored = 0;
  let refused = 0;
  for (const want of wanted.want) {
    const row = state.get(want.rkey);
    if (row?.refused === 0) stored++;
    else if (row?.refused === 1) refused++;
  }
  return {
    run: row
      ? {
          written: row.written,
          deleted: row.deleted,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
          syncedAt: row.synced_at,
          nextRunAt: row.next_run_at,
          stalled: !!row.stalled,
          lastError: row.last_error,
        }
      : null,
    total: wanted.want.length,
    stored,
    refused,
    bytes: keptBytes(state),
    tooLarge: wanted.tooLarge,
    overCap: wanted.overCap,
    scopeGranted: sessionMayKeepSnapshots(session),
  };
}

// ─── State ────────────────────────────────────────────────────────────────────

interface StateRow {
  rkey: string;
  blob_cid: string;
  size: number;
  /** 1: the PDS refused it (or its body was gone); sent again only when the reader asks. */
  refused: number;
}

async function readState(env: Env, did: string): Promise<Map<string, StateRow>> {
  const rows = await env.DB.prepare(
    'SELECT rkey, blob_cid, size, refused FROM spaces_snapshot_state WHERE user_did = ?'
  )
    .bind(did)
    .all<StateRow>();
  return new Map(rows.results.map((r) => [r.rkey, r]));
}

/** Each blob once: two records sharing one cost the PDS one copy. */
function keptBytes(state: Map<string, StateRow>): number {
  const sizes = new Map<string, number>();
  for (const row of state.values()) if (!row.refused) sizes.set(row.blob_cid, row.size);
  let total = 0;
  for (const size of sizes.values()) total += size;
  return total;
}

// ─── One hop ──────────────────────────────────────────────────────────────────

export async function runSnapshotSync(
  env: Env,
  job: Hop,
  now = Date.now(),
  injected?: SnapshotSyncDeps
): Promise<void> {
  const { did, token, seq } = job;
  const run = await env.DB.prepare(
    'SELECT token, seq, next_run_at, finished_at FROM spaces_snapshot_runs WHERE user_did = ?'
  )
    .bind(did)
    .first<{ token: string; seq: number; next_run_at: number; finished_at: number | null }>();
  if (!run || run.token !== token || run.seq !== seq || run.finished_at !== null) return;

  const waiting = run.next_run_at > now + 1000;
  const claimed = await env.DB.prepare(
    `UPDATE spaces_snapshot_runs SET seq = seq + 1, claimed_at = ?, next_run_at = ?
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
    // Loaded here, not at the top: routes/settings imports the spaces modules.
    const { getUserSettings } = await import('../../routes/settings');
    if ((await getUserSettings(env, did)).backing.provider !== 'skyreader') {
      // Saves kept in Semble or Margin aren't in the space, so neither is their text.
      await finish(env, hop, now, 'backed');
      return;
    }
    const deps = injected ?? (await liveDeps(env, did));
    if (!deps) {
      await finish(env, hop, now, SIGNED_OUT_ERROR);
      return;
    }
    const resolved = await resolveSpace({ did }, deps.client, SAVED_SPACE);
    if (!resolved.space) {
      if (resolved.status === 'unsupported') {
        await finish(env, hop, now, 'unsupported');
        return;
      }
      throw new Error(`saved space unavailable (${resolved.status})`);
    }
    // A pass's first hop looks at what the space actually holds: records
    // another app deleted, or a space recreated empty, are written again.
    if (seq === 0) await forgetMissing(env, deps, did, resolved.space);
    const outcome = await reconcileHop(env, deps, hop, resolved.space, now);
    if (outcome.done) {
      await finish(env, hop, now, null);
      return;
    }
    const pace = Math.max(
      (outcome.points / SNAPSHOT_POINTS_PER_HOUR) * 3600,
      (outcome.uploads / SNAPSHOT_UPLOADS_PER_HOUR) * 3600
    );
    const wait = Math.max(outcome.pauseSeconds ?? 0, Math.ceil(pace), 1);
    await schedule(env, hop, now + wait * 1000, now, { succeeded: true });
  } catch (error) {
    await failedHop(env, hop, now, error);
  }
}

async function liveDeps(env: Env, did: string): Promise<SnapshotSyncDeps | null> {
  const session = await getBackgroundSession(env, did, (granted) =>
    sessionMayKeepSnapshots({ did, grantedScopes: granted })
  );
  if (!session) {
    // One that may but can't be used right now (a refresh backing off) is an
    // ordinary failure; none that may at all ends the pass.
    if (await anySessionMayKeep(env, did)) throw new Error('no usable session for article text');
    return null;
  }
  const pds = createPDSClient(session);
  return {
    client: new SpacesClient(sessionCall(pds)),
    rateLimit: () => pds.rateLimit,
    async uploadBlob(bytes) {
      const result = await pds.uploadBlob(bytes, BODY_MIME);
      if (!result.success) {
        throw new SpaceXrpcError(
          result.error,
          result.code ?? `HTTP${result.status ?? 0}`,
          result.status
        );
      }
      return result.data.blob;
    },
    async blobLimit() {
      const result = await pds.xrpc<{ blobUploadLimit?: unknown }>(
        'GET',
        'com.atproto.server.describeServer'
      );
      const limit = result.success ? result.data.blobUploadLimit : undefined;
      return typeof limit === 'number' && limit > 0 ? limit : DEFAULT_BLOB_LIMIT;
    },
  };
}

/**
 * Drop the state of records Skyreader wrote that the space no longer lists, so
 * this pass writes them again (and uploads their blob again: the PDS deleted it
 * with the last record that named it). Reads are free. A listing cut short says
 * nothing about what's missing, so it changes nothing.
 */
async function forgetMissing(
  env: Env,
  deps: SnapshotSyncDeps,
  did: string,
  space: string
): Promise<void> {
  const listing = await deps.client.listAllRecords(
    { space, repo: did, collection: SNAPSHOT_COLLECTION },
    50
  );
  if (listing.truncated) return;
  const listed = new Set(listing.records.map((r) => r.rkey));
  const state = await readState(env, did);
  const gone = [...state.values()].filter((row) => !row.refused && !listed.has(row.rkey));
  if (gone.length === 0) return;
  log.info('spaces_snapshots_missing', { missing: gone.length });
  for (let i = 0; i < gone.length; i += 50) {
    await env.DB.batch(
      gone
        .slice(i, i + 50)
        .map((row) =>
          env.DB.prepare('DELETE FROM spaces_snapshot_state WHERE user_did = ? AND rkey = ?').bind(
            did,
            row.rkey
          )
        )
    );
  }
}

interface HopOutcome {
  done: boolean;
  points: number;
  uploads: number;
  pauseSeconds?: number;
}

const MAX_DELETES_PER_HOP = 100;

async function reconcileHop(
  env: Env,
  deps: SnapshotSyncDeps,
  hop: Hop,
  space: string,
  now: number
): Promise<HopOutcome> {
  const { did } = hop;
  const blobLimit = await deps.blobLimit();
  await env.DB.prepare(
    'UPDATE spaces_snapshot_runs SET blob_limit = ? WHERE user_did = ? AND token = ? AND seq = ?'
  )
    .bind(blobLimit, did, hop.token, hop.seq)
    .run();
  const [{ want }, state] = await Promise.all([
    wantedSnapshots(env, did, blobLimit),
    readState(env, did),
  ]);
  const wanted = new Set(want.map((w) => w.rkey));

  let points = 0;
  let uploads = 0;
  let written = 0;
  let deleted = 0;
  const outOfBudget = (): number | null => budgetPauseSeconds(deps.rateLimit(), Date.now());
  const done = async (left: boolean, pauseSeconds?: number): Promise<HopOutcome> => {
    await bump(env, hop, written, deleted);
    return { done: !left, points, uploads, pauseSeconds };
  };

  // What left the set: a deleted save, a capture past the cap, a newer latest.
  const stale = [...state.values()].filter((row) => !wanted.has(row.rkey));
  let deletesLeft = stale.length;
  for (const row of stale.slice(0, MAX_DELETES_PER_HOP)) {
    if (points + DELETE_POINTS > HOP_POINTS) return done(true);
    if (!row.refused) {
      try {
        await deps.client.deleteRecord({
          space,
          repo: did,
          collection: SNAPSHOT_COLLECTION,
          rkey: row.rkey,
        });
      } catch (error) {
        if (isSpaceRateLimited(error)) return done(true, outOfBudget() ?? 60);
        if (isSpaceNotFound(error)) evictSpaceCapability(did, SAVED_SPACE);
        if (!isRecordNotFound(error)) throw error;
      }
      points += DELETE_POINTS;
      deleted++;
    }
    await env.DB.prepare('DELETE FROM spaces_snapshot_state WHERE user_did = ? AND rkey = ?')
      .bind(did, row.rkey)
      .run();
    state.delete(row.rkey);
    deletesLeft--;
    const pause = outOfBudget();
    if (pause !== null) return done(true, pause);
  }
  if (deletesLeft > 0) return done(true);

  // Blobs already on the PDS, by CID: a capture with the same bytes reuses one.
  const blobs = new Map<string, BlobRef>();
  for (const row of state.values()) {
    if (row.refused) continue;
    blobs.set(row.blob_cid, {
      $type: 'blob',
      ref: { $link: row.blob_cid },
      mimeType: BODY_MIME,
      size: row.size,
    });
  }

  const missing = want.filter((w) => !state.has(w.rkey));
  for (let i = 0; i < missing.length; i++) {
    const row = missing[i];
    if (points + PUT_POINTS > HOP_POINTS) return done(true);
    const expected = blobCidFromSha256(row.sha256);
    let blob = blobs.get(expected);
    const reused = !!blob;
    if (!blob) {
      if (uploads >= HOP_UPLOADS) return done(true);
      // A missing body costs a read and a write: counted like an upload, so a
      // hop stays inside the invocation's subrequest limit.
      uploads++;
      const object = await env.SAVED_FILES.get(row.r2_key);
      if (!object) {
        // Its body is gone from R2 (deleted with its save mid-pass): nothing to send.
        await markRefused(env, did, row, expected);
        continue;
      }
      try {
        blob = await deps.uploadBlob(await object.arrayBuffer());
      } catch (error) {
        if (isSpaceRateLimited(error)) return done(true, outOfBudget() ?? 60);
        // Too large for this PDS after all (413), or refused for its own reasons.
        if (isRefusedForTheRecord(error) || (error as { status?: number }).status === 413) {
          log.warn('spaces_snapshot_upload_refused', serializeError(error));
          await markRefused(env, did, row, expected);
          continue;
        }
        throw error;
      }
      blobs.set(blob.ref.$link, blob);
    }
    let written_cid: string;
    try {
      const ref = await deps.client.putRecord({
        space,
        repo: did,
        collection: SNAPSHOT_COLLECTION,
        rkey: row.rkey,
        record: snapshotSpaceRecord(row, blob),
      });
      written_cid = ref.cid;
    } catch (error) {
      if (isSpaceRateLimited(error)) return done(true, outOfBudget() ?? 60);
      if (isSpaceNotFound(error)) evictSpaceCapability(did, SAVED_SPACE);
      // A refused write may still be charged.
      points += PUT_POINTS;
      if ((error as { code?: unknown })?.code === 'BlobNotFound' && reused) {
        // The PDS deleted the blob this reused (its records went elsewhere):
        // upload it again, at this capture's turn in the next hop.
        blobs.delete(blob.ref.$link);
        i--;
        continue;
      }
      if (isRefusedForTheRecord(error)) {
        log.warn('spaces_snapshot_put_refused', serializeError(error));
        await markRefused(env, did, row, blob.ref.$link);
        continue;
      }
      throw error;
    }
    points += PUT_POINTS;
    written++;
    await env.DB.prepare(
      `INSERT INTO spaces_snapshot_state
         (user_did, rkey, save_rkey, blob_cid, size, record_cid, refused, written_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(user_did, rkey) DO UPDATE SET save_rkey = excluded.save_rkey,
         blob_cid = excluded.blob_cid, size = excluded.size, record_cid = excluded.record_cid,
         refused = 0, written_at = excluded.written_at`
    )
      .bind(did, row.rkey, row.save_rkey, blob.ref.$link, blob.size, written_cid, now)
      .run();
    const pause = outOfBudget();
    if (pause !== null) return done(i < missing.length - 1, pause);
  }
  return done(false);
}

function isRecordNotFound(error: unknown): boolean {
  return (error as { code?: unknown })?.code === 'RecordNotFound';
}

async function markRefused(
  env: Env,
  did: string,
  row: WantedSnapshot,
  blobCid: string
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO spaces_snapshot_state
       (user_did, rkey, save_rkey, blob_cid, size, record_cid, refused, written_at)
     VALUES (?, ?, ?, ?, ?, NULL, 1, ?)
     ON CONFLICT(user_did, rkey) DO UPDATE SET refused = 1`
  )
    .bind(did, row.rkey, row.save_rkey, blobCid, row.size, Date.now())
    .run();
}

// ─── Chain bookkeeping ────────────────────────────────────────────────────────

async function bump(env: Env, hop: Hop, written: number, deleted: number) {
  if (!written && !deleted) return;
  await env.DB.prepare(
    `UPDATE spaces_snapshot_runs SET written = written + ?, deleted = deleted + ?
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(written, deleted, hop.did, hop.token, hop.seq)
    .run();
}

async function finish(env: Env, hop: Hop, now: number, lastError: string | null) {
  const row = await env.DB.prepare(
    `UPDATE spaces_snapshot_runs SET finished_at = ?, claimed_at = NULL, last_error = ?,
            synced_at = CASE WHEN ? IS NULL THEN ? ELSE synced_at END
      WHERE user_did = ? AND token = ? AND seq = ? RETURNING dirty`
  )
    .bind(now, lastError, lastError, now, hop.did, hop.token, hop.seq)
    .first<{ dirty: number }>();
  log.info('spaces_snapshots_finished', { lastError });
  // A capture arrived while this pass ran: go again.
  if (row?.dirty && lastError === null) {
    await requestSnapshotSync(env, hop.did, { delaySeconds: CAPTURE_DEBOUNCE_SECONDS, now });
  }
}

async function failedHop(env: Env, hop: Hop, now: number, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const row = await env.DB.prepare(
    `UPDATE spaces_snapshot_runs SET failures = failures + 1, last_error = ?
      WHERE user_did = ? AND token = ? AND seq = ? RETURNING failures`
  )
    .bind(message.slice(0, 300), hop.did, hop.token, hop.seq)
    .first<{ failures: number }>();
  if (!row) return;
  log.warn('spaces_snapshots_hop_failed', { failures: row.failures, ...serializeError(error) });
  if (row.failures >= MAX_FAILED_HOPS) {
    await env.DB.prepare(
      `UPDATE spaces_snapshot_runs SET stalled = 1, claimed_at = NULL
        WHERE user_did = ? AND token = ? AND seq = ?`
    )
      .bind(hop.did, hop.token, hop.seq)
      .run();
    return;
  }
  const wait = Math.min(FAILED_HOP_BACKOFF_MS * 2 ** (row.failures - 1), MAX_FAILED_HOP_BACKOFF_MS);
  await schedule(env, hop, now + wait, now);
}

async function schedule(
  env: Env,
  hop: Hop,
  at: number,
  now: number,
  { succeeded = false } = {}
): Promise<void> {
  const updated = await env.DB.prepare(
    `UPDATE spaces_snapshot_runs
        SET next_run_at = ?, claimed_at = NULL,
            failures = CASE WHEN ? THEN 0 ELSE failures END,
            last_error = CASE WHEN ? THEN NULL ELSE last_error END
      WHERE user_did = ? AND token = ? AND seq = ?`
  )
    .bind(at, succeeded ? 1 : 0, succeeded ? 1 : 0, hop.did, hop.token, hop.seq)
    .run();
  if (!updated.meta.changes) return;
  const delaySeconds = Math.min(Math.max(0, Math.ceil((at - now) / 1000)), MAX_QUEUE_DELAY_SECONDS);
  await enqueueJobs(env, [{ type: 'spaces.snapshots', ...hop }], { delaySeconds });
}
