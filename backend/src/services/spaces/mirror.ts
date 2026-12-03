/**
 * Best-effort mirror of D1 saves into the user's personal atproto Space. See
 * `docs/plans/SPACES_SAVES_SPIKE.md`.
 *
 * Rules this file exists to hold:
 *
 *  - **D1 stays canonical.** The mirror is a projection. Nothing here is ever
 *    awaited by an HTTP handler; every entry point swallows its own failures.
 *  - **Only for a session that may write the space.** Every entry point checks
 *    the session's grant first (`sessionMayUseSpace`), before any D1 read or PDS
 *    call, so a reader who signed in before Skyreader asked for the space scope
 *    costs nothing until they grant it.
 *  - **Silent on PDSes without Spaces.** The capability probe caches its verdict
 *    (including the negative one) per isolate, so a reader on a PDS that has no
 *    Spaces pays one failed call, not one per save.
 */

import type { Env, Session } from '../../types';
import { createPDSClient } from '../pds-client';
import { grantsScopes } from '../scope-check';
import { SAVED_SPACE_SCOPE } from '../../config/scopes';
import { recordCid, type CborValue } from '../archive/dag-cbor';
import { startSpacesBackfill } from './backfill';
import { SpacesClient, PERSONAL_SPACE_POLICY } from './client';
import { savedRowToSpaceRecord, type SavedRowForSpace } from './record';
import {
  HIGHLIGHTS_SPACE_SKEY,
  HIGHLIGHTS_SPACE_TYPE,
  SAVED_COLLECTION,
  SAVED_SPACE_SKEY,
  SAVED_SPACE_TYPE,
  SUBSCRIPTIONS_SPACE_SKEY,
  SUBSCRIPTIONS_SPACE_TYPE,
  formatSpaceRef,
} from './refs';
import {
  isSpaceAccessDenied,
  isSpaceAlreadyExists,
  isSpaceNotFound,
  isSpaceRequestRejected,
  isSpacesUnsupported,
  sessionCall,
} from './transport';

/** Whether this session may write the reader's saved-space (it granted SAVED_SPACE_SCOPE). */
export function sessionMayUseSpace(session: Pick<Session, 'did' | 'grantedScopes'>): boolean {
  return grantsScopes(session.grantedScopes, [SAVED_SPACE_SCOPE], session.did);
}

/** A space client bound to the user's own PDS via their session. */
export function spacesClientForSession(session: Session): SpacesClient {
  return new SpacesClient(sessionCall(createPDSClient(session)));
}

/**
 * Why a space is or isn't available. Callers that only mirror treat every
 * non-`available` reason alike; the diff route reports them separately so a
 * transient failure isn't mistaken for "this PDS has no space".
 */
export type SavedSpaceStatus =
  'available' | 'missing' | 'unsupported' | 'denied' | 'rejected' | 'failed';

export interface SavedSpaceResolution {
  /** The space ref, or null when it isn't available. */
  space: string | null;
  status: SavedSpaceStatus;
}

interface CapabilityVerdict extends SavedSpaceResolution {
  checkedAt: number;
  ttlMs: number;
}

const CAPABILITY_TTL_MS = 10 * 60 * 1000;
/** For verdicts we can't fully trust (an ambiguous `InvalidRequest`). */
const SHORT_CAPABILITY_TTL_MS = 60 * 1000;
const capabilityCache = new Map<string, CapabilityVerdict>();

/** Which of a reader's personal spaces: its type and (constant) key. */
export interface SpaceKind {
  type: string;
  skey: string;
}
export const SAVED_SPACE: SpaceKind = { type: SAVED_SPACE_TYPE, skey: SAVED_SPACE_SKEY };
export const SUBSCRIPTIONS_SPACE: SpaceKind = {
  type: SUBSCRIPTIONS_SPACE_TYPE,
  skey: SUBSCRIPTIONS_SPACE_SKEY,
};
export const HIGHLIGHTS_SPACE: SpaceKind = {
  type: HIGHLIGHTS_SPACE_TYPE,
  skey: HIGHLIGHTS_SPACE_SKEY,
};

