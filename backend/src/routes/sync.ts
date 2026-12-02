import type { Env } from '../types';
import { getSessionFromRequest, getSessionIdFromRequest } from '../services/oauth';
import { getUserSettings, updateSyncTimestamp } from './settings';
import {
  syncSubscriptions,
  countDirtySubscriptions,
  type SyncResult as SubscriptionSyncResult,
} from '../services/subscription-sync';
import {
  reconcileAtmosphereSubscriptions,
  type AtmosphereSyncResult,
} from '../services/atmosphere-subscription-sync';
import { createQueryLedger, D1_QUERIES_PER_INVOCATION } from '../services/document-store';
import {
  countUnbackedSubscriptions,
  readSpaceSyncStatus,
  sessionMayUseSubscriptionsSpace,
  subscriptionTarget,
  type SubscriptionTarget,
  type SubscriptionsSpaceStatus,
} from '../services/spaces/subscription-store';
import { syncSubscriptionsSpace } from '../services/spaces/subscription-space-sync';

/**
 * What a sync request keeps back from the ledger for the D1 work it does outside the
 * terms it charges: the tier and count reads, the PDS-push bookkeeping, the settings
 * and session rows. The terms big enough to matter are charged for real — the pull's
 * insert batch, and the Atmosphere reconcile's graph listing plus its `MAX_OPS`
 * cross-PDS operations, which on their own could account for the whole of this
 * reserve if they were left inside it.
 */
const SYNC_QUERY_RESERVE = 100;

export interface FullSyncResult {
  success: boolean;
  subscriptions?: SubscriptionSyncResult;
  /** Present when Atmospheric subscription sync is enabled. */
  atmosphere?: AtmosphereSyncResult;
  error?: string;
  /** If true, there's more work to do - call sync again */
  hasMore?: boolean;
  /**
   * Set when the user's PDS moved (migration) and their tokens no longer work
   * against the new host — they must reconnect their account to resume sync.
   */
  needsReauth?: boolean;
}

export interface SyncStatusResponse {
  pdsSyncEnabled: boolean;
  /** Where the feed list's records go: the public repo, the private space, or nowhere. */
  target: SubscriptionTarget;
  /**
   * The private subscriptions space, while Atmospheric sync is off: whether this
   * sign-in may use it, and how its last sync went.
   */
  space?: SubscriptionsSpaceStatus & { scopeGranted: boolean };
  lastSyncSubscriptions: number | null;
  /**
   * Subscriptions carrying a local edit that hasn't reached the PDS. Zero is the
   * steady state — every mutation write-throughs — so this is the honest answer
   * to "is my feed list in step?", which a last-synced timestamp never was.
   */
  pendingSubscriptions: number;
}

// POST /api/sync/full - Full sync (subscriptions only)
export async function handleFullSync(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Records go to the public repo, or (Atmospheric sync off) the private space.
  const settings = await getUserSettings(env, session.did);
  const target = subscriptionTarget(settings, session);
  if (!target) {
    return new Response(
      JSON.stringify({
        error: 'PDS sync is not enabled',
        code: 'sync_disabled',
      }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  const result: FullSyncResult = { success: true };

  try {
    // Sync subscriptions. Pass the session id so the PDS client can self-heal a
    // stale host after a PDS migration (re-resolve + persist + retry).
    const sessionId = getSessionIdFromRequest(request) ?? undefined;
    // One ledger for the whole request. Both halves of this route write
    // subscriptions into the same invocation, so they have to be admitted against
    // one another's spend — sized apart, a large restore plus a graph import would
    // go over D1's per-invocation ceiling.
    const ledger = createQueryLedger(D1_QUERIES_PER_INVOCATION - SYNC_QUERY_RESERVE);
    const subResult =
      target === 'space'
        ? await syncSubscriptionsSpace(session, env, sessionId, ledger)
        : await syncSubscriptions(session, env, sessionId, ledger);
    result.subscriptions = subResult;

    if (subResult.success) {
      await updateSyncTimestamp(env, session.did, 'subscriptions');
    }

    if (subResult.hasMore) {
      result.hasMore = true;
    }

    if (subResult.needsReauth) {
      result.needsReauth = true;
    }

    result.success = subResult.success;

    // Reconcile standard.site follows ↔ Skyreader. This rides the same
    // Atmospheric-sync switch (the graph edges are the public mirror), so it
    // always runs while PDS sync is on — no separate opt-in — and never for the
    // private space.
    if (target === 'space') {
      return new Response(JSON.stringify(result), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const atmoResult = await reconcileAtmosphereSubscriptions(session, env, ctx, ledger);
    result.atmosphere = atmoResult;
    if (atmoResult.hasMore) {
      result.hasMore = true;
    }
    // A reconcile failure shouldn't flip an otherwise-successful subscription
    // sync to failed (it's best-effort and self-heals next run); surface it via
    // the atmosphere field instead.

    return new Response(JSON.stringify(result), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Full sync error:', error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : 'Sync failed',
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}

// POST /api/sync/subscriptions - Sync subscriptions only
export async function handleSyncSubscriptions(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Records go to the public repo, or (Atmospheric sync off) the private space.
  const settings = await getUserSettings(env, session.did);
  const target = subscriptionTarget(settings, session);
  if (!target) {
    return new Response(
      JSON.stringify({
        error: 'PDS sync is not enabled',
        code: 'sync_disabled',
      }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  try {
    const sessionId = getSessionIdFromRequest(request) ?? undefined;
    const ledger = createQueryLedger(D1_QUERIES_PER_INVOCATION - SYNC_QUERY_RESERVE);
    const result =
      target === 'space'
        ? await syncSubscriptionsSpace(session, env, sessionId, ledger)
        : await syncSubscriptions(session, env, sessionId, ledger);

    if (result.success) {
      await updateSyncTimestamp(env, session.did, 'subscriptions');
    }

    return new Response(JSON.stringify(result), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Subscription sync error:', error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : 'Sync failed',
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}

// GET /api/sync/status - Get sync status
export async function handleSyncStatus(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const settings = await getUserSettings(env, session.did);

    const target = subscriptionTarget(settings, session);
    const response: SyncStatusResponse = {
      pdsSyncEnabled: settings.pdsSyncEnabled,
      target,
      lastSyncSubscriptions: settings.lastPdsSyncSubscriptions,
      // For the space, also the feeds it doesn't hold yet: a list moved there
      // from Skyreader alone owes it every feed, flagged or not.
      pendingSubscriptions:
        target === 'space'
          ? await countUnbackedSubscriptions(env, session.did)
          : target
            ? await countDirtySubscriptions(env, session.did)
            : 0,
      ...(settings.pdsSyncEnabled
        ? {}
        : {
            space: {
              ...(await readSpaceSyncStatus(env, session.did)),
              scopeGranted: sessionMayUseSubscriptionsSpace(session),
            },
          }),
    };

    return new Response(JSON.stringify(response), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Get sync status error:', error);
    return new Response(JSON.stringify({ error: 'Failed to get sync status' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
