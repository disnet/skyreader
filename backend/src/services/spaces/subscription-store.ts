/**
 * The private subscriptions space: a reader's feed list, kept in a personal
 * atproto space on their PDS when Atmospheric sync is off. Readable only by
 * them and the apps they allow, and two-way: what another app adds, renames or
 * removes there comes back into Skyreader.
 *
 * The subscription sync (services/subscription-sync.ts) is written against a
 * store with four of PDSClient's methods. With Atmospheric sync on that store is
 * the PDSClient itself (the public repo); with it off and the space granted, it's
 * `SpaceSubscriptionStore`, which answers the same calls from the space. So the
 * merge, the dedupe and the push planning are the public sync's own, and only
 * what a public repo doesn't need (telling a delete elsewhere from a record not
 * written yet, and an edit elsewhere from one Skyreader wrote, which the
 * firehose answers for the public repo) lives here and in the sync's
 * space-only steps (reconcileSpaceRemovals, pullSpaceEdits).
 */

import type { Env, Session } from '../../types';
import { SUBSCRIPTIONS_SPACE_SCOPE } from '../../config/scopes';
import {
  createPDSClient,
  type ApplyWritesResponse,
  type PDSClient,
  type PDSResult,
  type PutRecordResponse,
  type WriteOp,
} from '../pds-client';
import { grantsScopes } from '../scope-check';
import { localOnlySql } from '../local-only-sources';
import { SpacesClient } from './client';
import {
  SUBSCRIPTIONS_SPACE,
  evictSpaceCapability,
  resolveSpace,
  type SavedSpaceStatus,
} from './mirror';
import { SUBSCRIPTIONS_COLLECTION } from './refs';
import { isSpaceNotFound, sessionCall } from './transport';

/** Where a reader's subscription records go, if anywhere. */
export type SubscriptionTarget = 'pds' | 'space' | null;

/** The four PDSClient methods the subscription sync uses. */
export type SubscriptionStore = Pick<
  PDSClient,
  'listAllRecords' | 'applyWrites' | 'putRecord' | 'deleteRecord'
>;

/** Whether this session may write the reader's subscriptions space. */
export function sessionMayUseSubscriptionsSpace(
  session: Pick<Session, 'did' | 'grantedScopes'>
): boolean {
  return grantsScopes(session.grantedScopes, [SUBSCRIPTIONS_SPACE_SCOPE], session.did);
}

/**
 * The public repo when Atmospheric sync is on; else the private space, when
 * this sign-in granted it; else nowhere (the list stays on Skyreader alone).
 */
export function subscriptionTarget(
  settings: { pdsSyncEnabled: boolean },
  session: Pick<Session, 'did' | 'grantedScopes'>
): SubscriptionTarget {
  if (settings.pdsSyncEnabled) return 'pds';
  return sessionMayUseSubscriptionsSpace(session) ? 'space' : null;
}

/** The store for a target, or null when the records go nowhere. */
export function subscriptionStoreFor(
  env: Env,
  session: Session,
  target: SubscriptionTarget,
  sessionId?: string
): SubscriptionStore | null {
  if (target === 'pds') {
    return createPDSClient(session, sessionId ? { env, sessionId } : undefined);
  }
  if (target === 'space') return new SpaceSubscriptionStore(env, session, sessionId);
  return null;
}

/** Most records a listing reads one by one when the PDS lists them without values. */
const MAX_VALUE_READS = 50;

function failure(error: unknown): {
  success: false;
  error: string;
  retryable: boolean;
  status?: number;
  code?: string;
} {
  const status = (error as { status?: number }).status;
  const code = (error as { code?: string }).code;
  return {
    success: false,
    error: error instanceof Error ? error.message : String(error),
    retryable: status === undefined || status >= 500 || status === 429,
    ...(status !== undefined ? { status } : {}),
    ...(code ? { code } : {}),
  };
}

function unavailable(status: SavedSpaceStatus): {
  success: false;
  error: string;
  retryable: boolean;
  code: string;
} {
  return {
    success: false,
    error: `Subscriptions space unavailable (${status})`,
    retryable: status === 'failed',
    code: `space_${status}`,
  };
}

/**
 * PDSClient's subscription calls, answered from the reader's subscriptions space.
 * Records keep their rkeys, and their URIs are given in the public form
 * (`at://did/collection/rkey`), which is what D1's `record_uri` holds for every
 * subscription either way.
 */