function capabilityKey(did: string, kind: SpaceKind): string {
  return `${did} ${kind.type}`;
}

/** Test seam. */
export function clearSpaceCapabilityCache(): void {
  capabilityCache.clear();
}

/** Drop a verdict the PDS has just contradicted (e.g. the space is gone). */
export function evictSpaceCapability(did: string, kind: SpaceKind = SAVED_SPACE): void {
  capabilityCache.delete(capabilityKey(did, kind));
}

function cacheCapability(key: string, verdict: CapabilityVerdict): void {
  // Sweep expired verdicts so the map is bounded by recently active users, not
  // every DID the isolate has ever seen (same policy as the credential cache).
  const now = Date.now();
  for (const [key, entry] of capabilityCache) {
    if (now - entry.checkedAt >= entry.ttlMs) capabilityCache.delete(key);
  }
  capabilityCache.set(key, verdict);
}

/**
 * Resolve (and, once, create) the user's saved-space.
 *
 * Personal space: the authority is the user's own DID, so there is no third
 * party to ask and no membership to grant — every policy authorizes the
 * authority's own account, so the member list stays empty. `getSpace` is the probe; `createSpace` runs only when it says
 * the space isn't there.
 *
 * Returns null for "not available", which covers both "this PDS doesn't do
 * Spaces" and "the call failed" — the caller treats them identically.
 *
 * `create: false` makes this a pure probe (for read-only callers like the diff
 * route and unsaves): a missing space returns null, uncached, instead of being
 * created.
 */
export async function ensureSavedSpace(
  session: Session,
  client: SpacesClient = spacesClientForSession(session),
  options: { create?: boolean } = {}
): Promise<string | null> {
  return (await resolveSavedSpace(session, client, options)).space;
}

/** `ensureSavedSpace`, plus the reason when the space isn't available. */
export async function resolveSavedSpace(
  session: Session,
  client: SpacesClient = spacesClientForSession(session),
  options: { create?: boolean } = {}
): Promise<SavedSpaceResolution> {
  return resolveSpace(session, client, SAVED_SPACE, options);
}

/** Resolve (and, unless `create: false`, create) one of the reader's personal spaces. */
export async function resolveSpace(
  session: Pick<Session, 'did'>,
  client: SpacesClient,
  kind: SpaceKind,
  { create = true }: { create?: boolean } = {}
): Promise<SavedSpaceResolution> {
  const key = capabilityKey(session.did, kind);
  const cached = capabilityCache.get(key);
  if (cached && Date.now() - cached.checkedAt < cached.ttlMs) {
    return { space: cached.space, status: cached.status };
  }

  const space = formatSpaceRef(session.did, kind.type, kind.skey);
  let verdict: string | null = null;
  let status: SavedSpaceStatus = 'available';
  let cacheVerdict = true;
  let ttlMs = CAPABILITY_TTL_MS;

  try {
    await client.getSpace(space);
    verdict = space;
  } catch (error) {
    if (isSpaceNotFound(error) && !create) {
      // Read-only probe: nothing to report yet, and nothing worth caching.
      status = 'missing';
      cacheVerdict = false;
    } else if (isSpaceNotFound(error)) {
      try {
        const created = await client.createSpace({
          spaceType: kind.type,
          skey: kind.skey,
          policy: PERSONAL_SPACE_POLICY,
        });
        verdict = created.space || space;
      } catch (createError) {
        if (isSpaceAlreadyExists(createError)) {
          // A concurrent save created it between our probe and our create.
          verdict = space;
        } else {
          // Creation may have failed after the capability probe succeeded. Let a
          // later save retry instead of turning that outage into a negative TTL.
          status = 'failed';
          cacheVerdict = false;
          console.warn('[spaces] createSpace failed', describe(createError));
        }
      }
    } else if (isSpacesUnsupported(error)) {
      // Expected for PDSes without Spaces. Cached, so a reader on one pays for
      // the capability probe only once per TTL.
      status = 'unsupported';
      console.warn('[spaces] PDS does not support Spaces', describe(error));
    } else if (isSpaceAccessDenied(error)) {
      // Includes an OAuth session with no space scope — stable for the TTL.
      status = 'denied';
      console.warn('[spaces] getSpace unavailable', describe(error));
    } else if (isSpaceRequestRejected(error)) {
      // Either an ordinary PDS refusing an unknown method, or a Spaces PDS
      // rejecting our parameters (e.g. a space-ref format change between alpha
      // releases). Don't claim which; cache briefly so neither case floods.
      status = 'rejected';
      ttlMs = SHORT_CAPABILITY_TTL_MS;
      console.warn('[spaces] getSpace rejected the request', describe(error));
    } else {
      // A network or server failure says nothing about capability. Do not turn
      // it into a ten-minute negative verdict; the next save should retry.
      status = 'failed';
      cacheVerdict = false;
      console.warn('[spaces] getSpace failed transiently', describe(error));
    }
  }

  if (cacheVerdict) {
    cacheCapability(key, { space: verdict, status, checkedAt: Date.now(), ttlMs });
  }
  return { space: verdict, status };
}

