import type { Env, Session } from '../types';
import { feedUrlKey, feedUrlKeySql } from '../services/feed-url-key';
import { getSessionFromRequest } from '../services/oauth';
import { warmFeedIntoArchive, warmFeedsIntoArchive } from './feeds-v2';
import { getUserSettings } from './settings';
import {
  pushSubscriptionToPds,
  pushDirtySubscriptions,
  deleteSubscriptionFromPds,
  clearSubscriptionDirty,
  clearSubscriptionsDirty,
  // Writes per applyWrites, the size the reconciler found reliable.
  MAX_BATCH_SIZE as PDS_WRITE_BATCH,
} from '../services/subscription-sync';
import {
  linkblogPublicationUri,
  writeAtmosphereSubscription,
  deleteAtmosphereSubscription,
} from '../services/atmosphere-subscription';
import { createPDSClient, type WriteOp } from '../services/pds-client';
import {
  subscriptionStoreFor,
  subscriptionTarget,
  type SubscriptionTarget,
} from '../services/spaces/subscription-store';
import { enqueueAuthorBackfills } from '../services/jobs';
import { isValidRkey, invalidRkeyResponse } from '../utils/validation';
import { generateTid } from '../utils/tid';
import { fetchProfiles } from '../services/bsky-appview';
import { getUserTierLimits } from '../services/user-tier';
import { blockSenderStatements, isNewsletterSubscription } from '../services/newsletters';
import { bskySourceDeleteStatements, isBskySourceSubscription } from '../services/bsky-sources';
import { isPushSubscription } from '../services/push-feeds';
import {
  isLocalOnlySubscription,
  localOnlySql,
  notLocalOnlySql,
} from '../services/local-only-sources';
import {
  getLinkblogTarget,
  getPageHiddenAuthors,
  linkblogBaseUrl,
} from '../services/linkblog-sync';
import { chunkArray } from './reading';
import { skipBacklogForUser } from '../services/backlog-skip';
import { enqueueJobs } from '../services/jobs';
import { log, serializeError } from '../utils/logger';
import { privateFeedSignal } from '../services/private-feed';

/**
 * Subscriptions per POST /api/subscriptions/bulk. Each is an INSERT in one D1
 * batch, under the invocation's query budget with room to spare. The client
 * sends 200 at a time (stores/subscriptions.svelte.ts); the ceiling sits above
 * that so a tab still running the one-request client keeps working for a
 * mid-sized OPML.
 */
export const MAX_BULK_SUBSCRIPTIONS = 500;
// Individual putRecord calls after a failed batch, per import request.
const MAX_FALLBACK_PUTS = 10;

/**
 * Helper to sync subscription to PDS in background (fire and forget)
 * Takes the target (subscriptionTarget) to avoid redundant DB lookups: the public
 * repo, the private subscriptions space, or nowhere.
 */
async function maybePushToPds(
  env: Env,
  session: Session,
  target: SubscriptionTarget,
  rkey: string,
  feedUrl: string,
  title?: string,
  siteUrl?: string,
  sourceType?: string,
  subjectDid?: string,
  collectionNsid?: string,
  customTitle?: string,
  customIconUrl?: string,
  category?: string
): Promise<void> {
  console.log('[PDS Sync] maybePushToPds called:', {
    target,
    rkey,
    feedUrl,
    sourceType,
    subjectDid,
    hasPdsUrl: !!session.pdsUrl,
    pdsUrl: session.pdsUrl,
    hasAccessToken: !!session.accessToken,
    hasDpopKey: !!session.dpopPrivateKey,
  });

  const store = subscriptionStoreFor(env, session, target);
  if (!store) {
    console.log('[PDS Sync] Sync disabled, skipping');
    return;
  }
  // Newsletters and Bluesky likes/bookmarks are private and local-only
  // (services/local-only-sources.ts).
  if (isLocalOnlySubscription(feedUrl, sourceType)) return;

  try {
    // A feed the reader chose to keep off their PDS. Asked here rather than at
    // each caller, so no edit path can publish it by forgetting to check.
    if (await isKeptPrivate(env, session.did, rkey)) return;

    console.log('[PDS Sync] Pushing subscription to PDS...');
    const result = await pushSubscriptionToPds(
      session,
      rkey,
      feedUrl,
      title,
      siteUrl,
      sourceType,
      subjectDid,
      collectionNsid,
      customTitle,
      customIconUrl,
      category,
      store
    );
    if (result.success) {
      // Only now is the record's debt settled. The flag was written in the
      // request path before this fire-and-forget push was scheduled, so a
      // failure here (or a worker that never runs it) leaves it standing and
      // the next sync repairs the record instead of losing the edit silently.
      await clearSubscriptionDirty(env, session.did, rkey);
      console.log('[PDS Sync] Successfully pushed subscription to PDS');
    } else {
      console.error(`[PDS Sync] Failed to push subscription: ${result.error}`);
    }
  } catch (error) {
    console.error('[PDS Sync] Error pushing subscription:', error);
  }
}

/**
 * Write/delete the portable "subscribe via the Atmosphere" record
 * (site.standard.graph.subscription) when a subscription is a linkblog follow.
 * Gated behind Atmospheric sync, mirroring how the feed list is treated as the
 * opt-in, publicly-visible part. Best-effort + background: a failure here never
 * blocks the follow itself (the skyreader subscription is the source of truth).
 */
async function maybeSyncAtmosphereSubscription(
  session: Session,
  pdsSyncEnabled: boolean,
  op: 'create' | 'delete',
  sourceType: string | undefined | null,
  feedUrl: string | undefined | null
): Promise<void> {
  if (!pdsSyncEnabled) return;
  const publicationUri = linkblogPublicationUri(sourceType, feedUrl);
  if (!publicationUri) return;

  try {
    const result =
      op === 'create'
        ? await writeAtmosphereSubscription(session, publicationUri)
        : await deleteAtmosphereSubscription(session, publicationUri);
    if (!result.success) {
      console.error(`[Atmosphere] Failed to ${op} subscription record: ${result.error}`);
    }
  } catch (error) {
    console.error(`[Atmosphere] Error during ${op} of subscription record:`, error);
  }
}

/**
 * Helper to delete subscription from PDS.
 *
 * Deletes must be awaited by the HTTP handler. If we only schedule them with waitUntil,
 * a sync that starts immediately after the response can pull the still-existing PDS
 * record back into the local cache, making the unsubscribe appear to do nothing.
 */
async function deleteFromPdsIfEnabled(
  env: Env,
  session: Session,
  target: SubscriptionTarget,
  rkey: string
): Promise<void> {
  const store = subscriptionStoreFor(env, session, target);
  if (!store) return;

  const result = await deleteSubscriptionFromPds(session, rkey, store);
  if (!result.success && target === 'space') {
    // The private space can't resurrect it the way the public repo can: the
    // record was agreed on when written, so the next space sync deletes it as
    // removed here. Don't hold the unsubscribe on a PDS without Spaces, or down.
    console.warn(`[PDS Sync] Couldn't remove ${rkey} from the space yet: ${result.error}`);
    return;
  }
  if (!result.success) {
    throw new Error(`Failed to delete subscription from PDS: ${result.error}`);
  }
}

/**
 * Take a feed's record off the PDS as it's made private. With sync on this is
 * fail-loud, like an unsubscribe: the reader must never be told a feed is
 * private while it's still published. With sync off it's best-effort: a record
 * from an earlier spell of sync can still be sitting there, and keep_private
 * stops the sync from ever repairing it, so it has to go now. But a reader who
 * never synced has none, and that mustn't block the choice.
 */
async function takeOffPds(
  env: Env,
  session: Session,
  target: SubscriptionTarget,
  rkey: string
): Promise<void> {
  if (target === 'pds') return deleteFromPdsIfEnabled(env, session, 'pds', rkey);
  // The private space holds no kept-private feed either; the sync takes one
  // down if a push raced the choice.
  if (target === 'space') {
    const removed = await deleteSubscriptionFromPds(
      session,
      rkey,
      subscriptionStoreFor(env, session, 'space')!
    );
    if (!removed.success) {
      console.warn(
        `[PDS Sync] Couldn't remove kept-private record from the space: ${removed.error}`
      );
    }
  }
  try {
    const result = await deleteSubscriptionFromPds(session, rkey);
    if (!result.success) {
      console.warn(`[PDS Sync] Couldn't remove kept-private record ${rkey}: ${result.error}`);
    }
  } catch (error) {
    console.warn(`[PDS Sync] Couldn't remove kept-private record ${rkey}:`, error);
  }
}

/**
 * Remove the portable Atmosphere subscription (the site.standard.graph.subscription
 * edge) for a deleted linkblog follow. Awaited and fail-loud, unlike the
 * fire-and-forget create path.
 *
 * When Atmospheric subscription sync is on, reconcile reads a still-present graph
 * edge as a live follow and re-imports the publication — so a silently-failed edge
 * removal would resurrect the very sub the user just deleted. Throwing here aborts
 * the local delete before it happens; the subscription then self-heals back to a
 * consistent "still followed" state (the next sync re-pushes the app.skyreader
 * record) and the user can retry. No-op for non-publication subs or when PDS sync
 * is off.
 */