export class SpaceSubscriptionStore implements SubscriptionStore {
  private readonly env: Env;
  private readonly did: string;
  private readonly client: SpacesClient;
  /** How the space last answered, for the Settings line. */
  status: SavedSpaceStatus | null = null;
  /**
   * Whether the last listing was the space's whole contents. False when the
   * space doesn't exist yet (nothing there says what was deleted), or a listing
   * was cut short: the sync deletes nothing on a listing that isn't complete.
   */
  listingComplete = false;

  constructor(env: Env, session: Session, sessionId?: string, client?: SpacesClient) {
    this.env = env;
    this.did = session.did;
    this.client =
      client ??
      new SpacesClient(
        sessionCall(createPDSClient(session, sessionId ? { env, sessionId } : undefined))
      );
  }

  private async space(create: boolean): Promise<string | null> {
    const resolved = await resolveSpace({ did: this.did }, this.client, SUBSCRIPTIONS_SPACE, {
      create,
    });
    this.status = resolved.status;
    return resolved.space;
  }

  async listAllRecords<T = unknown>(
    collection: string,
    options?: { maxPages?: number; maxRecords?: number }
  ): Promise<PDSResult<Array<{ uri: string; cid: string; value: T }>>> {
    this.listingComplete = false;
    try {
      const space = await this.space(false);
      if (!space) {
        // Not created yet: nothing to list, and the first write creates it.
        if (this.status === 'missing') {
          // A space that's gone (deleted, or reset) holds nothing the two agreed
          // on: start again, so no feed is taken for removed against the space
          // that replaces it.
          await forgetAllInSpace(this.env, this.did);
          return { success: true, data: [], truncated: true };
        }
        return unavailable(this.status ?? 'failed');
      }
      const listing = await this.client.listAllRecords(
        { space, repo: this.did, collection },
        options?.maxPages ?? 20
      );
      const records: Array<{ uri: string; cid: string; value: T }> = [];
      let reads = 0;
      let complete = !listing.truncated;
      for (const record of listing.records) {
        let value = record.value;
        if (!value) {
          // A PDS may list without values. Read them, up to a cap; past it the
          // listing isn't whole, so nothing is deleted on its say-so.
          if (reads >= MAX_VALUE_READS) {
            complete = false;
            continue;
          }
          reads++;
          const read = await this.client.getRecord({
            space,
            repo: this.did,
            collection,
            rkey: record.rkey,
          });
          value = read.value;
        }
        records.push({
          uri: `at://${this.did}/${collection}/${record.rkey}`,
          cid: record.cid,
          value: value as T,
        });
      }
      this.listingComplete = complete;
      return { success: true, data: records, ...(complete ? {} : { truncated: true }) };
    } catch (error) {
      if (isSpaceNotFound(error)) evictSpaceCapability(this.did, SUBSCRIPTIONS_SPACE);
      return failure(error);
    }
  }

  async putRecord(
    collection: string,
    rkey: string,
    record: unknown
  ): Promise<PDSResult<PutRecordResponse>> {
    try {
      let space = await this.space(true);
      if (!space) return unavailable(this.status ?? 'failed');
      const put = (target: string) =>
        this.client.putRecord({
          space: target,
          repo: this.did,
          collection,
          rkey,
          record: record as Record<string, unknown>,
        });
      let written;
      try {
        written = await put(space);
      } catch (error) {
        if (!isSpaceNotFound(error)) throw error;
        // The cached verdict is stale (the space was deleted since): re-resolve,
        // recreating it, and try once more.
        evictSpaceCapability(this.did, SUBSCRIPTIONS_SPACE);
        await forgetAllInSpace(this.env, this.did);
        space = await this.space(true);
        if (!space) return unavailable(this.status ?? 'failed');
        written = await put(space);
      }
      await noteWrittenInSpace(this.env, this.did, rkey, written.cid ?? null);
      return {
        success: true,
        data: { uri: `at://${this.did}/${collection}/${rkey}`, cid: written.cid ?? '' },
      };
    } catch (error) {
      return failure(error);
    }
  }

  async deleteRecord(collection: string, rkey: string): Promise<PDSResult<void>> {
    try {
      const space = await this.space(false);
      if (!space) {
        // No space, so no record to delete.
        if (this.status === 'missing') {
          await forgetInSpace(this.env, this.did, [rkey]);
          return { success: true, data: undefined };
        }
        return unavailable(this.status ?? 'failed');
      }
      try {
        await this.client.deleteRecord({ space, repo: this.did, collection, rkey });
      } catch (error) {
        // Already gone is what a delete wants.
        if (!isRecordNotFound(error)) throw error;
      }
      await forgetInSpace(this.env, this.did, [rkey]);
      return { success: true, data: undefined };
    } catch (error) {
      return failure(error);
    }
  }