export const SAVED_ROW_COLUMNS =
  'rkey, url, title, author, description, content_type, domain, image, word_count, published_at, saved_at, source, item_guid';

/**
 * Mirror one save into the space. Call inside `ctx.waitUntil` — it never throws
 * and never returns anything the request path should branch on.
 */
export async function mirrorSaveToSpace(
  env: Env,
  session: Session,
  rkey: string,
  /** Test seam; built only once the scope check has passed. */
  injectedClient?: SpacesClient
): Promise<void> {
  if (!sessionMayUseSpace(session)) return;

  try {
    const row = await env.DB.prepare(
      `SELECT ${SAVED_ROW_COLUMNS} FROM saved_articles WHERE user_did = ? AND rkey = ?`
    )
      .bind(session.did, rkey)
      .first<SavedRowForSpace>();

    if (!row) return;

    // One client for every call below, so a DPoP nonce learned on one is reused
    // by the next. (PDSClient instances don't share nonces, so on a warm
    // capability cache — no probe — the put itself takes the nonce challenge.)
    const client = injectedClient ?? spacesClientForSession(session);
    let space = await ensureSavedSpace(session, client);
    if (!space) return;

    const record = savedRowToSpaceRecord(row);
    const put = (target: string) =>
      client.putRecord({
        space: target,
        repo: session.did,
        collection: SAVED_COLLECTION,
        // Same rkey as D1, so the mapping between the two stores is implicit and
        // no migration or join table is needed.
        rkey: row.rkey,
        record: record as unknown as Record<string, unknown>,
      });

    let written;
    try {
      written = await put(space);
    } catch (error) {
      if (!isSpaceNotFound(error)) throw error;
      // The cached verdict is stale — the space was deleted or reset since. Drop
      // it, re-resolve (recreating the space), and retry once.
      evictSpaceCapability(session.did);
      space = await ensureSavedSpace(session, client);
      if (!space) return;
      written = await put(space);
    }
    // Mirror writes and deletes run as unordered waitUntil tasks, so an unsave
    // can finish its deleteRecord before this put lands. Re-check D1 and retract
    // the record if the save is already gone — D1 is canonical.
    const stillSaved = await env.DB.prepare(
      'SELECT 1 FROM saved_articles WHERE user_did = ? AND rkey = ?'
    )
      .bind(session.did, rkey)
      .first();
    // Bookkeeping for the backfill: Skyreader wrote this record, so a pass
    // must never take it for another app's (and import it back as a save). A
    // PDS that answers without a cid leaves the record's CID unknown (''), which
    // the next scan settles by reading it.
    const d1Cid = await recordCid(record as unknown as CborValue);
    await noteMirrored(env, session.did, rkey, written.cid ?? '', d1Cid);
    if (!stillSaved) {
      // The agreement stays if this delete fails, so a pass deletes it later.
      await client.deleteRecord({ space, repo: session.did, collection: SAVED_COLLECTION, rkey });
      await noteRetracted(env, session.did, [rkey]);
      return;
    }
    // The first save into the space brings the rest of the Saved list with it:
    // a paced background pass (backfill.ts), once per reader.
    await startSpacesBackfill(env, session.did);
  } catch (error) {
    console.warn('[spaces] mirrorSaveToSpace failed', { rkey, error: describe(error) });
  }
}