async function deleteAtmosphereSubscriptionIfEnabled(
  session: Session,
  pdsSyncEnabled: boolean,
  sourceType: string | undefined | null,
  feedUrl: string | undefined | null
): Promise<void> {
  if (!pdsSyncEnabled) return;
  const publicationUri = linkblogPublicationUri(sourceType, feedUrl);
  if (!publicationUri) return;

  const result = await deleteAtmosphereSubscription(session, publicationUri);
  if (!result.success) {
    throw new Error(`Failed to delete Atmosphere subscription record: ${result.error}`);
  }
}

/**
 * Helper to bulk push subscriptions to PDS in background (fire and forget)
 * Lists existing PDS records first to build proper create/update/skip operations
 */
async function maybeBulkPushToPds(
  env: Env,
  session: Session,
  target: SubscriptionTarget,
  subscriptions: Array<{
    rkey: string;
    feedUrl: string;
    title?: string;
    customTitle?: string;
    customIconUrl?: string;
    category?: string;
  }>
): Promise<void> {
  const pdsClient = subscriptionStoreFor(env, session, target);
  if (!pdsClient || subscriptions.length === 0) {
    console.log('[PDS Sync] Bulk sync disabled or no subscriptions, skipping');
    return;
  }

  console.log(`[PDS Sync] Batch pushing ${subscriptions.length} subscriptions to PDS...`);

  const collection = 'app.skyreader.feed.subscription';

  // List existing PDS records to determine create vs update vs skip
  const listResult = await pdsClient.listAllRecords<{
    feedUrl: string;
    title?: string;
    customTitle?: string;
    customIconUrl?: string;
    category?: string;
  }>(collection, { maxPages: 20 });

  if (!listResult.success) {
    console.error(`[PDS Sync] Failed to list PDS records: ${listResult.error}`);
    return;
  }

  // Build lookup maps by rkey and feedUrl
  const pdsByRkey = new Map<
    string,
    {
      feedUrl: string;
      title?: string;
      customTitle?: string;
      customIconUrl?: string;
      category?: string;
    }
  >();
  const pdsByFeedUrl = new Set<string>();
  for (const record of listResult.data) {
    const rkey = record.uri.split('/').pop();
    if (rkey) {
      pdsByRkey.set(rkey, record.value);
    }
    if (record.value.feedUrl) {
      pdsByFeedUrl.add(feedUrlKey(record.value.feedUrl));
    }
  }

  // Build write operations
  const writes: WriteOp[] = [];
  let skippedExisting = 0;
  let skippedNoOp = 0;
  // Rows this run puts in step with the PDS: a landed write, or a record the PDS
  // already holds identically. Anything left out keeps its flag and is repaired
  // by the next sync.
  const settledRkeys: string[] = [];

  for (const sub of subscriptions) {
    // Skip if this feedUrl already exists in PDS (avoid duplicates)
    //
    // Settled rather than repaired, unlike the same situation in syncSubscriptions:
    // these rows were just created by the import, so the only thing they "owe" the
    // PDS is a record for this feed — which it already has. An import carries no
    // customTitle/customIconUrl, so updating the existing record with these values
    // would strip fields off it rather than repair anything.
    if (pdsByFeedUrl.has(feedUrlKey(sub.feedUrl))) {
      skippedExisting++;
      settledRkeys.push(sub.rkey);
      continue;
    }

    const newRecord = {
      $type: collection,
      feedUrl: sub.feedUrl,
      title: sub.title,
      // The OPML folder. Leaving it off loses it twice: on the PDS, and then in
      // D1 too, when the Jetstream mirror of this very write lands
      // (upsertSubscriptionFromFirehose takes category from the record).
      category: sub.category,
      createdAt: new Date().toISOString(),
      customTitle: sub.customTitle,
      customIconUrl: sub.customIconUrl,
    };

    const existingRecord = pdsByRkey.get(sub.rkey);
    if (existingRecord) {
      // Rkey exists - check if no-op
      if (
        existingRecord.feedUrl === sub.feedUrl &&
        (existingRecord.title || undefined) === sub.title &&
        (existingRecord.customTitle || undefined) === sub.customTitle &&
        (existingRecord.customIconUrl || undefined) === sub.customIconUrl &&
        (existingRecord.category || undefined) === sub.category
      ) {
        skippedNoOp++;
        settledRkeys.push(sub.rkey);
        continue;
      }
      // Content differs - use update
      writes.push({
        $type: 'com.atproto.repo.applyWrites#update',
        collection,
        rkey: sub.rkey,
        value: newRecord,
      });
    } else {
      // Rkey doesn't exist - use create
      writes.push({
        $type: 'com.atproto.repo.applyWrites#create',
        collection,
        rkey: sub.rkey,
        value: newRecord,
      });
    }
  }

  if (skippedExisting > 0) {
    console.log(`[PDS Sync] Skipped ${skippedExisting} already in PDS (by feedUrl)`);
  }
  if (skippedNoOp > 0) {
    console.log(`[PDS Sync] Skipped ${skippedNoOp} no-op writes`);
  }

  if (writes.length === 0) {
    console.log('[PDS Sync] No writes needed');
    await settle(env, session.did, settledRkeys);
    return;
  }

  const creates = writes.filter((w) => w.$type.endsWith('#create')).length;
  const updates = writes.filter((w) => w.$type.endsWith('#update')).length;
  console.log(
    `[PDS Sync] Applying ${writes.length} writes (${creates} creates, ${updates} updates)...`
  );

  // In batches the PDS takes reliably (services/subscription-sync.ts does the
  // same): one applyWrites for a whole import fails past 200 writes, and large
  // ones fail before that.
  // Individual puts after a failed batch share one budget, to stay under the
  // subrequest limit. Whatever is left stays dirty for the reconciler.
  let fallbackBudget = MAX_FALLBACK_PUTS;
  for (const batch of chunkArray(writes, PDS_WRITE_BATCH)) {
    const result = await pdsClient.applyWrites(batch);
    if (result.success) {
      for (const write of batch) settledRkeys.push(write.rkey);
      console.log(`[PDS Sync] Batch push complete: ${result.data.results.length} succeeded`);
      continue;
    }
    console.error(`[PDS Sync] Batch push failed: ${result.error}`);

    const fallbackBatch = batch.slice(0, fallbackBudget);
    fallbackBudget -= fallbackBatch.length;
    console.log(
      `[PDS Sync] Falling back to individual puts (${fallbackBatch.length} of ${batch.length})...`
    );
    let succeeded = 0;

    for (const write of fallbackBatch) {
      if (write.$type === 'com.atproto.repo.applyWrites#delete') continue;
      const value = write.value as {
        feedUrl: string;
        title?: string;
        customTitle?: string;
        customIconUrl?: string;
      };

      const putResult = await pdsClient.putRecord(collection, write.rkey, write.value);
      if (putResult.success) {
        succeeded++;
        settledRkeys.push(write.rkey);
      } else {
        console.error(
          `[PDS Sync] Failed to put ${write.rkey} (${value.feedUrl}): ${putResult.error}`
        );
      }
    }

    const skipped = batch.length - fallbackBatch.length;
    console.log(
      `[PDS Sync] Fallback complete: ${succeeded}/${fallbackBatch.length} succeeded` +
        (skipped > 0 ? `, ${skipped} skipped (will sync later)` : '')
    );
  }

  await settle(env, session.did, settledRkeys);
}

/**
 * Clear the pending-write flag for records now known to match the PDS.
 */
async function settle(env: Env, did: string, rkeys: string[]): Promise<void> {
  await clearSubscriptionsDirty(env, did, rkeys);
}

/**
 * Helper to bulk delete subscriptions from PDS in background (fire and forget)
 * Uses small batches to stay within PDS and Cloudflare subrequest limits
 */
async function maybeBulkDeleteFromPds(
  env: Env,
  session: Session,
  target: SubscriptionTarget,
  rkeys: string[]
): Promise<void> {
  const pdsClient = subscriptionStoreFor(env, session, target);
  if (!pdsClient || rkeys.length === 0) {
    console.log('[PDS Sync] Bulk delete sync disabled or no rkeys, skipping');
    return;
  }

  console.log(`[PDS Sync] Deleting ${rkeys.length} subscriptions from PDS...`);

  const collection = 'app.skyreader.feed.subscription';
  // Use small batch size to stay within limits (Cloudflare has 50 subrequest limit)
  const BATCH_SIZE = 20;
  let totalDeleted = 0;
  let totalFailed = 0;

  // Process in batches
  for (let i = 0; i < rkeys.length; i += BATCH_SIZE) {
    const batch = rkeys.slice(i, i + BATCH_SIZE);
    console.log(
      `[PDS Sync] Batch deleting ${batch.length} records (${i + 1}-${i + batch.length} of ${rkeys.length})...`
    );

    const writes: WriteOp[] = batch.map((rkey) => ({
      $type: 'com.atproto.repo.applyWrites#delete' as const,
      collection,
      rkey,
    }));

    const result = await pdsClient.applyWrites(writes);
    if (result.success) {
      totalDeleted += batch.length;
      console.log(`[PDS Sync] Batch delete complete: ${batch.length} deleted`);
    } else {
      totalFailed += batch.length;
      // Don't fall back to individual deletes - would hit subrequest limit
      // These will be cleaned up on next full sync
      console.error(`[PDS Sync] Batch delete failed: ${result.error} (${batch.length} records)`);
    }
  }

  console.log(
    `[PDS Sync] Delete complete: ${totalDeleted} deleted, ${totalFailed} failed (will retry on next sync)`
  );
}