  /**
   * One write at a time: a space has no applyWrites. Stops at the first that
   * fails and answers as a failed batch would; the callers then retry the
   * writes one by one, and a put lands the same record twice harmlessly.
   */
  async applyWrites(writes: WriteOp[]): Promise<PDSResult<ApplyWritesResponse>> {
    const results: Array<{ uri: string; cid: string }> = [];
    for (const write of writes) {
      if (write.$type === 'com.atproto.repo.applyWrites#delete') {
        const deleted = await this.deleteRecord(write.collection, write.rkey);
        if (!deleted.success) return deleted;
        results.push({ uri: `at://${this.did}/${write.collection}/${write.rkey}`, cid: '' });
      } else {
        const put = await this.putRecord(write.collection, write.rkey, write.value);
        if (!put.success) return put;
        results.push(put.data);
      }
    }
    return { success: true, data: { commit: { cid: '', rev: '' }, results } };
  }
}

function isRecordNotFound(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === 'RecordNotFound' || (error as { status?: number }).status === 404;
}

// --- What Skyreader and the space agree on (spaces_subscription_state) -------

export async function readSpaceState(env: Env, did: string): Promise<Set<string>> {
  return new Set((await readSpaceCids(env, did)).keys());
}

/**
 * The agreements with the CID each was agreed on: null for one noted before the
 * record's CID was known (a pull, an older row), which the next listing adopts.
 */
export async function readSpaceCids(env: Env, did: string): Promise<Map<string, string | null>> {
  const rows = await env.DB.prepare(
    'SELECT rkey, cid FROM spaces_subscription_state WHERE user_did = ?'
  )
    .bind(did)
    .all<{ rkey: string; cid: string | null }>();
  return new Map((rows.results ?? []).map((r) => [r.rkey, r.cid || null]));
}

/**
 * A record Skyreader just wrote: agreed on, at the CID the write returned. A
 * write that returned none keeps the CID agreed before, so the next listing
 * sees a moved CID, compares, and finds nothing to pull.
 */