/**
 * Remove saves from the space. Same contract as `mirrorSaveToSpace`.
 *
 * Takes every rkey an unsave removed so they share one probe and one client
 * (one DPoP nonce) rather than racing N of each. Never creates the space: a
 * missing space has nothing to delete.
 */
export async function mirrorDeleteFromSpace(
  env: Env,
  session: Session,
  rkeys: string | string[],
  /** Test seam; built only once the scope check has passed. */
  injectedClient?: SpacesClient
): Promise<void> {
  if (!sessionMayUseSpace(session)) return;
  const keys = typeof rkeys === 'string' ? [rkeys] : rkeys;
  if (keys.length === 0) return;

  try {
    const client = injectedClient ?? spacesClientForSession(session);
    const space = await ensureSavedSpace(session, client, { create: false });
    if (!space) return;

    for (const rkey of keys) {
      try {
        await client.deleteRecord({ space, repo: session.did, collection: SAVED_COLLECTION, rkey });
        await noteRetracted(env, session.did, [rkey]);
      } catch (error) {
        if (isSpaceNotFound(error)) {
          // The space is gone, so the records are too. Drop the stale verdict.
          evictSpaceCapability(session.did);
          return;
        }
        console.warn('[spaces] mirrorDeleteFromSpace failed', { rkey, error: describe(error) });
      }
    }
  } catch (error) {
    console.warn('[spaces] mirrorDeleteFromSpace failed', { rkeys: keys, error: describe(error) });
  }
}

/**
 * Read every mirrored save row for a user, in the shape the record mapping wants.
 * Backed saves (record_uri NULL) are never mirrored, so counting them would report
 * drift no mirror path can ever close.
 */
export async function readSavedRowsForSpace(env: Env, did: string): Promise<SavedRowForSpace[]> {
  const result = await env.DB.prepare(
    `SELECT ${SAVED_ROW_COLUMNS} FROM saved_articles
     WHERE user_did = ? AND record_uri IS NOT NULL ORDER BY saved_at DESC`
  )
    .bind(did)
    .all<SavedRowForSpace>();
  return result.results ?? [];
}

/** Record what the space now holds for one save (the live mirror and the backfill). */
/**
 * Record that the space holds this save: `cid` is the space record's, `d1Cid`
 * the CID of the record D1's row maps to (equal when Skyreader wrote it).
 */
export async function noteMirrored(
  env: Env,
  did: string,
  rkey: string,
  cid: string,
  d1Cid: string,
  now = Date.now()
) {
  await env.DB.prepare(
    `INSERT INTO spaces_mirror_state (user_did, rkey, cid, d1_cid, seen_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_did, rkey) DO UPDATE
       SET cid = excluded.cid, d1_cid = excluded.d1_cid, seen_at = excluded.seen_at`
  )
    .bind(did, rkey, cid, d1Cid, now)
    .run();
}

export async function noteRetracted(env: Env, did: string, rkeys: string[]) {
  if (rkeys.length === 0) return;
  await env.DB.prepare(
    'DELETE FROM spaces_mirror_state WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))'
  )
    .bind(did, JSON.stringify(rkeys))
    .run();
}

function describe(error: unknown): string {
  if (error instanceof Error)
    return `${(error as { code?: string }).code ?? error.name}: ${error.message}`;
  return String(error);
}
