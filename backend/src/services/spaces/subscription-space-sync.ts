/**
 * Running the subscription sync against the private subscriptions space
 * (subscription-store.ts): on Settings' "Check for changes", and in the
 * background when a device loads the feed list, at most every few minutes, so
 * what another app changed in the space reaches Skyreader without asking.
 */

import type { Env, Session } from '../../types';
import { getUserSettings } from '../../routes/settings';
import { syncSubscriptions, type SyncResult } from '../subscription-sync';
import {
  chargeQueries,
  createQueryLedger,
  D1_QUERIES_PER_INVOCATION,
  type QueryLedger,
} from '../document-store';
import {
  SpaceSubscriptionStore,
  claimSpaceSync,
  noteSpaceSyncRun,
  subscriptionTarget,
} from './subscription-store';

/** Sync calls one background run makes before leaving the rest to the next. */
const MAX_BACKGROUND_PASSES = 3;
/** Kept back for the feed-list read this runs beside, and the sync's own reads. */
const BACKGROUND_QUERY_RESERVE = 150;
/** Reads and probes one pass makes besides its writes. */
const PASS_OVERHEAD = 10;
/** A pass at its batch cap: 50 writes, their agreements, and the bookkeeping. */
const PASS_WORST_CASE = 150;

/** One sync call against the space, with its outcome noted for Settings. */
export async function syncSubscriptionsSpace(
  session: Session,
  env: Env,
  sessionId?: string,
  ledger?: QueryLedger
): Promise<SyncResult> {
  const store = new SpaceSubscriptionStore(env, session, sessionId);
  const result = await syncSubscriptions(session, env, sessionId, ledger, store);
  // What Settings says: a space that answered but a sync that didn't land is a
  // failure, and a missing space after a sync that wrote nothing means there was
  // nothing to back up.
  const status = !result.success
    ? store.status && store.status !== 'available' && store.status !== 'missing'
      ? store.status
      : 'failed'
    : 'available';
  await noteSpaceSyncRun(env, session.did, status, result.success);
  return result;
}

/**
 * The background run. Call inside `ctx.waitUntil`: it never throws. Does
 * nothing unless the reader's records go to the space and a run is due.
 */
export async function maybeSyncSubscriptionsSpace(
  env: Env,
  session: Session,
  sessionId?: string
): Promise<void> {
  try {
    const settings = await getUserSettings(env, session.did);
    if (subscriptionTarget(settings, session) !== 'space') return;
    if (!(await claimSpaceSync(env, session.did))) return;
    // One ledger across the passes: they share the request's D1 ceiling.
    const ledger = createQueryLedger(D1_QUERIES_PER_INVOCATION - BACKGROUND_QUERY_RESERVE);
    for (let pass = 0; pass < MAX_BACKGROUND_PASSES; pass++) {
      const result = await syncSubscriptionsSpace(session, env, sessionId, ledger);
      if (!result.success || !result.hasMore) return;
      // Each space write is a fetch and an agreement row, which the sync
      // doesn't charge itself; leave the rest when another pass might not fit.
      chargeQueries(ledger, result.pushedToPds * 2 + PASS_OVERHEAD);
      if (ledger.spent + PASS_WORST_CASE > ledger.limit) return;
    }
  } catch (error) {
    console.warn('[spaces] background subscription sync failed', error);
  }
}