export async function noteWrittenInSpace(
  env: Env,
  did: string,
  rkey: string,
  cid: string | null
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO spaces_subscription_state (user_did, rkey, cid) VALUES (?, ?, ?)
     ON CONFLICT(user_did, rkey) DO UPDATE SET cid = COALESCE(excluded.cid, cid)`
  )
    .bind(did, rkey, cid || null)
    .run();
}

/**
 * Records the two now agree on at these CIDs, in one statement. `was` is the
 * CID the caller compared against: an agreement that moved since (a write
 * here landed meanwhile) is newer, and kept.
 */
export async function noteSpaceCids(
  env: Env,
  did: string,
  agreed: Array<{ rkey: string; cid: string; was: string | null }>
): Promise<void> {
  if (agreed.length === 0) return;
  await env.DB.prepare(
    `UPDATE spaces_subscription_state
        SET cid = (SELECT json_extract(value, '$.cid') FROM json_each(?2)
                    WHERE json_extract(value, '$.rkey') = spaces_subscription_state.rkey)
      WHERE user_did = ?1
        AND EXISTS (SELECT 1 FROM json_each(?2)
                     WHERE json_extract(value, '$.rkey') = spaces_subscription_state.rkey
                       AND json_extract(value, '$.was') IS spaces_subscription_state.cid)`
  )
    .bind(did, JSON.stringify(agreed))
    .run();
}

/**
 * Agreements on records the two now hold alike, with the record's CID where
 * the caller listed it. One already there keeps its CID unless it had none.
 */
export async function noteInSpace(
  env: Env,
  did: string,
  rkeys: string[],
  cids?: Map<string, string>
): Promise<void> {
  if (rkeys.length === 0) return;
  await env.DB.batch(
    rkeys.map((rkey) =>
      env.DB.prepare(
        `INSERT INTO spaces_subscription_state (user_did, rkey, cid) VALUES (?, ?, ?)
         ON CONFLICT(user_did, rkey) DO UPDATE SET cid = COALESCE(cid, excluded.cid)`
      ).bind(did, rkey, cids?.get(rkey) || null)
    )
  );
}

export async function forgetAllInSpace(env: Env, did: string): Promise<void> {
  await env.DB.prepare('DELETE FROM spaces_subscription_state WHERE user_did = ?').bind(did).run();
}

export async function forgetInSpace(env: Env, did: string, rkeys: string[]): Promise<void> {
  if (rkeys.length === 0) return;
  await env.DB.batch(
    rkeys.map((rkey) =>
      env.DB.prepare('DELETE FROM spaces_subscription_state WHERE user_did = ? AND rkey = ?').bind(
        did,
        rkey
      )
    )
  );
}

/**
 * The most one sync removes on the space's say-so, in either direction: a
 * listing that suddenly lacks most of the list (a reset space, a PDS answering
 * from an empty repo) is far likelier a fault than a reader's intent. Past it
 * nothing is removed, and the sync's ordinary merge restores what's missing.
 */
export function massRemovalLimit(known: number): number {
  // A quarter of the list, at least 5, but never half of a short one: a list of
  // four loses at most two, so an emptied space can't empty it.
  return Math.max(1, Math.min(Math.max(5, Math.floor(known / 4)), Math.floor(known / 2)));
}

/**
 * Feeds the space doesn't hold yet: an edit not written, or a feed never agreed
 * on (added while the list went nowhere, or not reached yet). Local-only and
 * kept-private feeds never go there, so never count.
 */
export async function countUnbackedSubscriptions(env: Env, did: string): Promise<number> {
  // The row's rkey is the URI's last segment, as the sync's extractRkey takes
  // it: not every row's URI is `at://did/collection/rkey` (some older rows hold
  // `migrated://follows/<did>/shares`, which goes to the space under "shares").
  // The rtrim strips that last segment, so its length is where the rkey starts.
  // Two such rows can end alike (two follows' `/shares`) and then share one
  // record in the space, so one of them is missing: count those as not reached.
  const rkeyOf = (alias: string) =>
    `substr(${alias}.record_uri, length(rtrim(${alias}.record_uri, replace(${alias}.record_uri, '/', ''))) + 1)`;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM subscriptions_cache c
     WHERE c.user_did = ? AND c.keep_private = 0 AND NOT ${localOnlySql('c')}
       AND (c.pds_dirty = 1
         OR NOT EXISTS (
           SELECT 1 FROM spaces_subscription_state s
           WHERE s.user_did = c.user_did AND s.rkey = ${rkeyOf('c')})
         OR (c.record_uri NOT LIKE 'at://%' AND EXISTS (
           SELECT 1 FROM subscriptions_cache d
           WHERE d.user_did = c.user_did AND d.id <> c.id AND ${rkeyOf('d')} = ${rkeyOf('c')})))`
  )
    .bind(did)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// --- Runs (spaces_subscription_runs) ------------------------------------------

/** How often the background sync may run for one reader. */
export const SPACE_SYNC_INTERVAL_MS = 5 * 60_000;

export interface SubscriptionsSpaceStatus {
  status: SavedSpaceStatus | 'never';
  lastRunAt: number | null;
  lastSuccessAt: number | null;
}

export async function readSpaceSyncStatus(
  env: Env,
  did: string
): Promise<SubscriptionsSpaceStatus> {
  const row = await env.DB.prepare(
    'SELECT last_run_at, status, last_success_at FROM spaces_subscription_runs WHERE user_did = ?'
  )
    .bind(did)
    .first<{ last_run_at: number; status: string; last_success_at: number | null }>();
  if (!row) return { status: 'never', lastRunAt: null, lastSuccessAt: null };
  return {
    status: row.status as SavedSpaceStatus,
    lastRunAt: row.last_run_at,
    lastSuccessAt: row.last_success_at,
  };
}

/**
 * Claim the next background run: true when one is due, and no other request
 * claimed it first (the claim is the conditional write itself).
 */
export async function claimSpaceSync(env: Env, did: string, now = Date.now()): Promise<boolean> {
  const result = await env.DB.prepare(
    `INSERT INTO spaces_subscription_runs (user_did, last_run_at, status)
     VALUES (?, ?, 'running')
     ON CONFLICT (user_did) DO UPDATE SET last_run_at = excluded.last_run_at
     WHERE spaces_subscription_runs.last_run_at <= ?`
  )
    .bind(did, now, now - SPACE_SYNC_INTERVAL_MS)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function noteSpaceSyncRun(
  env: Env,
  did: string,
  status: SavedSpaceStatus,
  succeeded: boolean,
  now = Date.now()
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO spaces_subscription_runs (user_did, last_run_at, status, last_success_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (user_did) DO UPDATE SET
       last_run_at = excluded.last_run_at,
       status = excluded.status,
       last_success_at = COALESCE(excluded.last_success_at, spaces_subscription_runs.last_success_at)`
  )
    .bind(did, now, status, succeeded ? now : null)
    .run();
}

/** Let the next request run a sync straight away (the target just changed). */
export async function resetSpaceSyncClock(env: Env, did: string): Promise<void> {
  await env.DB.prepare('UPDATE spaces_subscription_runs SET last_run_at = 0 WHERE user_did = ?')
    .bind(did)
    .run();
}

export { SUBSCRIPTIONS_COLLECTION };