// SQL: this row isn't a local-only source (a newsletter, Bluesky likes or
// bookmarks) or a feed the reader kept private. Nothing may mark one dirty —
// the push that would settle the flag skips them.
const NOT_LOCAL_ONLY_ROW = `(${notLocalOnlySql()} AND keep_private = 0)`;

/** Did the reader keep this subscription off their PDS? */
async function isKeptPrivate(env: Env, did: string, rkey: string): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT keep_private FROM subscriptions_cache WHERE user_did = ? AND record_uri = ?'
  )
    .bind(did, `at://${did}/app.skyreader.feed.subscription/${rkey}`)
    .first<{ keep_private: number }>();
  return row?.keep_private === 1;
}

interface CreateSubscriptionRequest {
  feedUrl?: string;
  title?: string;
  siteUrl?: string;
  category?: string;
  tags?: string[];
  source?: string;
  externalRef?: string;
  sourceType?: string;
  subjectDid?: string;
  collectionNsid?: string;
  customTitle?: string;
  customIconUrl?: string;
  /** Keep this feed off the PDS though Atmospheric sync is on. */
  keepPrivate?: boolean;
}

interface BulkCreateSubscriptionsRequest {
  subscriptions: Array<{
    rkey: string;
    feedUrl: string;
    title?: string;
    siteUrl?: string;
    category?: string;
    source?: string;
    externalRef?: string;
  }>;
}

interface BulkDeleteSubscriptionsRequest {
  rkeys: string[];
}

// Counts only ACTIVE subscriptions — the ones Skyreader services (polls + shows).
// The tier limit governs servicing cost, so parked rows (PDS records mirrored
// locally but over the plan's active capacity) don't count against it.
async function countActiveSubscriptions(env: Env, did: string): Promise<number> {
  const result = await env.DB.prepare(
    'SELECT COUNT(*) as count FROM subscriptions_cache WHERE user_did = ? AND active = 1'
  )
    .bind(did)
    .first<{ count: number }>();

  return result?.count || 0;
}

// Counts ALL local rows (active + parked). Gates the mirror cap, which bounds how
// many rows we'll materialize per user regardless of how big their PDS set is.
async function countAllSubscriptions(env: Env, did: string): Promise<number> {
  const result = await env.DB.prepare(
    'SELECT COUNT(*) as count FROM subscriptions_cache WHERE user_did = ?'
  )
    .bind(did)
    .first<{ count: number }>();

  return result?.count || 0;
}

