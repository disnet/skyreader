/**
 * Running the subscription sync against the private subscriptions space
 * (subscription-store.ts): on Settings' "Check for changes", and in the
 * background when a device loads the feed list, at most every few minutes, so
 * what another app changed in the space reaches Skyreader without asking.
 */

import type { Env, Session } from '../../types';
import { getUserSettings } from '../../routes/settings';
import { syncSubscriptions, type SyncResult } from '../subscription-sync';
import type { QueryLedger } from '../document-store';
import {
  SpaceSubscriptionStore,
  claimSpaceSync,
  noteSpaceSyncRun,
  subscriptionTarget,
} from './subscription-store';

/** Sync calls one background run makes before leaving the rest to the next. */
const MAX_BACKGROUND_PASSES = 3;

/** One sync call against the space, with its outcome noted for Settings. */
export async function syncSubscriptionsSpace(
  session: Session,
  env: Env,
  sessionId?: string,
  ledger?: QueryLedger
): Promise<SyncResult> {
  const store = new SpaceSubscriptionStore(env, session, sessionId);
  const result = await syncSubscriptions(session, env, sessionId, ledger, store);
  await noteSpaceSyncRun(env, session.did, store.status ?? 'failed', result.success);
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
    for (let pass = 0; pass < MAX_BACKGROUND_PASSES; pass++) {
      const result = await syncSubscriptionsSpace(session, env, sessionId);
      if (!result.success || !result.hasMore) return;
    }
  } catch (error) {
    console.warn('[spaces] background subscription sync failed', error);
  }
}