function isValidUrl(url: string): boolean {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

// ── Atmosphere subscribe → local reader subscription ─────────────────────────
//
// "Subscribe via the Atmosphere" (atmosphere.ts) writes the portable
// site.standard.graph.subscription to the visitor's PDS. For a signed-in
// Skyreader user we ALSO create the matching local `atproto.documents`
// subscription so the linkblog actually lands in their reader (and the
// "Open in Skyreader" deep link, which resolves a publication URI to a local
// subscription, has something to resolve to). The local row is created
// unconditionally — decoupled from Atmospheric sync — while the optional mirror
// of the app.skyreader.feed.subscription record to the PDS stays gated on
// pds_sync, exactly like an in-app follow.

// The did:… author of an at:// publication URI (at://<did>/<collection>/<rkey>).
function didFromAtUri(uri: string): string | null {
  const match = uri.match(/^at:\/\/([^/]+)\//);
  return match && match[1].startsWith('did:') ? match[1] : null;
}

// The user's existing atproto.documents subscription for a publication, if any.
// Dedup is by (user, subjectDid, publicationUri) — matching subscription-sync's
// key — so two publications owned by one author DID stay distinct, while we never
// double-add a linkblog already followed in-app or via a prior button click.
async function findDocumentSubscription(
  env: Env,
  userDid: string,
  subjectDid: string,
  publicationUri: string
): Promise<{ record_uri: string } | null> {
  return env.DB.prepare(
    `SELECT record_uri FROM subscriptions_cache
     WHERE user_did = ? AND source_type = 'atproto.documents' AND subject_did = ? AND feed_url = ?`
  )
    .bind(userDid, subjectDid, publicationUri)
    .first<{ record_uri: string }>();
}

// Create the local reader subscription for a linkblog publication if the user
// doesn't already follow that author. Idempotent and non-fatal: any failure here
// must not undo the portable subscribe the caller already wrote.
export async function ensureLocalDocumentSubscription(
  env: Env,
  session: Session,
  ctx: ExecutionContext,
  publicationUri: string
): Promise<void> {
  const subjectDid = didFromAtUri(publicationUri);
  if (!subjectDid) return;

  // Already following this publication (button or in-app) — nothing to do.
  const existing = await findDocumentSubscription(env, session.did, subjectDid, publicationUri);
  if (existing) return;

  // Over the plan's active capacity → mirror the follow as PARKED (saved + on the
  // PDS, just not serviced or shown) rather than skipping it. Skipping created no
  // local row at all, so the follow stayed invisible until a later full sync
  // parked it; doing it here surfaces it in Manage feeds → Parked immediately.
  let active = 1;
  try {
    const limits = await getUserTierLimits(env, session.did);
    // Past the mirror ceiling we don't materialize a row at all — the portable
    // subscribe the caller wrote still lives on the PDS and will sync in once the
    // user frees room. Parking is only "unlimited" up to this cap.
    const total = await countAllSubscriptions(env, session.did);
    if (total >= limits.maxMirroredSubscriptions) {
      console.log('[Atmosphere] At mirror cap; skipping local reader subscription');
      return;
    }
    const count = await countActiveSubscriptions(env, session.did);
    if (count >= limits.maxSubscriptions) active = 0;
  } catch (err) {
    console.error('[Atmosphere] Failed to check subscription limit:', err);
  }

  // Derive a human-readable title up front; with a null title the reader UI falls
  // back to showing the raw publication AT-URI. Mirrors the in-app linkblog
  // follow's "<name>'s links" (linkblogDiscovery.subscribe), resolved from the
  // author's public profile. Best-effort: a failed lookup yields a plain label.
  const profile = (await fetchProfiles([subjectDid])).get(subjectDid);
  const owner = profile?.displayName?.trim() || (profile?.handle ? `@${profile.handle}` : '');
  const title = owner ? `${owner}'s links` : 'Linkblog';

  // The author's public linkblog page, stored as the subscription's siteUrl so
  // the reader can tell a linkblog from an ordinary publication: a connected
  // linkblog's rkey is arbitrary, so the URI alone can't say. (The page renders
  // whichever publication the author currently publishes to, so this survives a
  // later switch.) Only when this publication really is their linkblog — this
  // endpoint takes any standard.site publication — and only while that page is
  // actually served: an author who turned it off would leave us persisting a URL
  // that 404s, and the subscription outlives the moment we stored it.
  const [target, pageHidden] = await Promise.all([
    getLinkblogTarget(env, subjectDid),
    getPageHiddenAuthors(env, [subjectDid]).then((h) => h.length > 0),
  ]);
  const isLinkblog = publicationUri === target.siteUri || publicationUri === target.defaultSiteUri;
  const siteUrl = isLinkblog && !pageHidden ? linkblogBaseUrl(env, subjectDid) : null;

  const rkey = generateTid();
  const recordUri = `at://${session.did}/app.skyreader.feed.subscription/${rkey}`;
  // Settings are read before the insert so the row can be born owing a write to
  // the PDS: the push below is fire-and-forget, and a flag set afterwards would
  // miss a worker that dies in between.
  const settings = await getUserSettings(env, session.did);
  const recordTarget = subscriptionTarget(settings, session);
  await env.DB.prepare(
    `INSERT OR REPLACE INTO subscriptions_cache
     (user_did, record_uri, feed_url, title, site_url, category, created_at, source_type, subject_did, custom_title, custom_icon_url, active, pds_dirty)
     VALUES (?, ?, ?, ?, ?, NULL, unixepoch(), 'atproto.documents', ?, NULL, NULL, ?, ?)`
  )
    .bind(
      session.did,
      recordUri,
      publicationUri,
      title,
      siteUrl,
      subjectDid,
      active,
      recordTarget ? 1 : 0
    )
    .run();

  // Same back-catalogue pull the API subscribe does. Without it this row exists with
  // nothing behind it, and every poll of the new linkblog serves `status:'error'`
  // until the hourly reconcile reaches that author.
  ctx.waitUntil(enqueueAuthorBackfills(env, [subjectDid]));

  // Mirror to the user's PDS subscription list when Atmospheric sync is on, so the
  // reader follow behaves exactly like an in-app one (best-effort, background).
  ctx.waitUntil(
    maybePushToPds(
      env,
      session,
      recordTarget,
      rkey,
      publicationUri,
      title,
      siteUrl ?? undefined,
      'atproto.documents',
      subjectDid
    )
  );
}

// Remove the local reader subscription that mirrors a linkblog follow, keeping the
// public button's subscribe/unsubscribe symmetric. Non-fatal.
export async function removeLocalDocumentSubscription(
  env: Env,
  session: Session,
  publicationUri: string
): Promise<void> {
  const subjectDid = didFromAtUri(publicationUri);
  if (!subjectDid) return;

  const existing = await findDocumentSubscription(env, session.did, subjectDid, publicationUri);
  if (!existing) return;

  const rkey = existing.record_uri.split('/').pop();
  if (!rkey) return;

  // Delete the PDS record first (when sync is on) so a sync can't re-import it,
  // then drop the local row.
  const settings = await getUserSettings(env, session.did);
  try {
    await deleteFromPdsIfEnabled(env, session, subscriptionTarget(settings, session), rkey);
  } catch (err) {
    console.error('[Atmosphere] Failed to delete reader subscription from PDS:', err);
  }
  await env.DB.prepare('DELETE FROM subscriptions_cache WHERE user_did = ? AND record_uri = ?')
    .bind(session.did, existing.record_uri)
    .run();
}

// GET /api/subscriptions/private-candidates — feeds whose link looks private
// (frontend/src/lib/utils/privateFeed.ts) and that Atmospheric sync would
// publish. Asked before sync is turned on, so feeds added while it was off get
// the same question as one added with it on. Parked rows count: the sync pushes
// them too.
export async function handleListPrivateCandidates(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const rows = await env.DB.prepare(
    `SELECT record_uri, feed_url, title, custom_title FROM subscriptions_cache
     WHERE user_did = ? AND keep_private = 0
       AND (source_type IS NULL OR source_type NOT LIKE 'atproto.%')
       AND ${notLocalOnlySql()}`
  )
    .bind(session.did)
    .all<{
      record_uri: string;
      feed_url: string;
      title: string | null;
      custom_title: string | null;
    }>();

  const candidates = (rows.results || [])
    .filter(
      (row) =>
        !isLocalOnlySubscription(row.feed_url, null) &&
        privateFeedSignal(row.feed_url) &&
        // The keep-private PATCH only takes a TID rkey; listing a row it would
        // refuse would leave "keep them private" failing every time.
        isValidRkey(row.record_uri.split('/').pop() ?? '')
    )
    .map((row) => ({
      rkey: row.record_uri.split('/').pop()!,
      feedUrl: row.feed_url,
      title: row.custom_title || row.title || null,
    }));

  return new Response(JSON.stringify({ candidates }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

// POST /api/subscriptions - Create a single subscription
// GET /api/subscriptions — list the user's subscriptions (identifiers only).
// A lightweight read for clients (the browser extension) that need to tell
// whether a discovered feed / standard.site publication is already subscribed,
// with no local cache to consult. Includes parked rows (active=0) so a
// re-subscribe that would silently un-park is surfaced as "already subscribed".
export async function handleListSubscriptions(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const result = await env.DB.prepare(
      'SELECT feed_url, subject_did, source_type, active FROM subscriptions_cache WHERE user_did = ?'
    )
      .bind(session.did)
      .all<{
        feed_url: string;
        subject_did: string | null;
        source_type: string | null;
        active: number;
      }>();

    const subscriptions = result.results.map((row) => ({
      feedUrl: row.feed_url || null,
      subjectDid: row.subject_did || null,
      sourceType: row.source_type || null,
      active: row.active !== 0,
    }));

    return new Response(JSON.stringify({ subscriptions }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to list subscriptions:', error);
    return new Response(JSON.stringify({ error: 'Failed to list subscriptions' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

export async function handleCreateSubscription(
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

  let body: CreateSubscriptionRequest & { rkey: string };
  try {
    body = (await request.json()) as CreateSubscriptionRequest & {
      rkey: string;
    };
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const {
    rkey,
    feedUrl,
    title,
    siteUrl,
    category,
    tags,
    source,
    externalRef,
    sourceType,
    subjectDid,
    collectionNsid,
    customTitle,
    customIconUrl,
  } = body;
  // RSS only: the prompt is only ever asked for one, and an atproto row would
  // still get its public Atmosphere graph edge from the reconcile.
  if (body.keepPrivate !== undefined && typeof body.keepPrivate !== 'boolean') {
    return new Response(JSON.stringify({ error: 'keepPrivate must be a boolean' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const keepPrivate = body.keepPrivate === true && !sourceType?.startsWith('atproto.');

  // Validate required fields
  if (!rkey || typeof rkey !== 'string') {
    return new Response(JSON.stringify({ error: 'rkey is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Validate rkey format to prevent pattern injection
  if (!isValidRkey(rkey)) {
    return invalidRkeyResponse();
  }

  // Newsletter subscriptions only come from mail arriving in the reader's own
  // inbox (services/newsletters.ts). One created here could name someone
  // else's inbox and read it through the timeline.
  if (isNewsletterSubscription(feedUrl, sourceType)) {
    return new Response(
      JSON.stringify({ error: 'Newsletter subscriptions are created by email' }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
  // Likewise Bluesky likes/bookmarks: only POST /api/v2/bluesky-sources makes
  // one, for the caller's own account.
  if (isBskySourceSubscription(feedUrl, sourceType)) {
    return new Response(
      JSON.stringify({ error: 'Bluesky sources are turned on from Manage Sources' }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  // And push feeds: only a post to one (services/push-feeds.ts) makes it.
  if (isPushSubscription(feedUrl, sourceType)) {
    return new Response(JSON.stringify({ error: 'Push feeds are created by posting to them' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const isAtProto = sourceType && sourceType.startsWith('atproto.');

  if (isAtProto) {
    // AT Proto subscriptions require subjectDid, not feedUrl
    if (!subjectDid || typeof subjectDid !== 'string' || !subjectDid.startsWith('did:')) {
      return new Response(
        JSON.stringify({
          error: 'subjectDid is required for AT Proto subscriptions and must be a valid DID',
        }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
    const validSourceTypes = ['atproto.documents', 'atproto.collection'];
    if (!validSourceTypes.includes(sourceType)) {
      return new Response(
        JSON.stringify({
          error: `Invalid sourceType: ${sourceType}. Must be one of: ${validSourceTypes.join(', ')}`,
        }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
  } else {
    // RSS subscriptions require feedUrl
    if (!feedUrl || typeof feedUrl !== 'string') {
      return new Response(JSON.stringify({ error: 'feedUrl is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (!isValidUrl(feedUrl)) {
      return new Response(JSON.stringify({ error: 'feedUrl must be a valid URL' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  // Is this feed already subscribed? The client can't answer this for itself:
  // /api/records/list serves it active rows only, so a PARKED feed is invisible
  // to the store's duplicate check (and is actively evicted from its cache when
  // it gets parked). Without this lookup the INSERT OR REPLACE below either wiped
  // the parked row's user_parked and orphaned its PDS record under the old rkey
  // (atproto sources, where the unique index matches), or left it in place and
  // added a second active row for the same feed (RSS, where a NULL source_type
  // makes the unique index not match). The import, extension, and linkblog-site
  // paths already dedupe against parked rows; this one didn't.
  //
  // Matched on the same key subscription-sync uses, so the two agree on what
  // "the same subscription" means.
  type ExistingSub = {
    record_uri: string;
    active: number;
    title: string | null;
    site_url: string | null;
    source_type: string | null;
    subject_did: string | null;
    custom_title: string | null;
    custom_icon_url: string | null;
    category: string | null;
    keep_private: number;
  };
  const existingSub = isAtProto
    ? await env.DB.prepare(
        `SELECT record_uri, active, title, site_url, source_type, subject_did, custom_title, custom_icon_url, category, keep_private
         FROM subscriptions_cache
         WHERE user_did = ? AND source_type = ? AND subject_did = ? AND feed_url = ?`
      )
        .bind(session.did, sourceType, subjectDid, feedUrl || '')
        .first<ExistingSub>()
    : // Ordered, because this one can match more than one row: the unique index
      // on (user_did, source_type, feed_url) doesn't constrain legacy RSS rows,
      // whose source_type is NULL — and SQLite treats NULLs in a unique index as
      // distinct — so duplicate rows for one feed exist in the wild. That is the
      // bug being fixed here; picking the parked one while an active one already
      // exists would answer it with a second active row. Prefer the live row, and
      // fall back to the oldest for a stable answer across calls.
      await env.DB.prepare(
        `SELECT record_uri, active, title, site_url, source_type, subject_did, custom_title, custom_icon_url, category, keep_private
         FROM subscriptions_cache
         WHERE user_did = ? AND ${feedUrlKeySql('feed_url')} = ?
         ORDER BY active DESC, id ASC`
      )
        .bind(session.did, feedUrlKey(feedUrl || ''))
        .first<ExistingSub>();

  if (existingSub) {
    const existingRkey = existingSub.record_uri.split('/').pop()!;

    // A re-subscribe often arrives from a richer surface than the original add
    // and carries facts the stored row is missing — most importantly siteUrl,
    // which for a linkblog follow is the only durable "this is a linkblog" tell.
    // Fill what's absent, never overwrite: title and site_url are the feed's own
    // facts, while custom_title / custom_icon_url / category are the user's edits
    // and re-subscribing is not a request to reset them.
    // `|| null` on the incoming side, matching the create path: an empty string
    // from a client is an absent value, not a title, and must not be written
    // over a NULL.
    const filledTitle = existingSub.title ?? (title || null);
    const filledSiteUrl = existingSub.site_url ?? (siteUrl || null);
    const filled = filledTitle !== existingSub.title || filledSiteUrl !== existingSub.site_url;

    // Both are mirrored to the PDS record, so a fill leaves the row owing it a
    // write. Marked in the same statement as the fill, and settled by the
    // fire-and-forget push below only once that push confirms.
    const fillClause = filled
      ? `, title = ?, site_url = ?, pds_dirty = CASE WHEN ? AND keep_private = 0 THEN 1 ELSE pds_dirty END`
      : '';
    const fillSettings = filled ? await getUserSettings(env, session.did) : null;
    const fillValues = filled
      ? [filledTitle, filledSiteUrl, subscriptionTarget(fillSettings!, session) ? 1 : 0]
      : [];

    const pushFill = () => {
      if (!filled || !fillSettings) return;
      const store = subscriptionStoreFor(env, session, subscriptionTarget(fillSettings, session));
      if (!store) return;
      ctx.waitUntil(pushDirtySubscriptions(session, env, [existingRkey], store));
    };

    // Already active: nothing to do beyond that fill. Answer with the record they
    // already own rather than minting a second rkey for the same feed.
    if (existingSub.active === 1) {
      if (filled) {
        await env.DB.prepare(
          `UPDATE subscriptions_cache SET title = ?, site_url = ?,
             pds_dirty = CASE WHEN ? AND keep_private = 0 THEN 1 ELSE pds_dirty END
           WHERE user_did = ? AND record_uri = ?`
        )
          .bind(...fillValues, session.did, existingSub.record_uri)
          .run();
        pushFill();
      }

      return new Response(
        JSON.stringify({
          rkey: existingRkey,
          uri: existingSub.record_uri,
          alreadySubscribed: true,
          keepPrivate: existingSub.keep_private === 1 || undefined,
        }),
        { headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Parked. Re-subscribing is an explicit request for this feed, so honour it
    // by reactivating in place — same row, same rkey, same PDS record. Activating
    // consumes a slot, so it answers to the plan cap like any other activation.
    try {
      const limits = await getUserTierLimits(env, session.did);
      const currentCount = await countActiveSubscriptions(env, session.did);
      if (currentCount >= limits.maxSubscriptions) {
        return new Response(
          JSON.stringify({
            error: 'subscription_limit_reached',
            message: `You have reached the maximum of ${limits.maxSubscriptions} active feeds. Park a feed to free a slot.`,
            limit: limits.maxSubscriptions,
            current: currentCount,
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
    } catch (countError) {
      console.error('Failed to check subscription count:', countError);
    }

    // Re-added from the private-feed prompt, or by a caller that didn't answer
    // it for a link that looks private (the same safe default as a new row):
    // take the record off the PDS first, then mark the row.
    const reactivateSettings = fillSettings ?? (await getUserSettings(env, session.did));
    const reactivatePrivate =
      existingSub.keep_private !== 1 &&
      (keepPrivate ||
        (body.keepPrivate === undefined &&
          !isAtProto &&
          reactivateSettings.pdsSyncEnabled &&
          !!privateFeedSignal(feedUrl || '')));
    if (reactivatePrivate) {
      await takeOffPds(env, session, subscriptionTarget(reactivateSettings, session), existingRkey);
    }
    const privateClause = reactivatePrivate ? ', keep_private = 1, pds_dirty = 0' : '';

    // active/user_parked are local servicing state and never reach the PDS, so
    // on their own the record needs no push and the row stays clean. Only the
    // fill above, if there was one, owes the PDS anything.
    await env.DB.prepare(
      `UPDATE subscriptions_cache SET active = 1, user_parked = 0${fillClause}${privateClause}
       WHERE user_did = ? AND record_uri = ?`
    )
      .bind(...fillValues, session.did, existingSub.record_uri)
      .run();

    pushFill();

    if (!isAtProto && feedUrl) {
      ctx.waitUntil(warmFeedIntoArchive(env, feedUrl).then(() => undefined));
    }

    return new Response(
      JSON.stringify({
        rkey: existingRkey,
        uri: existingSub.record_uri,
        reactivated: true,
        keepPrivate: reactivatePrivate || existingSub.keep_private === 1 || undefined,
      }),
      { headers: { 'Content-Type': 'application/json' } }
    );
  }

  // Check subscription limit
  try {
    const limits = await getUserTierLimits(env, session.did);
    const currentCount = await countActiveSubscriptions(env, session.did);
    if (currentCount >= limits.maxSubscriptions) {
      return new Response(
        JSON.stringify({
          error: 'subscription_limit_reached',
          message: `You have reached the maximum of ${limits.maxSubscriptions} active feeds. Park a feed to free a slot.`,
          limit: limits.maxSubscriptions,
          current: currentCount,
        }),
        {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
  } catch (countError) {
    console.error('Failed to check subscription count:', countError);
  }

  try {
    const collection = 'app.skyreader.feed.subscription';
    const recordUri = `at://${session.did}/${collection}/${rkey}`;

    // Read before the insert so the new row records that it owes the PDS a write
    // before the fire-and-forget push is scheduled; the push clears it on success.
    const settings = await getUserSettings(env, session.did);
    const target = subscriptionTarget(settings, session);

    // A caller that didn't answer the private-feed question (the Reader API, an
    // older client) gets the safe answer for a link that looks private: kept off
    // the PDS. The reader can publish it from Edit feed. An explicit false, from
    // "Sync it publicly", is honoured.
    const keepNewPrivate =
      keepPrivate ||
      (body.keepPrivate === undefined &&
        !isAtProto &&
        settings.pdsSyncEnabled &&
        !!privateFeedSignal(feedUrl || ''));
    // A new feed starts with its newest few unread (services/backlog-skip.ts).
    const skipBacklogAt =
      !isAtProto && feedUrl && !isLocalOnlySubscription(feedUrl, sourceType) ? Date.now() : null;

    await env.DB.prepare(
      `
			INSERT OR REPLACE INTO subscriptions_cache
			(user_did, record_uri, feed_url, title, site_url, category, created_at, source_type, subject_did, custom_title, custom_icon_url, pds_dirty, keep_private, skip_backlog_at)
			VALUES (?, ?, ?, ?, ?, ?, unixepoch(), ?, ?, ?, ?, ?, ?, ?)
			`
    )
      .bind(
        session.did,
        recordUri,
        feedUrl || '',
        title || null,
        // Persisted (not just mirrored to the PDS) so it survives to any other
        // device via /api/records/list. For a linkblog follow it's the author's
        // public linkblog page, which is what tells the reader this publication
        // is a linkblog once its rkey is no longer `skyreader-links`.
        siteUrl || null,
        category || null,
        sourceType || null,
        subjectDid || null,
        customTitle || null,
        customIconUrl || null,
        target && !keepNewPrivate ? 1 : 0,
        keepNewPrivate ? 1 : 0,
        skipBacklogAt
      )
      .run();

    // The documents equivalent of `warmFeedIntoArchive`: pull the author's back
    // catalogue into D1 so the first read of a brand-new subscription isn't empty.
    // The firehose only carries writes made while we were watching, so nothing else
    // would ever supply it.
    if (isAtProto && subjectDid) {
      ctx.waitUntil(enqueueAuthorBackfills(env, [subjectDid]));
    }

    // Crawl the feed once and ingest it into the archive, so the client's first
    // read of this brand-new subscription is a plain D1 query (RSS only).
    if (!isAtProto && feedUrl) {
      const cacheResult = await warmFeedIntoArchive(env, feedUrl);
      if (cacheResult.success) {
        console.log(`Ingested new feed: ${feedUrl} (${cacheResult.itemCount} items)`);
      } else {
        console.error(`Failed to ingest ${feedUrl}: ${cacheResult.error}`);
      }
      // Start with the newest few unread (services/backlog-skip.ts), for what the
      // archive holds now; anything the crawler brings in later is skipped as it
      // lands. Best-effort: the subscription is made either way.
      if (skipBacklogAt !== null) {
        try {
          await skipBacklogForUser(env, session.did, { feedUrl });
        } catch (error) {
          log.warn('skip_backlog_failed', { path: 'subscribe', ...serializeError(error) });
        }
      }
    }

    // Push to PDS in background if sync is enabled (fire and forget). A feed
    // kept private stays in D1 only, along with any Atmosphere edge below.
    const syncThis = keepNewPrivate ? null : target;
    ctx.waitUntil(
      maybePushToPds(
        env,
        session,
        syncThis,
        rkey,
        feedUrl || '',
        title,
        siteUrl,
        sourceType,
        subjectDid,
        collectionNsid,
        customTitle,
        customIconUrl,
        category
      )
    );

    // A linkblog follow also writes a portable site.standard.graph.subscription
    // so the follow is visible across the Atmosphere (gated on Atmospheric sync).
    ctx.waitUntil(
      maybeSyncAtmosphereSubscription(session, syncThis === 'pds', 'create', sourceType, feedUrl)
    );

    return new Response(
      JSON.stringify({
        rkey,
        uri: recordUri,
        // What the server decided, so the client's cache agrees with it.
        keepPrivate: keepNewPrivate || undefined,
      }),
      {
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (error) {
    console.error('Create subscription error:', error);
    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : 'Failed to create subscription';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// DELETE /api/subscriptions/:rkey - Delete a subscription
export async function handleDeleteSubscription(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'DELETE') {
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

  // Extract rkey from URL path
  const url = new URL(request.url);
  const pathParts = url.pathname.split('/');
  const rkey = pathParts[pathParts.length - 1];

  if (!rkey || rkey === 'subscriptions') {
    return new Response(JSON.stringify({ error: 'rkey is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Validate rkey format to prevent pattern injection
  if (!isValidRkey(rkey)) {
    return invalidRkeyResponse();
  }

  try {
    // Look up the row first so we know whether this was a linkblog follow (and
    // thus whether to remove its portable Atmosphere subscription record).
    const row = await env.DB.prepare(
      'SELECT feed_url, source_type, keep_private FROM subscriptions_cache WHERE user_did = ? AND record_uri LIKE ?'
    )
      .bind(session.did, `%/${rkey}`)
      .first<{ feed_url: string | null; source_type: string | null; keep_private: number }>();

    const settings = await getUserSettings(env, session.did);
    // A feed kept private was never written to the PDS, so there is nothing there
    // to remove.
    const target = row?.keep_private === 1 ? null : subscriptionTarget(settings, session);

    // Remove the portable Atmosphere subscription (graph edge) first. Awaited and
    // fail-loud: if Atmospheric subscription sync is on, reconcile treats a graph
    // edge that's still present as a live follow and would re-import the
    // publication we're unsubscribing from. Removing the edge before the local
    // delete closes that resurrection window; if it fails we abort here (the
    // helper throws) rather than leaving a zombie follow behind. Non-publication /
    // sync-off deletes are a no-op.
    await deleteAtmosphereSubscriptionIfEnabled(
      session,
      target === 'pds',
      row?.source_type,
      row?.feed_url
    );

    const newsletter = isNewsletterSubscription(row?.feed_url, row?.source_type);

    // Delete from PDS before removing the local cache/returning so the next sync cannot
    // re-import the record. A local-only source never had one.
    if (!isLocalOnlySubscription(row?.feed_url, row?.source_type)) {
      await deleteFromPdsIfEnabled(env, session, target, rkey);
    }

    // Unsubscribing from a newsletter here can't unsubscribe at the source, so
    // its sender is blocked; otherwise the next issue would bring it back.
    await env.DB.batch([
      env.DB.prepare(
        'DELETE FROM subscriptions_cache WHERE user_did = ? AND record_uri LIKE ?'
      ).bind(session.did, `%/${rkey}`),
      ...(newsletter ? blockSenderStatements(env, session.did, [row?.feed_url]) : []),
      // A Bluesky source's walk and the items it gathered go with it.
      ...bskySourceDeleteStatements(env, session.did, row?.feed_url),
    ]);

    return new Response(JSON.stringify({ success: true }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Delete subscription error:', error);
    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : 'Failed to delete subscription';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// PATCH /api/subscriptions/:rkey - Update subscription custom fields
export async function handleUpdateSubscription(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Extract rkey from URL path
  const url = new URL(request.url);
  const pathParts = url.pathname.split('/');
  const rkey = pathParts[pathParts.length - 1];

  if (!rkey || rkey === 'subscriptions') {
    return new Response(JSON.stringify({ error: 'rkey is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!isValidRkey(rkey)) {
    return invalidRkeyResponse();
  }

  let body: {
    customTitle?: string | null;
    customIconUrl?: string | null;
    category?: string | null;
    /** Keep this feed off the PDS (true) or let Atmospheric sync publish it (false). */
    keepPrivate?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (body.keepPrivate !== undefined && typeof body.keepPrivate !== 'boolean') {
    return new Response(JSON.stringify({ error: 'keepPrivate must be a boolean' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    // Read existing row to get full record for PDS push
    const existing = await env.DB.prepare(
      `SELECT feed_url, title, site_url, source_type, subject_did, custom_title, custom_icon_url, category, keep_private
       FROM subscriptions_cache
       WHERE user_did = ? AND record_uri LIKE ?`
    )
      .bind(session.did, `%/${rkey}`)
      .first<{
        feed_url: string;
        title: string | null;
        site_url: string | null;
        source_type: string | null;
        subject_did: string | null;
        custom_title: string | null;
        custom_icon_url: string | null;
        category: string | null;
        keep_private: number;
      }>();

    if (!existing) {
      return new Response(JSON.stringify({ error: 'Subscription not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Update D1 with new custom fields
    const newCustomTitle =
      body.customTitle === null ? null : (body.customTitle ?? existing.custom_title);
    const newCustomIconUrl =
      body.customIconUrl === null ? null : (body.customIconUrl ?? existing.custom_icon_url);
    const newCategory = body.category === null ? null : (body.category ?? existing.category);

    // This is the edit that used to go missing: the push below is fire-and-forget,
    // and the sync's push phase skipped any record already on the PDS, so a failed
    // rename stayed stale forever. Marking the row in the same statement that
    // changes it means the debt is durable before anything can drop it.
    //
    // Marked, never cleared: with sync off this edit isn't owed to the PDS, but a
    // debt already standing on the row still is — from an earlier edit whose push
    // failed, or from the linkblog route, which flags regardless of the setting.
    // Writing a flat 0 here discarded that, so turning sync off and back on could
    // strand a record stale forever: exactly the drift the flag exists to end.
    const settings = await getUserSettings(env, session.did);

    // Keeping a feed private, or publishing it. Done before the field update so
    // that update's dirty mark and the push below see the new state: a feed made
    // private is neither marked nor pushed, one made public is both.
    const wantsPrivate = body.keepPrivate;
    if (wantsPrivate !== undefined && wantsPrivate !== (existing.keep_private === 1)) {
      // RSS only, like the add prompt: an atproto row's Atmosphere edge is
      // written by the reconcile regardless, and local-only sources never sync.
      if (
        existing.source_type?.startsWith('atproto.') ||
        isLocalOnlySubscription(existing.feed_url, existing.source_type)
      ) {
        return new Response(JSON.stringify({ error: 'Only feeds can be kept private' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const setPrivate = (value: boolean) =>
        env.DB.prepare(
          `UPDATE subscriptions_cache SET keep_private = ?, pds_dirty = CASE WHEN ? THEN 0 ELSE pds_dirty END
           WHERE user_did = ? AND record_uri LIKE ?`
        )
          .bind(value ? 1 : 0, value ? 1 : 0, session.did, `%/${rkey}`)
          .run();
      if (wantsPrivate) {
        // Flag first, then delete: a push already in flight checks the flag, so
        // setting it after the delete let that push land the record again. If
        // the delete fails loudly, put the flag back so the reader isn't told
        // it's private while it's still published.
        await setPrivate(true);
        try {
          await takeOffPds(env, session, subscriptionTarget(settings, session), rkey);
        } catch (error) {
          await setPrivate(false);
          throw error;
        }
      } else {
        await setPrivate(false);
      }
    }

    await env.DB.prepare(
      `UPDATE subscriptions_cache
       SET custom_title = ?, custom_icon_url = ?, category = ?,
           pds_dirty = CASE WHEN ? AND ${NOT_LOCAL_ONLY_ROW} THEN 1 ELSE pds_dirty END
       WHERE user_did = ? AND record_uri LIKE ?`
    )
      .bind(
        newCustomTitle,
        newCustomIconUrl,
        newCategory,
        subscriptionTarget(settings, session) ? 1 : 0,
        session.did,
        `%/${rkey}`
      )
      .run();

    // Push to the PDS in background: merged onto the record already there, and
    // aimed at the record the PDS holds for this feed (pushDirtySubscriptions).
    const editStore = subscriptionStoreFor(env, session, subscriptionTarget(settings, session));
    if (editStore) {
      ctx.waitUntil(pushDirtySubscriptions(session, env, [rkey], editStore));
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Update subscription error:', error);
    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : 'Failed to update subscription';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// POST /api/subscriptions/bulk - Bulk create subscriptions (for OPML import)
export async function handleBulkCreateSubscriptions(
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

  let body: BulkCreateSubscriptionsRequest;
  try {
    body = (await request.json()) as BulkCreateSubscriptionsRequest;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!Array.isArray(body.subscriptions) || body.subscriptions.length === 0) {
    return new Response(JSON.stringify({ error: 'subscriptions array is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (body.subscriptions.length > MAX_BULK_SUBSCRIPTIONS) {
    return new Response(
      JSON.stringify({ error: `At most ${MAX_BULK_SUBSCRIPTIONS} subscriptions per request` }),
      { status: 400, headers: { 'Content-Type': 'application/json' } }
    );
  }
  // Newsletter rows (an OPML exported before the exporter skipped them) are
  // dropped, not rejected: only inbound mail creates one, and refusing the
  // batch would fail every real feed alongside it.
  const subscriptions = body.subscriptions.filter(
    (sub) => !isLocalOnlySubscription(sub?.feedUrl, null)
  );

  if (subscriptions.length === 0) {
    return new Response(JSON.stringify({ error: 'subscriptions array is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Validate all subscriptions
  for (const sub of subscriptions) {
    if (!sub.rkey || typeof sub.rkey !== 'string') {
      return new Response(JSON.stringify({ error: 'Each subscription must have an rkey' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    // Validate rkey format to prevent pattern injection
    if (!isValidRkey(sub.rkey)) {
      return new Response(JSON.stringify({ error: `Invalid rkey format: ${sub.rkey}` }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (!sub.feedUrl || typeof sub.feedUrl !== 'string') {
      return new Response(JSON.stringify({ error: 'Each subscription must have a feedUrl' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (!isValidUrl(sub.feedUrl)) {
      return new Response(JSON.stringify({ error: `Invalid feedUrl: ${sub.feedUrl}` }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  // Tier-aware import: rather than rejecting an over-limit batch wholesale, fill
  // the remaining active slots (in import order) and PARK the overflow — saved +
  // mirrored to the PDS, just not serviced — so we never drop feeds the user chose
  // to import. `activeBudget` is how many of this batch can be active; the rest
  // come in parked (active=0). On a count failure, fall back to all-active.
  let activeBudget = subscriptions.length;
  // How many of this batch we can mirror at all (active + parked) before hitting
  // the plan's mirror ceiling. The overflow past this is dropped — not stored
  // locally — though it still lives on the user's PDS. Falls back to "all" on a
  // count failure so a transient error never silently drops a user's import.
  let mirrorBudget = subscriptions.length;
  try {
    const limits = await getUserTierLimits(env, session.did);
    const currentActive = await countActiveSubscriptions(env, session.did);
    const currentTotal = await countAllSubscriptions(env, session.did);
    activeBudget = Math.max(0, limits.maxSubscriptions - currentActive);
    mirrorBudget = Math.max(0, limits.maxMirroredSubscriptions - currentTotal);
  } catch (countError) {
    console.error('Failed to check subscription count:', countError);
  }

  // Read up front so each inserted row can carry its PDS debt from birth; the
  // background bulk push clears the flag for whatever actually lands.
  const bulkSettings = await getUserSettings(env, session.did);
  const bulkTarget = subscriptionTarget(bulkSettings, session);

  // Dedupe against feeds the user already has — ACTIVE or PARKED. The reader's
  // client list only knows active subs, so a re-import could otherwise create a
  // second (parked) row for a feed that's already parked. Skip any incoming feed
  // whose URL already exists; the existing row and its PDS record stay untouched.
  const existingFeedUrls = new Set<string>();
  try {
    const existing = await env.DB.prepare(
      'SELECT feed_url FROM subscriptions_cache WHERE user_did = ?'
    )
      .bind(session.did)
      .all<{ feed_url: string }>();
    for (const row of existing.results || []) {
      if (row.feed_url) existingFeedUrls.add(feedUrlKey(row.feed_url));
    }
  } catch (dedupeError) {
    console.error('Failed to load existing feeds for dedupe:', dedupeError);
  }

  try {
    const collection = 'app.skyreader.feed.subscription';
    const batchStatements: ReturnType<typeof env.DB.prepare>[] = [];
    const feedsToFetch: string[] = [];
    const results: Array<{ rkey: string; uri: string }> = [];
    // rkeys parked because the batch exceeded the plan's active capacity. Returned
    // to the client so it doesn't add them to the reader's local cache as active.
    const parked: string[] = [];
    // rkeys skipped as duplicates of a feed the user already has (active or parked).
    const skipped: string[] = [];
    // rkeys dropped because the batch would exceed the plan's mirror ceiling —
    // not stored locally or pushed to the PDS by this import (but if the feed was
    // already on the PDS it stays there). Returned so the client can report them.
    const dropped: string[] = [];
    // Inserted subs (active + parked, minus skipped dupes) — only these get pushed
    // to the PDS, so a re-import doesn't create duplicate PDS records.
    const inserted: Array<{ rkey: string; feedUrl: string; title?: string; category?: string }> =
      [];
    // rkeys kept off the PDS because their link looks private (a member-only
    // podcast in an OPML, say). An import doesn't stop to ask, so it takes the
    // safe answer; the reader can publish one from Edit feed.
    const keptPrivate: string[] = [];
    const skipBacklogAt = Date.now();

    let activeAdded = 0;
    let mirroredAdded = 0;
    for (const sub of subscriptions) {
      const feedKey = feedUrlKey(sub.feedUrl);
      // Already have it (active or parked), or a dupe within this same batch.
      if (existingFeedUrls.has(feedKey)) {
        skipped.push(sub.rkey);
        continue;
      }
      existingFeedUrls.add(feedKey);

      // Past the mirror ceiling — don't materialize a row for it at all.
      if (mirroredAdded >= mirrorBudget) {
        dropped.push(sub.rkey);
        continue;
      }
      mirroredAdded++;

      const active = activeAdded < activeBudget ? 1 : 0;
      const recordUri = `at://${session.did}/${collection}/${sub.rkey}`;
      results.push({ rkey: sub.rkey, uri: recordUri });
      const category =
        typeof sub.category === 'string' && sub.category.trim() ? sub.category.trim() : undefined;
      const keepPrivate = bulkSettings.pdsSyncEnabled && !!privateFeedSignal(sub.feedUrl);
      if (keepPrivate) {
        keptPrivate.push(sub.rkey);
      } else {
        inserted.push({
          rkey: sub.rkey,
          feedUrl: sub.feedUrl,
          title: sub.title,
          category,
        });
      }

      batchStatements.push(
        env.DB.prepare(
          `
					INSERT OR REPLACE INTO subscriptions_cache
					(user_did, record_uri, feed_url, title, category, created_at, active, pds_dirty, keep_private, skip_backlog_at)
					VALUES (?, ?, ?, ?, ?, unixepoch(), ?, ?, ?, ?)
					`
        ).bind(
          session.did,
          recordUri,
          sub.feedUrl,
          sub.title || null,
          category ?? null,
          active,
          bulkTarget && !keepPrivate ? 1 : 0,
          keepPrivate ? 1 : 0,
          // A new feed starts with its newest few unread (services/backlog-skip.ts).
          isLocalOnlySubscription(sub.feedUrl, null) ? null : skipBacklogAt
        )
      );

      // Only warm feeds we'll actually service/show; parked feeds stay cold.
      if (active) {
        feedsToFetch.push(sub.feedUrl);
        activeAdded++;
      } else {
        parked.push(sub.rkey);
      }
    }

    // Execute all D1 operations in a single batch
    if (batchStatements.length > 0) {
      await env.DB.batch(batchStatements);
    }

    // Crawl + ingest the first few new subscriptions (batch is efficient) so the
    // client's backfill reads them straight from the archive.
    const MAX_FEEDS_TO_WARM = 10;
    const feedsToWarmNow = feedsToFetch.slice(0, MAX_FEEDS_TO_WARM);
    if (feedsToWarmNow.length > 0) {
      const cacheResults = await warmFeedsIntoArchive(env, feedsToWarmNow);
      for (const [feedUrl, result] of Object.entries(cacheResults)) {
        if (result.success) {
          console.log(`Ingested new feed: ${feedUrl} (${result.itemCount} items)`);
        } else {
          console.error(`Failed to ingest ${feedUrl}: ${result.error}`);
        }
      }
    }
    if (feedsToFetch.length > MAX_FEEDS_TO_WARM) {
      console.log(`${feedsToFetch.length - MAX_FEEDS_TO_WARM} feeds will be warmed by cron`);
    }

    // Start each new feed with its newest few unread, for every one the archive
    // already holds (services/backlog-skip.ts). In a job, with its own D1 budget:
    // this request has spent a statement per subscription already. Feeds new to
    // the archive are skipped as their items land, and the client's first read of
    // a feed does it too, so the job only has to be eventually right.
    if (feedsToFetch.length > 0) {
      ctx.waitUntil(
        enqueueJobs(env, [{ type: 'subscriptions.skipBacklog', did: session.did }]).catch((error) =>
          log.warn('skip_backlog_enqueue_failed', { ...serializeError(error) })
        )
      );
    }

    // Push to PDS in background if sync is enabled — inserted rows only, so a
    // re-import of an already-owned feed can't write a duplicate PDS record.
    ctx.waitUntil(maybeBulkPushToPds(env, session, bulkTarget, inserted));

    return new Response(JSON.stringify({ results, parked, skipped, dropped, keptPrivate }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Bulk create subscriptions error:', error);
    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : 'Failed to create subscriptions';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// POST /api/subscriptions/bulk-update - Bulk update subscription fields
export async function handleBulkUpdateSubscriptions(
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

  let body: {
    rkeys: string[];
    updates: {
      customTitle?: string | null;
      customIconUrl?: string | null;
      category?: string | null;
    };
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { rkeys, updates } = body;

  if (!Array.isArray(rkeys) || rkeys.length === 0) {
    return new Response(JSON.stringify({ error: 'rkeys array is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!updates || typeof updates !== 'object') {
    return new Response(JSON.stringify({ error: 'updates object is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  for (const rkey of rkeys) {
    if (!isValidRkey(rkey)) {
      return new Response(JSON.stringify({ error: `Invalid rkey format: ${rkey}` }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  try {
    // Build SET clause from provided updates
    const setClauses: string[] = [];
    const setValues: (string | null)[] = [];

    if (updates.customTitle !== undefined) {
      setClauses.push('custom_title = ?');
      setValues.push(updates.customTitle);
    }
    if (updates.customIconUrl !== undefined) {
      setClauses.push('custom_icon_url = ?');
      setValues.push(updates.customIconUrl);
    }
    if (updates.category !== undefined) {
      setClauses.push('category = ?');
      setValues.push(updates.category);
    }

    if (setClauses.length === 0) {
      return new Response(JSON.stringify({ success: true, updated: 0 }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Rides the same UPDATE as the fields themselves, so every touched row is
    // marked before the background push below is scheduled.
    const settings = await getUserSettings(env, session.did);
    const bulkStore = subscriptionStoreFor(env, session, subscriptionTarget(settings, session));
    if (bulkStore) {
      // A newsletter is never pushed, so marking one would leave it owed forever.
      setClauses.push(`pds_dirty = CASE WHEN ${NOT_LOCAL_ONLY_ROW} THEN 1 ELSE pds_dirty END`);
    }

    const batchStatements = rkeys.map((rkey) =>
      env.DB.prepare(
        `UPDATE subscriptions_cache SET ${setClauses.join(', ')}
         WHERE user_did = ? AND record_uri LIKE ?`
      ).bind(...setValues, session.did, `%/${rkey}`)
    );

    await env.DB.batch(batchStatements);

    // Push to the PDS in background, the way the sync would: merged onto each
    // record already there, and aimed at the record the PDS holds for the feed.
    if (bulkStore) {
      ctx.waitUntil(pushDirtySubscriptions(session, env, rkeys, bulkStore));
    }

    return new Response(JSON.stringify({ success: true, updated: rkeys.length }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Bulk update subscriptions error:', error);
    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : 'Failed to update subscriptions';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// POST /api/subscriptions/bulk-delete - Bulk delete subscriptions
export async function handleBulkDeleteSubscriptions(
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

  let body: BulkDeleteSubscriptionsRequest;
  try {
    body = (await request.json()) as BulkDeleteSubscriptionsRequest;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { rkeys } = body;

  if (!Array.isArray(rkeys) || rkeys.length === 0) {
    return new Response(JSON.stringify({ error: 'rkeys array is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Validate all rkeys to prevent pattern injection
  for (const rkey of rkeys) {
    if (!isValidRkey(rkey)) {
      return new Response(JSON.stringify({ error: `Invalid rkey format: ${rkey}` }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  try {
    // Local-only sources among them: no PDS record to delete (a delete of a
    // missing record would fail its whole applyWrites batch). A newsletter also
    // has a sender to block; a Bluesky source, a walk and items to forget.
    const localOnlyRows = await env.DB.prepare(
      `SELECT record_uri, feed_url FROM subscriptions_cache
        WHERE user_did = ? AND ${localOnlySql()}`
    )
      .bind(session.did)
      .all<{ record_uri: string; feed_url: string }>();
    const localOnlyByRkey = new Map(
      localOnlyRows.results.map((row) => [row.record_uri.split('/').pop()!, row.feed_url])
    );
    const newsletterByRkey = new Map(
      [...localOnlyByRkey].filter(([, feedUrl]) => !isBskySourceSubscription(feedUrl, null))
    );

    const batchStatements = [
      ...rkeys.map((rkey) =>
        env.DB.prepare(
          'DELETE FROM subscriptions_cache WHERE user_did = ? AND record_uri LIKE ?'
        ).bind(session.did, `%/${rkey}`)
      ),
      ...blockSenderStatements(
        env,
        session.did,
        rkeys.map((rkey) => newsletterByRkey.get(rkey))
      ),
      ...rkeys.flatMap((rkey) =>
        bskySourceDeleteStatements(env, session.did, localOnlyByRkey.get(rkey))
      ),
    ];

    // Feeds the reader kept private have no PDS record either. Read before the
    // rows go.
    const keptPrivateRows = await env.DB.prepare(
      'SELECT record_uri FROM subscriptions_cache WHERE user_did = ? AND keep_private = 1'
    )
      .bind(session.did)
      .all<{ record_uri: string }>();
    const keptPrivate = new Set(keptPrivateRows.results.map((r) => r.record_uri.split('/').pop()!));

    if (batchStatements.length > 0) {
      await env.DB.batch(batchStatements);
    }

    // Delete from PDS in background if sync is enabled
    const settings = await getUserSettings(env, session.did);
    ctx.waitUntil(
      maybeBulkDeleteFromPds(
        env,
        session,
        subscriptionTarget(settings, session),
        rkeys.filter((rkey) => !localOnlyByRkey.has(rkey) && !keptPrivate.has(rkey))
      )
    );

    return new Response(JSON.stringify({ success: true, deleted: rkeys.length }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Bulk delete subscriptions error:', error);
    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : 'Failed to delete subscriptions';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// GET /api/subscriptions/parked - List parked (inactive) subscriptions.
//
// These are PDS records mirrored locally but held over the user's active
// capacity — present and portable, just not serviced. The reader's normal list
// (/api/records/list) returns active subs only; this endpoint backs the manage
// surface where the user sees and reactivates parked feeds.
export async function handleListParkedSubscriptions(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const result = await env.DB.prepare(
      `SELECT record_uri, feed_url, title, created_at, source_type, subject_did, custom_title, custom_icon_url, category
       FROM subscriptions_cache
       WHERE user_did = ? AND active = 0
       ORDER BY created_at ASC`
    )
      .bind(session.did)
      .all<{
        record_uri: string;
        feed_url: string;
        title: string | null;
        created_at: number;
        source_type: string | null;
        subject_did: string | null;
        custom_title: string | null;
        custom_icon_url: string | null;
        category: string | null;
      }>();

    const records = (result.results || []).map((row) => {
      // created_at is unix seconds, but a prior Jetstream bug stored ms; detect both.
      const createdAtMs = row.created_at > 10_000_000_000 ? row.created_at : row.created_at * 1000;
      return {
        uri: row.record_uri,
        cid: '',
        value: {
          $type: 'app.skyreader.feed.subscription',
          feedUrl: row.feed_url,
          title: row.title,
          createdAt: new Date(createdAtMs).toISOString(),
          sourceType: row.source_type || undefined,
          subjectDid: row.subject_did || undefined,
          customTitle: row.custom_title || undefined,
          customIconUrl: row.custom_icon_url || undefined,
          category: row.category || undefined,
        },
      };
    });

    return new Response(JSON.stringify({ records }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('List parked subscriptions error:', error);
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to list parked subscriptions';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// POST /api/subscriptions/:rkey/activate - Reactivate a parked subscription.
// POST /api/subscriptions/:rkey/park     - Park an active subscription.
//
// Parking/activating only flips local servicing state; the PDS record is never
// touched (active is not a PDS field). Activating enforces the tier's active cap
// so the reader can't be pushed past what the plan services — the user parks one
// feed to make room for another. Idempotent: a no-op flip just returns success.
export async function handleSetSubscriptionActive(
  request: Request,
  env: Env,
  active: boolean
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

  // Path is /api/subscriptions/:rkey/(activate|park) — rkey is the second-to-last segment.
  const pathParts = new URL(request.url).pathname.split('/');
  const rkey = pathParts[pathParts.length - 2];

  if (!rkey || !isValidRkey(rkey)) {
    return invalidRkeyResponse();
  }

  try {
    const existing = await env.DB.prepare(
      'SELECT active FROM subscriptions_cache WHERE user_did = ? AND record_uri LIKE ?'
    )
      .bind(session.did, `%/${rkey}`)
      .first<{ active: number }>();

    if (!existing) {
      return new Response(JSON.stringify({ error: 'Subscription not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Already in the desired state — parking still records explicit user intent
    // for rows that were previously parked automatically due to capacity.
    if (!!existing.active === active) {
      if (!active) {
        await env.DB.prepare(
          'UPDATE subscriptions_cache SET user_parked = 1 WHERE user_did = ? AND record_uri LIKE ?'
        )
          .bind(session.did, `%/${rkey}`)
          .run();
      }
      return new Response(JSON.stringify({ success: true, active }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Activating: don't push the reader past the plan's active capacity.
    if (active) {
      const limits = await getUserTierLimits(env, session.did);
      const currentCount = await countActiveSubscriptions(env, session.did);
      if (currentCount >= limits.maxSubscriptions) {
        return new Response(
          JSON.stringify({
            error: 'subscription_limit_reached',
            message: `You have reached the maximum of ${limits.maxSubscriptions} active feeds. Park a feed to free a slot.`,
            limit: limits.maxSubscriptions,
            current: currentCount,
          }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
    }

    await env.DB.prepare(
      'UPDATE subscriptions_cache SET active = ?, user_parked = ? WHERE user_did = ? AND record_uri LIKE ?'
    )
      .bind(active ? 1 : 0, active ? 0 : 1, session.did, `%/${rkey}`)
      .run();

    return new Response(JSON.stringify({ success: true, active }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Set subscription active error:', error);
    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : 'Failed to update subscription';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
