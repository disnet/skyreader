import { api, type LabelRowDTO } from '$lib/services/api';
import { db, getMetadata, setMetadata } from '$lib/services/db';
import { tellIfPublic } from '$lib/services/publicSave';
import { reportClientError } from '$lib/services/telemetry';
import { safePut, safeBulkPut } from '$lib/services/safeDb.svelte';
import {
  planReadDelta,
  planAnnotatedReads,
  advanceCursor,
  mergeReadProgress,
  planStaleReadPrune,
  STALE_READ_MS,
  type ReadProgressProps,
} from '$lib/services/readDelta';
import { savedItemLabelKeys } from '$lib/utils/savedPile';
import {
  syncQueue,
  type ReadingPayload,
  type SocialReadingPayload,
  type LabelPayload,
} from '$lib/services/sync-queue';
import { syncStore } from './sync.svelte';
import { auth } from './auth.svelte';
import { savesStore } from './saves.svelte';
import { generateTid } from '$lib/utils/tid';
import { isHttpUrl } from '$lib/utils/httpUrl';
import { KeyedSignals } from '$lib/utils/keyedSignals.svelte';
import {
  mutateHighlightUnion,
  resolveHighlightAliases,
  savedItemLabelType,
  unionHighlightSources,
} from '$lib/utils/highlightAliases';
import { applyHighlightChanges, highlightChanges } from '$lib/utils/highlightChanges';
import type {
  ItemLabel,
  ItemLabelType,
  SocialItemType,
  Highlight,
  HighlightChange,
  ReviewIntent,
} from '$lib/types';
import {
  isPdfPlace,
  pdfPlaceProgress,
  type PdfPlace,
  type PdfPlaceProps,
} from '$lib/utils/pdfPlace';
import { isResurfaceProps, type ResurfaceProps } from '$lib/utils/resurface';
import {
  coerceReadings,
  mergeReadings,
  readingsAfterOpening,
  type Reading,
} from '$lib/utils/readings';

const BULK_BATCH_SIZE = 500;

/**
 * Whether label writes/reads can reach the backend at all. Offline, the label
 * is written to IndexedDB and the server-bound half is queued.
 */
function canReachBackend(): boolean {
  return syncStore.isOnline;
}

// Re-export for consumers that used this type from reading store
export interface SavedArticle {
  articleGuid: string;
  articleUrl?: string;
  articleTitle?: string;
  readAt: number;
}

function createItemLabelsStore() {
  // Primary state: all labels indexed by compound key "itemKey:label"
  let labelMap = new Map<string, ItemLabel>();
  // Secondary index: itemKey → Set of labels
  let labelsByItem = new Map<string, Set<string>>();
  // The maps are plain; reactivity is per key. Per-item reads (`isRead`,
  // `getTagsForItem`, …) track their item's signal and whole-map scans track
  // the label they scan for, so marking one item read re-runs that item's card,
  // not every card on screen. `triggerReactivity` bumps whatever changed since
  // its last call.
  const itemSignals = new KeyedSignals(512);
  const labelSignals = new KeyedSignals(16);
  const changedItems = new Set<string>();
  const changedLabels = new Set<string>();
  let isLoading = $state(true);
  let hasLoaded = false;

  // Forward-read-delta cursor, persisted across sessions in IndexedDB (same
  // pattern as the managed-labels cursor). Bootstrap read state arrives via
  // inline annotation on the fetch response, so there is no full/windowed
  // snapshot: the cursor is *seeded* from the batch fetch's `readCursor`, then
  // every refresh fetches only the read changes since it (live rows +
  // tombstones), for both articles and documents. A client with no seeded cursor
  // yet skips the delta (annotation covers it) until the next refresh, by which
  // point the batch fetch has seeded it.
  //
  // The value is the server's opaque compound `(updated_at, id)` cursor — a bare
  // unix-seconds number only at seeding, and after the first delta always the
  // string the server handed back. Seconds alone couldn't express "everything
  // after this row", so any row written in the cursor's own second was dropped
  // and never asked for again.
  const READ_CURSOR_KEY = 'readPositionsCursor';
  let readPositionsCursor: number | string = 0;
  let readPositionsCursorLoaded = false;
  let readPositionsCursorHasValue = false;

  // Managed-labels (tagged/archived/readProgress) delta-sync cursor, same
  // compound form. Unlike read positions, this cursor is PERSISTED across
  // sessions in IndexedDB: the backend tombstones deletions, so the delta is
  // lossless and a cold start can resume from the saved cursor instead of
  // re-fetching the whole label history. A brand-new client (no saved cursor)
  // does one full snapshot to bootstrap; every sync after that is a delta.
  // Hydrated once per session from `MANAGED_LABELS_CURSOR_KEY`.
  const MANAGED_LABELS_CURSOR_KEY = 'managedLabelsCursor';
  let managedLabelsCursor: number | string = 0;
  let managedLabelsCursorLoaded = false;
  let managedLabelsCursorHasValue = false;

  // Debounce state for batching mark-read calls
  let pendingMarkRead: Array<{
    articleGuid: string;
    articleUrl: string;
    articleTitle?: string;
    // When the user actually read it, not when the debounce happened to flush.
    // Carried all the way to the server as the last-write-wins key.
    readAt: number;
  }> = [];
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const DEBOUNCE_MS = 300;

  // In-flight document mark-reads (itemUri), held from the moment the local read
  // label is added until its push to the server resolves. Documents push
  // immediately rather than through the debounce buffer above, so this is their
  // analog of pendingMarkRead for the forward-delta optimistic-race guard: a
  // stale tombstone on the delta must not clear a fresh local document read whose
  // push is still in flight.
  const pendingDocumentMarkRead = new Set<string>();

  // True while a just-marked local read for `key` is still being pushed (article
  // debounce buffer or in-flight document push). The forward delta skips
  // tombstone removals for such keys so it can't clear a read mid-flight.
  function isMarkReadInFlight(key: string): boolean {
    return (
      pendingDocumentMarkRead.has(key) || pendingMarkRead.some((item) => item.articleGuid === key)
    );
  }

  // When this device last marked an item UNREAD, unix ms. The mirror of the
  // in-flight read guard: removing the local `read` label leaves nothing behind
  // to compare a stale remote row against, so a delta carrying another device's
  // older read would silently re-read the item. Bounded and expiring — this is a
  // race window, not a second source of truth, and the server's own user-time
  // LWW settles the durable answer once the push lands.
  const UNREAD_INTENT_TTL_MS = 10 * 60 * 1000;
  const MAX_UNREAD_INTENTS = 500;
  const unreadIntent = new Map<string, number>();

  function recordUnreadIntent(key: string, at: number) {
    unreadIntent.set(key, at);
    if (unreadIntent.size > MAX_UNREAD_INTENTS) {
      // Map iterates in insertion order, so the head is the oldest.
      const oldest = unreadIntent.keys().next();
      if (!oldest.done) unreadIntent.delete(oldest.value);
    }
  }

  function unreadIntentAt(key: string): number | undefined {
    const at = unreadIntent.get(key);
    if (at === undefined) return undefined;
    if (Date.now() - at > UNREAD_INTENT_TTL_MS) {
      unreadIntent.delete(key);
      return undefined;
    }
    return at;
  }

  // --- Internal helpers ---

  function makeKey(itemKey: string, label: string): string {
    return `${itemKey}\0${label}`;
  }

  function addToState(lbl: ItemLabel) {
    changedItems.add(lbl.itemKey);
    changedLabels.add(lbl.label);
    const key = makeKey(lbl.itemKey, lbl.label);
    labelMap.set(key, lbl);

    let itemLabels = labelsByItem.get(lbl.itemKey);
    if (!itemLabels) {
      itemLabels = new Set();
      labelsByItem.set(lbl.itemKey, itemLabels);
    }
    itemLabels.add(lbl.label);
  }

  function removeFromState(itemKey: string, label: string) {
    changedItems.add(itemKey);
    changedLabels.add(label);
    const key = makeKey(itemKey, label);
    labelMap.delete(key);

    const itemLabels = labelsByItem.get(itemKey);
    if (itemLabels) {
      itemLabels.delete(label);
      if (itemLabels.size === 0) {
        labelsByItem.delete(itemKey);
      }
    }
  }

  function triggerReactivity() {
    for (const itemKey of changedItems) itemSignals.bump(itemKey);
    for (const label of changedLabels) labelSignals.bump(label);
    changedItems.clear();
    changedLabels.clear();
  }

  /**
   * Convert a server label row's timestamps to the store's unit at the boundary.
   *
   * The invariant is MILLISECONDS everywhere in the label store — that is what
   * every local write (`Date.now()`) already produced. Rows arriving from the
   * delta carried unix SECONDS, so a delta-written label and a locally-written
   * one were being compared across a factor of a thousand: `getReadActivity`
   * ranked any locally-touched item above every synced one, and the highlight
   * union's per-row recency ordering was decided by which device wrote last
   * rather than when. Converting here, once, is what makes the invariant true.
   */
  function localTimestamps(raw: { createdAt: number; updatedAt: number }): {
    createdAt: number;
    updatedAt: number;
  } {
    return { createdAt: raw.createdAt * 1000, updatedAt: raw.updatedAt * 1000 };
  }

  async function putLabel(lbl: ItemLabel) {
    addToState(lbl);
    await safePut(db.itemLabels, lbl);
  }

  async function deleteLabel(itemKey: string, label: string) {
    removeFromState(itemKey, label);
    try {
      await db.itemLabels.where('[itemKey+label]').equals([itemKey, label]).delete();
    } catch (e) {
      console.error('Failed to delete label from DB:', e);
    }
  }

  // --- Flush pending mark-read ---

  async function flushPendingMarkRead() {
    if (pendingMarkRead.length === 0) return;

    const itemsToFlush = [...pendingMarkRead];
    pendingMarkRead = [];
    debounceTimer = null;

    if (canReachBackend()) {
      try {
        const bulkItems = itemsToFlush.map((item) => ({
          itemGuid: item.articleGuid,
          itemUrl: item.articleUrl,
          itemTitle: item.articleTitle,
          updatedAt: item.readAt,
        }));
        for (let i = 0; i < bulkItems.length; i += BULK_BATCH_SIZE) {
          await api.markAsReadBulk(bulkItems.slice(i, i + BULK_BATCH_SIZE));
        }
      } catch (e) {
        console.error('Failed to mark as read (batch), queueing for retry:', e);
        for (const item of itemsToFlush) {
          await syncQueue.enqueue('create', 'reading', item.articleGuid, {
            articleGuid: item.articleGuid,
            articleUrl: item.articleUrl,
            articleTitle: item.articleTitle,
          } as ReadingPayload);
        }
      }
    } else {
      for (const item of itemsToFlush) {
        await syncQueue.enqueue('create', 'reading', item.articleGuid, {
          articleGuid: item.articleGuid,
          articleUrl: item.articleUrl,
          articleTitle: item.articleTitle,
        } as ReadingPayload);
      }
    }
  }

  // --- Load ---

  // Delta-only pull state. A full `load()` re-reads the whole Dexie table; this
  // is the cheap path the freshness triggers use — two indexed queries that
  // usually return zero rows.
  let deltaPullInFlight: Promise<void> | null = null;
  let lastDeltaPullAt = 0;

  /**
   * Pull both deltas without the local cache rebuild.
   *
   * Labels used to be pulled only at app init, on a manual refresh, on
   * tab-visible-and-≥30-minutes-stale, or through Chromium's periodic background
   * sync — so an open tab never observed another device's changes, and
   * "phone → laptop" felt broken even though the sync itself worked. There is no
   * push channel and deliberately none planned; a delta that finds nothing is
   * one indexed query returning zero rows, which is cheap enough to just ask.
   *
   * `minIntervalMs` lets a noisy trigger (visibility flapping) stay quiet
   * without each caller keeping its own timestamp. Concurrent calls share the
   * in-flight promise rather than racing two drains against one cursor.
   */
  function pullDelta(minIntervalMs = 0): Promise<void> {
    scheduleFollowUps();
    return pullDeltaOnce(minIntervalMs);
  }

  // A pull has the backend check the reader's private highlights space for what
  // another app (Canvas) changed, but only after it has answered, and what it
  // finds comes in a few queued steps later. So every pull is followed by two
  // more: one to fetch that, and a later one for when the first was itself what
  // started the check (the pull was skipped as too soon) or the queue was slow.
  const FOLLOW_UP_MS = [30_000, 90_000];
  let followUps: ReturnType<typeof setTimeout>[] = [];

  function scheduleFollowUps() {
    if (typeof document === 'undefined') return;
    for (const timer of followUps) clearTimeout(timer);
    followUps = FOLLOW_UP_MS.map((ms) =>
      setTimeout(() => {
        if (document.visibilityState === 'visible' && canReachBackend()) void pullDeltaOnce();
      }, ms)
    );
  }

  async function pullDeltaOnce(minIntervalMs = 0): Promise<void> {
    if (!syncStore.isOnline) return;
    if (deltaPullInFlight) return deltaPullInFlight;
    if (minIntervalMs > 0 && Date.now() - lastDeltaPullAt < minIntervalMs) return;

    deltaPullInFlight = (async () => {
      try {
        await Promise.all([loadReadDeltaFromBackend(), loadManagedLabelsFromBackend()]);
        lastDeltaPullAt = Date.now();
        syncStore.markSynced();
      } catch (e) {
        console.error('Failed to pull label delta:', e);
      } finally {
        deltaPullInFlight = null;
      }
    })();
    return deltaPullInFlight;
  }

  // The IndexedDB cache into memory: what startup shows before the network
  // has answered. `isLoading` clears here when the cache held something.
  async function readCache() {
    try {
      const [allLabels, deskSynced] = await Promise.all([
        db.itemLabels.toArray(),
        getMetadata<boolean>(DESK_SYNCED_KEY),
      ]);
      if (allLabels.length > 0) {
        const newMap = new Map<string, ItemLabel>();
        const newByItem = new Map<string, Set<string>>();
        for (const lbl of allLabels) {
          newMap.set(makeKey(lbl.itemKey, lbl.label), lbl);
          let set = newByItem.get(lbl.itemKey);
          if (!set) {
            set = new Set();
            newByItem.set(lbl.itemKey, set);
          }
          set.add(lbl.label);
        }
        labelMap = newMap;
        labelsByItem = newByItem;
        changedItems.clear();
        changedLabels.clear();
        itemSignals.bumpAll();
        labelSignals.bumpAll();
        isLoading = false;
      }
      if (deskSynced) deskReady = true;
    } catch (e) {
      console.error('Failed to load item labels from cache:', e);
    }
  }

  // Startup's half of load(): the cache alone. The backend half (a first
  // login's full snapshot is many pages) runs in the app refresh, beside the
  // rest of it. With an empty cache and a backend to ask, `isLoading` stays
  // set until that load() answers.
  // The load() right after it skips re-reading the table loadCached just read.
  let cacheJustRead = false;
  let loadsInFlight = 0;
  async function loadCached() {
    await readCache();
    cacheJustRead = true;
    if (labelMap.size === 0 && !canReachBackend()) isLoading = false;
  }

  // Startup is done waiting on a load(): clear `isLoading` if none is running,
  // so a startup that never reached the backend (offline by the time it would
  // have) doesn't hold every `isLoading` gate shut.
  function settleStartup() {
    if (loadsInFlight === 0) isLoading = false;
  }

  async function load() {
    isLoading = true;
    loadsInFlight++;
    try {
      // 1. Load from local IndexedDB cache first
      if (cacheJustRead) cacheJustRead = false;
      else await readCache();

      // 2. Fetch from backend and reconcile (skip when offline). Through the
      // delta pull, so a pull that a page fires meanwhile shares this request
      // rather than fetching (on a first login, the whole snapshot) twice.
      if (canReachBackend()) {
        await pullDelta();
        hasLoaded = true;
      } else {
        // Offline: use cached data
        hasLoaded = labelMap.size > 0;
      }
    } finally {
      loadsInFlight--;
      isLoading = false;
    }
  }

  // Seed the forward-read-delta cursor from the batch fetch's `readCursor` (server
  // time at annotation). Idempotent: only seeds if no cursor is set yet, so the
  // first annotated fetch establishes the delta's starting point with no clock
  // skew, and later fetches don't rewind it. Called by feedFetcher after a batch.
  async function seedReadCursor(cursor: number) {
    if (!cursor) return;
    if (!readPositionsCursorLoaded) {
      const persisted = await getMetadata<number | string>(READ_CURSOR_KEY);
      if (typeof persisted === 'number' || typeof persisted === 'string') {
        readPositionsCursor = persisted;
        readPositionsCursorHasValue = true;
      }
      readPositionsCursorLoaded = true;
    }
    if (readPositionsCursorHasValue) return;
    readPositionsCursor = cursor;
    readPositionsCursorHasValue = true;
    try {
      await setMetadata(READ_CURSOR_KEY, readPositionsCursor);
    } catch (e) {
      console.error('Failed to persist read cursor:', e);
    }
  }

  // Apply inline read annotation from a fetch response: mark the given keys read,
  // additively. Set only — never clears. Freshly-fetched items have no prior local
  // label to protect, and clears are the forward delta's job (cross-device
  // un-read), so additive merge stays race-free with a just-marked-read item.
  async function applyAnnotatedReads(keys: string[], itemType: ItemLabelType) {
    if (keys.length === 0) return;
    const dbOps = planAnnotatedReads(keys, itemType, {
      hasRead: (key) => hasLabel(key, 'read'),
      now: Date.now(),
    });
    if (dbOps.length === 0) return;
    for (const readLabel of dbOps) addToState(readLabel);
    triggerReactivity();
    try {
      await safeBulkPut(db.itemLabels, dbOps);
    } catch (e) {
      console.error('Failed to persist annotated reads to cache:', e);
    }
  }

  // Keys with a read or unread still waiting in the sync queue. The server's
  // word about these predates what this device did, whatever it says.
  async function queuedReadKeys(): Promise<Set<string>> {
    const rows = await Promise.all(
      (['reading', 'socialReading'] as const).map((collection) =>
        db.syncQueue
          .where('[collection+key]')
          .between([collection, ''], [collection, '\uffff'])
          .toArray()
      )
    );
    return new Set(rows.flat().map((e) => e.key));
  }

  // Saved searches and follows links serve each item's read state as the server
  // holds it. Their items can be older than anything this device keeps (and so
  // have had their local read label pruned), so the reads they report are
  // adopted the way the timeline's are: additively. They re-serve the same items
  // on every refresh, so a served read must not undo an unread this device made
  // that the server hasn't heard yet: a recent unread, or one still queued.
  async function adoptServedReads(keys: string[], itemType: ItemLabelType) {
    const fresh = keys.filter((key) => !hasLabel(key, 'read') && unreadIntentAt(key) === undefined);
    if (fresh.length === 0) return;
    let queued: Set<string>;
    try {
      queued = await queuedReadKeys();
    } catch (e) {
      console.error('Failed to read the sync queue; not adopting served reads:', e);
      return;
    }
    await applyAnnotatedReads(
      fresh.filter((key) => !queued.has(key)),
      itemType
    );
  }

  // Once a session per account, after the refresh has merged: drop the local
  // read labels for items this device no longer holds (see planStaleReadPrune).
  // The server keeps them; only this device's copy, and its startup load,
  // shrinks. `alsoHeld` is what's on screen without being stored: a saved
  // search's matches, follows links, a feed's archive page.
  let staleReadsPrunedFor: string | null = null;

  async function pruneStaleReads(
    alsoHeld: Iterable<string> = [],
    now = Date.now()
  ): Promise<number> {
    const did = auth.user?.did ?? null;
    if (!did || staleReadsPrunedFor === did) return 0;
    staleReadsPrunedFor = did;
    const cutoff = now - STALE_READ_MS;
    const none = () => false;
    try {
      // Anything old enough at all? Most sessions stop here without reading a table.
      if (
        planStaleReadPrune(labelMap.values(), { cutoff, isHeld: none, isInFlight: none }).length ===
        0
      ) {
        return 0;
      }

      const [articleGuids, documentUris, queued] = await Promise.all([
        db.articles.orderBy('guid').uniqueKeys(),
        db.socialDocuments.orderBy('recordUri').uniqueKeys(),
        queuedReadKeys(),
      ]);
      if (auth.user?.did !== did) return 0;
      const held = new Set<string>(alsoHeld);
      for (const key of [...articleGuids, ...documentUris]) {
        if (typeof key === 'string') held.add(key);
      }
      for (const save of savesStore.articles) {
        for (const key of savedItemLabelKeys(save)) held.add(key);
      }

      const stale = planStaleReadPrune(labelMap.values(), {
        cutoff,
        isHeld: (key) => held.has(key),
        isInFlight: (key) => isMarkReadInFlight(key) || queued.has(key),
      });
      if (stale.length === 0) return 0;

      // The age is checked again at each delete: an item read again while the
      // tables above were being read has a fresh label, which must stay.
      for (const key of stale) removeFromState(key, 'read');
      triggerReactivity();
      await db.itemLabels
        .where('[itemKey+label]')
        .anyOf(stale.map((key) => [key, 'read']))
        .and((lbl) => lbl.updatedAt < cutoff)
        .delete();
      return stale.length;
    } catch (e) {
      console.error('Failed to prune stale read labels:', e);
      return 0;
    }
  }

  // Forward read delta: fetch every `read` change since our cursor — live rows
  // and tombstones — for both articles and documents, and apply them. Live rows
  // are added; tombstoned rows are removed (cross-device un-read), except for any
  // item with an in-flight local mark-read (optimistic-race guard: a stale
  // tombstone must not clear a fresh local read whose push is still in flight —
  // see isMarkReadInFlight, which covers both articles and documents). Closes the
  // only gap annotation can't: an already-cached item read or un-read on another
  // device, which this device won't re-fetch.
  // Rounds of the read-delta drain. A page is 500 rows, so this covers 5 000
  // read changes in one pull; anything beyond continues on the next one, in
  // order, because the cursor only ever sits on a row we actually applied.
  const MAX_READ_DELTA_PAGES = 10;

  async function loadReadDeltaFromBackend() {
    if (!readPositionsCursorLoaded) {
      const persisted = await getMetadata<number | string>(READ_CURSOR_KEY);
      if (typeof persisted === 'number' || typeof persisted === 'string') {
        readPositionsCursor = persisted;
        readPositionsCursorHasValue = true;
      }
      readPositionsCursorLoaded = true;
    }

    // No cursor yet → annotation covers bootstrap; the batch fetch will seed the
    // cursor this cycle, and the next refresh runs the delta from there.
    if (!readPositionsCursorHasValue) return;

    for (let round = 0; round < MAX_READ_DELTA_PAGES; round++) {
      const { positions, cursor, nextSince, hasMore } =
        await api.getReadPositions(readPositionsCursor);

      // Reconcile the delta into adds/removes. The race guards — an in-flight
      // local mark-read, a newer local read, a newer local un-read — all live in
      // planReadDelta.
      const { puts: dbPuts, deletes: dbDeletes } = planReadDelta(positions, {
        isInFlight: isMarkReadInFlight,
        now: Date.now(),
        localReadAt: (key) => getLabel(key, 'read')?.updatedAt,
        unreadIntentAt,
      });

      for (const readLabel of dbPuts) addToState(readLabel);
      for (const [itemKey, label] of dbDeletes) removeFromState(itemKey, label);

      triggerReactivity();

      // The cursor moves only after the batch is DURABLE. It used to advance in
      // a separate try, so a failed IndexedDB write lost the batch and still
      // skipped past it — permanently, since the delta is forward-only.
      try {
        for (const [itemKey, label] of dbDeletes) {
          await db.itemLabels.where('[itemKey+label]').equals([itemKey, label]).delete();
        }
        if (dbPuts.length > 0) {
          await safeBulkPut(db.itemLabels, dbPuts);
        }
      } catch (e) {
        console.error('Failed to sync read delta to cache; keeping cursor for retry:', e);
        return;
      }

      // Prefer the compound cursor. `advanceCursor` still guards the legacy
      // numeric one, whose forward-only comparison is all it ever had.
      let next: number | string | null = nextSince ?? null;
      if (next === null && typeof readPositionsCursor === 'number') {
        next = advanceCursor(readPositionsCursor, cursor);
      }
      if (next === null || next === readPositionsCursor) {
        if (hasMore && next !== null) {
          reportClientError(
            'delta_cursor_stuck',
            new Error('read delta: a full page kept its cursor')
          );
        }
        return;
      }

      readPositionsCursor = next;
      try {
        await setMetadata(READ_CURSOR_KEY, readPositionsCursor);
      } catch (e) {
        console.error('Failed to persist read cursor:', e);
      }

      if (!hasMore) return;
    }
    console.warn('[itemLabels] Read delta page cap reached; the rest continues on the next pull.');
  }

  // The backend-managed (non-read) label types stored in item_labels_cache.
  // 'read' positions live in dedicated tables/endpoints. Everything else here
  // is fetched in a single pass. 'highlights' carries a Highlight[] array and
  // is merged by id (union) rather than overwritten — see the loop below.
  const MANAGED_LABELS = [
    'tagged',
    'archived',
    'kept',
    'desk',
    'resurface',
    'readings',
    'readProgress',
    'pdfPlace',
    'highlights',
  ] as const;

  // Fetch managed labels in ONE paginated stream and reconcile each type,
  // instead of issuing a separate (paginated) /api/labels request per type.
  //
  // The cursor is persisted across sessions (see MANAGED_LABELS_CURSOR_KEY): a
  // brand-new client does one full snapshot to bootstrap, and every sync after
  // that — including cold starts — is a delta. Because the backend tombstones
  // deletions, deltas carry removals too (rows with `deletedAt` set), so there
  // is NO periodic full reconcile: cross-device deletes arrive in the delta.
  async function loadManagedLabelsFromBackend() {
    const managed = new Set<string>(MANAGED_LABELS);

    // Hydrate the persisted cursor once per session. A saved value means a prior
    // session already bootstrapped the full snapshot, so we can delta from here.
    if (!managedLabelsCursorLoaded) {
      const persisted = await getMetadata<number | string>(MANAGED_LABELS_CURSOR_KEY);
      if (typeof persisted === 'number' || typeof persisted === 'string') {
        managedLabelsCursor = persisted;
        managedLabelsCursorHasValue = true;
      }
      managedLabelsCursorLoaded = true;
    }

    // Restrict the fetch to our label types server-side. `item_labels_cache`
    // also holds `read` rows (owned by the reading route); without this filter
    // the delta would carry that read churn for the client to discard, and a big
    // enough batch could spill into extra pagination round-trips.
    const labels = [...MANAGED_LABELS];
    const isFull = !managedLabelsCursorHasValue;
    // Confirmed while this is in flight, a change may be missing from the answer.
    const sentBefore = [...(await syncQueue.pendingHighlightChanges()), ...sendingHighlights];
    const askedAt = Date.now();
    const deskBefore = await unsentDesk(askedAt);
    const { labels: fetched, nextSince } = await api.getAllLabels(
      isFull ? { labels } : { since: managedLabelsCursor, labels }
    );
    const ownDesk = new Map([...deskBefore, ...(await unsentDesk(askedAt))]);

    // Walk the fetched rows: apply tombstones as removals and group live rows by
    // type. (A full snapshot never contains tombstones — the backend filters
    // them — so the deletedAt branch only fires on deltas.)
    const removed: Array<[string, string]> = [];
    const byLabel = new Map<string, typeof fetched>();
    for (const raw of fetched) {
      if (!managed.has(raw.label)) continue;
      // Changed here since: the server has yet to hear it.
      if (raw.label === 'desk' && (ownDesk.get(raw.itemKey) ?? 0) >= labelSetAt(raw)) continue;
      // An emptied highlights list goes on: this device may have one to add to it.
      if (raw.deletedAt != null && raw.label !== 'highlights') {
        removeFromState(raw.itemKey, raw.label);
        removed.push([raw.itemKey, raw.label]);
        continue;
      }
      let arr = byLabel.get(raw.label);
      if (!arr) {
        arr = [];
        byLabel.set(raw.label, arr);
      }
      arr.push(raw);
    }

    // Upsert fetched labels (full and delta), normalising props per label type.
    const dbOps: ItemLabel[] = [];
    const readingsToPush: { key: string; itemType: ItemLabelType; readings: Reading[] }[] = [];
    for (const raw of byLabel.get('tagged') || []) {
      const tags = (raw.props?.tags as string[]) || [];
      if (tags.length === 0) {
        // Defensive: an empty tag set means "untagged" — drop it locally.
        removeFromState(raw.itemKey, 'tagged');
        removed.push([raw.itemKey, 'tagged']);
        continue;
      }
      const lbl: ItemLabel = {
        itemKey: raw.itemKey,
        itemType: raw.itemType as ItemLabelType,
        label: 'tagged',
        props: { tags },
        ...localTimestamps(raw),
      };
      addToState(lbl);
      dbOps.push(lbl);
    }
    for (const raw of byLabel.get('archived') || []) {
      const lbl: ItemLabel = {
        itemKey: raw.itemKey,
        itemType: (raw.itemType as ItemLabelType) || 'article',
        label: 'archived',
        props: raw.props || {},
        ...localTimestamps(raw),
      };
      addToState(lbl);
      dbOps.push(lbl);
    }
    // Shelf membership (see `getKeptState`): a plain last-write-wins flag.
    for (const raw of byLabel.get('kept') || []) {
      const lbl: ItemLabel = {
        itemKey: raw.itemKey,
        itemType: (raw.itemType as ItemLabelType) || 'saved',
        label: 'kept',
        props: raw.props || {},
        ...localTimestamps(raw),
      };
      addToState(lbl);
      dbOps.push(lbl);
    }
    for (const raw of byLabel.get('desk') || []) {
      const lbl = deskLabelFrom(raw);
      if (!lbl) continue;
      addToState(lbl);
      dbOps.push(lbl);
    }
    // "Come back to this" (see `getResurface`): last write wins, like kept.
    for (const raw of byLabel.get('resurface') || []) {
      if (!isResurfaceProps(raw.props)) continue;
      const lbl: ItemLabel = {
        itemKey: raw.itemKey,
        itemType: (raw.itemType as ItemLabelType) || 'saved',
        label: 'resurface',
        props: raw.props,
        ...localTimestamps(raw),
      };
      addToState(lbl);
      dbOps.push(lbl);
    }
    // Readings (see `getReadings`): unioned with what's here, so a return seen
    // on two devices is one reading, and one this device hasn't sent survives.
    for (const raw of byLabel.get('readings') || []) {
      const local = coerceReadings(getLabel(raw.itemKey, 'readings')?.props);
      const remote = coerceReadings(raw.props);
      const merged = mergeReadings(local, remote);
      // The server keeps the last write, not the union: when this device holds
      // a start the server's row lacks, send the union back so it isn't lost.
      if (merged.length !== remote.length) {
        readingsToPush.push({
          key: raw.itemKey,
          itemType: (raw.itemType as ItemLabelType) || 'article',
          readings: merged,
        });
      }
      const lbl: ItemLabel = {
        itemKey: raw.itemKey,
        itemType: (raw.itemType as ItemLabelType) || 'article',
        label: 'readings',
        props: { readings: merged },
        ...localTimestamps(raw),
      };
      addToState(lbl);
      dbOps.push(lbl);
    }
    for (const raw of byLabel.get('readProgress') || []) {
      // Progress is merged by `lastReadAt`, not overwritten. The delta used to
      // clobber it unconditionally, so a device mid-scroll — its 500 ms debounce
      // still pending — was rewound to another device's older position and then
      // republished that older position as authoritative when the debounce
      // fired. Position may legitimately move backwards on a re-read, so
      // `lastReadAt` is the ordering and `paragraphIndex` never is.
      const remoteProps = (raw.props || {}) as ReadProgressProps;
      const localProps = getLabel(raw.itemKey, 'readProgress')?.props as
        ReadProgressProps | undefined;
      if (mergeReadProgress(localProps, remoteProps) === 'local') continue;
      const lbl: ItemLabel = {
        itemKey: raw.itemKey,
        itemType: (raw.itemType as ItemLabelType) || 'article',
        label: 'readProgress',
        props: raw.props || {},
        ...localTimestamps(raw),
      };
      addToState(lbl);
      dbOps.push(lbl);
    }
    // A PDF's place in its Original view, merged by `lastReadAt` for the same
    // reason as read progress above.
    for (const raw of byLabel.get('pdfPlace') || []) {
      const remoteProps: unknown = raw.props;
      if (!isPdfPlace(remoteProps)) continue;
      const localProps = getLabel(raw.itemKey, 'pdfPlace')?.props as
        Partial<PdfPlaceProps> | undefined;
      if (mergeReadProgress(localProps, remoteProps) === 'local') continue;
      const lbl: ItemLabel = {
        itemKey: raw.itemKey,
        itemType: (raw.itemType as ItemLabelType) || 'saved',
        label: 'pdfPlace',
        props: raw.props || {},
        ...localTimestamps(raw),
      };
      addToState(lbl);
      dbOps.push(lbl);
    }
    // Highlights are a Highlight[] array the server keeps (each highlight has its own
    // row there), so its list is taken as it is, plus what this device changed and the
    // server hasn't confirmed. A highlight here that's in neither was removed on
    // another device, unless it's newer than the server's row (createdAt is epoch ms,
    // updatedAt unix seconds): the server just hasn't seen it yet.
    const highlightRows = byLabel.get('highlights') || [];
    const pendingChanges =
      highlightRows.length > 0
        ? [...(await syncQueue.pendingHighlightChanges()), ...sentBefore, ...sendingHighlights]
        : [];
    for (const raw of highlightRows) {
      const serverHls =
        raw.deletedAt != null ? [] : (raw.props?.highlights as Highlight[] | undefined) || [];
      const serverCutoffMs = raw.updatedAt * 1000;
      const byId = new Map<string, Highlight>(serverHls.map((h) => [h.id, h]));
      for (const h of rawHighlights(raw.itemKey)) {
        if (!byId.has(h.id) && h.createdAt > serverCutoffMs) byId.set(h.id, h);
      }
      applyHighlightChanges(byId, raw.itemKey, pendingChanges);
      const merged = [...byId.values()];
      if (merged.length === 0) {
        removeFromState(raw.itemKey, 'highlights');
        removed.push([raw.itemKey, 'highlights']);
        continue;
      }
      const lbl: ItemLabel = {
        itemKey: raw.itemKey,
        itemType: (raw.itemType as ItemLabelType) || 'article',
        label: 'highlights',
        props: { highlights: merged },
        ...localTimestamps(raw),
      };
      addToState(lbl);
      dbOps.push(lbl);
    }

    triggerReactivity();

    // Sync to IndexedDB, THEN move the cursor — never the other way round. The
    // cursor used to be committed in its own try, so a failed Dexie write lost
    // the batch and still advanced past it, permanently: the delta is
    // forward-only and never re-offers a row it has already delivered.
    try {
      for (const [itemKey, label] of removed) {
        await db.itemLabels.where('[itemKey+label]').equals([itemKey, label]).delete();
      }
      if (dbOps.length > 0) {
        await safeBulkPut(db.itemLabels, dbOps);
      }
    } catch (e) {
      console.error('Failed to sync managed labels to cache; keeping cursor for retry:', e);
      return;
    }
    for (const r of readingsToPush) void writeReadings(r.key, r.itemType, r.readings);

    // The cursor is the last row the server DELIVERED — compound `(updated_at,
    // id)`, so the next delta resumes strictly after it without dropping
    // same-second siblings. `nextSince` is absent only on an older backend; the
    // legacy max-updatedAt fallback keeps that case working.
    const nextCursor =
      nextSince ??
      fetched.reduce(
        (max, raw) => (raw.updatedAt > max ? raw.updatedAt : max),
        typeof managedLabelsCursor === 'number' ? managedLabelsCursor : 0
      );
    managedLabelsCursor = nextCursor;
    managedLabelsCursorHasValue = true;
    try {
      await setMetadata(MANAGED_LABELS_CURSOR_KEY, managedLabelsCursor);
    } catch (e) {
      console.error('Failed to persist managed labels cursor:', e);
    }
    for (const fn of onPulledFns) fn();
  }

  // --- Query methods ---

  function hasLabel(itemKey: string, label: string): boolean {
    itemSignals.track(itemKey);
    return labelMap.has(makeKey(itemKey, label));
  }

  function getLabel(itemKey: string, label: string): ItemLabel | undefined {
    itemSignals.track(itemKey);
    return labelMap.get(makeKey(itemKey, label));
  }

  function isRead(itemKey: string): boolean {
    return hasLabel(itemKey, 'read');
  }

  /**
   * Read on this device. A label from the server says only that it's read, which a
   * newly followed feed's older posts are without having been opened (backend
   * services/backlog-skip.ts).
   */
  function isReadHere(itemKey: string): boolean {
    return 'itemUrl' in (getLabel(itemKey, 'read')?.props ?? {});
  }

  function isSaved(itemKey: string): boolean {
    return savesStore.isSaved(itemKey);
  }

  function isArchived(itemKey: string): boolean {
    return hasLabel(itemKey, 'archived');
  }

  function getTagsForItem(itemKey: string): string[] {
    const lbl = getLabel(itemKey, 'tagged');
    if (!lbl) return [];
    const tags = (lbl.props.tags as string[]) || [];
    return [...tags].sort();
  }

  function hasTag(itemKey: string, tag: string): boolean {
    const lbl = getLabel(itemKey, 'tagged');
    if (!lbl) return false;
    return ((lbl.props.tags as string[]) || []).includes(tag);
  }

  function itemHasAnyTag(itemKey: string, tags: string[]): boolean {
    const lbl = getLabel(itemKey, 'tagged');
    if (!lbl) return false;
    const itemTags = (lbl.props.tags as string[]) || [];
    return tags.some((t) => itemTags.includes(t));
  }

  // All highlights across every item, flattened to one entry per highlight.
  // Drives the standalone Highlights view; tracks every highlights label.
  let allHighlights = $derived.by(
    (): Array<{ itemKey: string; itemType: ItemLabelType; highlight: Highlight }> => {
      const out: Array<{ itemKey: string; itemType: ItemLabelType; highlight: Highlight }> = [];
      const emitted = new Set<string>();
      labelSignals.track('highlights');
      for (const [, lbl] of labelMap) {
        if (lbl.label !== 'highlights') continue;
        const context = highlightContext(lbl.itemKey);
        if (emitted.has(context.canonicalKey)) continue;
        emitted.add(context.canonicalKey);
        const itemType = context.labels.reduce(
          (newest, entry) => (entry.updatedAt > newest.updatedAt ? entry : newest),
          lbl
        ).itemType;
        const highlights = context.highlights;
        for (const highlight of highlights) {
          out.push({ itemKey: context.canonicalKey, itemType, highlight });
        }
      }
      return out;
    }
  );

  // All unique tags across all items
  let allTags = $derived.by((): string[] => {
    const tagSet = new Set<string>();
    labelSignals.track('tagged');
    for (const [, lbl] of labelMap) {
      if (lbl.label === 'tagged') {
        const tags = (lbl.props.tags as string[]) || [];
        for (const t of tags) {
          tagSet.add(t);
        }
      }
    }
    return [...tagSet].sort();
  });

  // --- Read positions map (for reactivity tracking in unreadCounts) ---
  // Returns a Map<articleGuid, { readAt }> — only read state, no starred/archived
  let readPositions = $derived.by(() => {
    const map = new Map<string, { readAt: number; itemUrl?: string; itemTitle?: string }>();

    labelSignals.track('read');
    for (const [, lbl] of labelMap) {
      if (lbl.itemType !== 'article') continue;
      if (lbl.label !== 'read') continue;

      map.set(lbl.itemKey, {
        readAt: (lbl.props.readAt as number) || 0,
        itemUrl: lbl.props.itemUrl as string | undefined,
        itemTitle: lbl.props.itemTitle as string | undefined,
      });
    }

    return map;
  });

  // Document read state, keyed by recordUri. Derived from labelMap so it stays
  // reactive (document reads now live in the unified label store, not a separate
  // map). Consumers (unreadCounts) only depend on this for reactivity + presence;
  // the actual read check is isSocialRead → hasLabel.
  let socialPositions = $derived.by(() => {
    const map = new Map<string, { readAt: unknown }>();
    labelSignals.track('read');
    for (const [, lbl] of labelMap) {
      if (lbl.itemType !== 'document') continue;
      if (lbl.label !== 'read') continue;
      map.set(lbl.itemKey, { readAt: lbl.props.readAt });
    }
    return map;
  });

  // --- Article read/unread mutations ---

  function markAsRead(
    _subscriptionAtUri: string,
    articleGuid: string,
    articleUrl: string,
    articleTitle?: string,
    /** Opened now, though it already counts as read: see `isReadHere`. */
    again = false
  ) {
    if (again ? isReadHere(articleGuid) : isRead(articleGuid)) return;
    if (pendingMarkRead.some((item) => item.articleGuid === articleGuid)) return;

    const now = Date.now();
    const readLabel: ItemLabel = {
      itemKey: articleGuid,
      itemType: 'article',
      label: 'read',
      props: { readAt: now, itemUrl: articleUrl, itemTitle: articleTitle },
      createdAt: now,
      updatedAt: now,
    };

    addToState(readLabel);
    triggerReactivity();
    safePut(db.itemLabels, readLabel);

    pendingMarkRead.push({ articleGuid, articleUrl, articleTitle, readAt: now });
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flushPendingMarkRead, DEBOUNCE_MS);
  }

  /**
   * Mark a set of articles read.
   *
   * `scope` turns this into a SERVER operation over the canonical per-feed
   * window rather than a loop over whatever this device happens to hold. That
   * distinction is the whole point: the local list stops at this device's
   * window, so items another device holds below it stayed unread there — the one
   * action that should force every device to agree didn't. The optimistic local
   * pass still runs first (the UI must not wait on a round trip), and the
   * per-item queue path is still the offline fallback.
   */
  async function markAllAsRead(
    articles: Array<{
      subscriptionRkey: string;
      articleGuid: string;
      articleUrl: string;
      articleTitle?: string;
    }>,
    scope?: { feedUrl?: string; beforeSeq?: number }
  ) {
    const unreadArticles = articles.filter((a) => !isRead(a.articleGuid));
    if (unreadArticles.length === 0) return;

    const now = Date.now();
    const dbOps: ItemLabel[] = [];

    for (const article of unreadArticles) {
      const readLabel: ItemLabel = {
        itemKey: article.articleGuid,
        itemType: 'article',
        label: 'read',
        props: {
          readAt: now,
          itemUrl: article.articleUrl,
          itemTitle: article.articleTitle,
        },
        createdAt: now,
        updatedAt: now,
      };
      addToState(readLabel);
      dbOps.push(readLabel);
    }
    triggerReactivity();

    if (dbOps.length > 0) {
      await safeBulkPut(db.itemLabels, dbOps);
    }

    if (canReachBackend()) {
      try {
        if (scope) {
          // One call covers the whole window, including items this device never
          // held; the resulting rows ride the existing forward delta out to
          // every other device.
          await api.markFeedRead({ ...scope, updatedAt: now });
        } else {
          const bulkItems = unreadArticles.map((a) => ({
            itemGuid: a.articleGuid,
            itemUrl: a.articleUrl,
            itemTitle: a.articleTitle,
            updatedAt: now,
          }));
          for (let i = 0; i < bulkItems.length; i += BULK_BATCH_SIZE) {
            await api.markAsReadBulk(bulkItems.slice(i, i + BULK_BATCH_SIZE));
          }
        }
      } catch (e) {
        console.error('Failed to mark all as read, queueing for retry:', e);
        for (const article of unreadArticles) {
          await syncQueue.enqueue('create', 'reading', article.articleGuid, {
            articleGuid: article.articleGuid,
            articleUrl: article.articleUrl,
            articleTitle: article.articleTitle,
          } as ReadingPayload);
        }
      }
    } else {
      for (const article of unreadArticles) {
        await syncQueue.enqueue('create', 'reading', article.articleGuid, {
          articleGuid: article.articleGuid,
          articleUrl: article.articleUrl,
          articleTitle: article.articleTitle,
        } as ReadingPayload);
      }
    }
  }

  async function markAsUnread(articleGuid: string) {
    if (!isRead(articleGuid)) return;

    const now = Date.now();
    removeFromState(articleGuid, 'read');
    // Removing the label leaves nothing for the delta to compare against, so
    // remember the intent for the length of the race window.
    recordUnreadIntent(articleGuid, now);
    triggerReactivity();

    try {
      await db.itemLabels.where('[itemKey+label]').equals([articleGuid, 'read']).delete();
    } catch (e) {
      console.error('Failed to remove read label from DB:', e);
    }

    if (canReachBackend()) {
      try {
        await api.markAsUnread(articleGuid, now);
      } catch (e) {
        console.error('Failed to mark as unread, queueing for retry:', e);
        await syncQueue.enqueue('delete', 'reading', articleGuid, {
          articleGuid,
        } as ReadingPayload);
      }
    } else {
      await syncQueue.enqueue('delete', 'reading', articleGuid, {
        articleGuid,
      } as ReadingPayload);
    }
  }

  // --- Save mutations (decoupled from read state) ---
  // All save operations now delegate to savesStore (saved_articles is the sole source of truth)

  type SaveMeta =
    | {
        type: 'article';
        guid: string;
        subscriptionId?: number;
        url: string;
        title?: string;
        author?: string;
        summary?: string;
        imageUrl?: string;
        publishedAt?: string;
      }
    | {
        type: 'document';
        recordUri: string;
        url: string;
        title?: string;
        description?: string;
        publishedAt?: string;
        // Pre-rendered body HTML, when the caller has the full document (e.g. a
        // saved collection piece). Persisted as the saved copy's content.
        content?: string;
      };

  async function toggleSave(
    itemKey: string,
    _itemType: ItemLabelType = 'article',
    _itemUrl?: string,
    _itemTitle?: string,
    saveMeta?: SaveMeta
  ) {
    const wasSaved = isSaved(itemKey);

    if (!saveMeta) {
      // No metadata — can only unsave
      if (wasSaved) {
        await savesStore.unsaveByGuid(itemKey);
      }
      return;
    }

    if (saveMeta.type === 'article') {
      if (!wasSaved) {
        await savesStore.saveArticle(saveMeta);
        void tellIfPublic(saveMeta.url);
      } else {
        await savesStore.unsaveByGuid(saveMeta.guid);
      }
    } else if (saveMeta.type === 'document') {
      if (!wasSaved) {
        await savesStore.saveDocument(saveMeta);
        void tellIfPublic(saveMeta.url);
      } else {
        await savesStore.unsaveByGuid(saveMeta.recordUri);
      }
    }
  }

  // --- Archive mutations ---

  // Done then Undo is two writes to one label a moment apart. The second waits for
  // the first: a delete that lands before the create it undoes deletes nothing.
  const archiveWrites = new Map<string, Promise<void>>();

  async function syncArchiveToBackend(
    itemKey: string,
    archived: boolean,
    itemType: ItemLabelType = 'article'
  ) {
    const write = (archiveWrites.get(itemKey) ?? Promise.resolve()).then(() =>
      sendArchive(itemKey, archived, itemType)
    );
    archiveWrites.set(itemKey, write);
    try {
      await write;
    } finally {
      if (archiveWrites.get(itemKey) === write) archiveWrites.delete(itemKey);
    }
  }

  async function sendArchive(itemKey: string, archived: boolean, itemType: ItemLabelType) {
    const props = { archivedAt: Date.now() };
    if (canReachBackend()) {
      try {
        if (archived) {
          await api.addLabel({ itemKey, itemType: 'article', label: 'archived', props });
        } else {
          await api.deleteLabel(itemKey, 'archived');
        }
        return;
      } catch (e) {
        console.error('Failed to sync archive label, queueing for retry:', e);
        // Changed back while the request was out: the write behind this one says so.
        if (isArchived(itemKey) !== archived) return;
      }
    }
    const payload: LabelPayload = { itemKey, itemType, label: 'archived', props };
    await syncQueue.enqueue(
      archived ? 'create' : 'delete',
      'label',
      `${itemKey}\0archived`,
      payload
    );
  }

  async function toggleArchive(itemKey: string, itemType: ItemLabelType = 'article') {
    const wasArchived = isArchived(itemKey);
    const now = Date.now();

    if (wasArchived) {
      removeFromState(itemKey, 'archived');
      await deleteLabel(itemKey, 'archived');
    } else {
      const label: ItemLabel = {
        itemKey,
        itemType,
        label: 'archived',
        props: { archivedAt: now },
        createdAt: now,
        updatedAt: now,
      };
      addToState(label);
      await safePut(db.itemLabels, label);
    }
    triggerReactivity();

    await syncArchiveToBackend(itemKey, !wasArchived, itemType);
  }

  async function archiveItem(itemKey: string, itemType: ItemLabelType = 'article') {
    if (isArchived(itemKey)) return;
    const now = Date.now();
    const label: ItemLabel = {
      itemKey,
      itemType,
      label: 'archived',
      props: { archivedAt: now },
      createdAt: now,
      updatedAt: now,
    };
    addToState(label);
    triggerReactivity();
    await safePut(db.itemLabels, label);

    await syncArchiveToBackend(itemKey, true, itemType);
  }

  /**
   * Archive many keys at once (the Library's bulk Archive): one local write and
   * one bulk request per 500, where `archiveItem` in a loop would make a request
   * per key. Whatever doesn't reach the server is queued, as `archiveItem` does.
   */
  async function archiveMany(itemKeys: Iterable<string>, itemType: ItemLabelType = 'article') {
    const keys = [...new Set(itemKeys)].filter((key) => !isArchived(key));
    if (keys.length === 0) return;
    const now = Date.now();
    const labels: ItemLabel[] = keys.map((itemKey) => ({
      itemKey,
      itemType,
      label: 'archived',
      props: { archivedAt: now },
      createdAt: now,
      updatedAt: now,
    }));
    for (const label of labels) addToState(label);
    triggerReactivity();
    // A failed local write mustn't keep the labels from the server.
    await safeBulkPut(db.itemLabels, labels).catch((e) => {
      console.error('Failed to save bulk archive locally:', e);
    });

    let sent = 0;
    if (canReachBackend()) {
      try {
        for (; sent < labels.length; sent += BULK_BATCH_SIZE) {
          await api.bulkAddLabels(
            labels.slice(sent, sent + BULK_BATCH_SIZE).map((l) => ({
              itemKey: l.itemKey,
              itemType: 'article',
              label: 'archived',
              props: l.props,
              updatedAt: now,
            }))
          );
        }
      } catch (e) {
        console.error('Failed to bulk archive, queueing the rest for retry:', e);
      }
    }
    for (const l of labels.slice(sent)) {
      // Unarchived again while the requests were out: don't queue it back.
      if (!isArchived(l.itemKey)) continue;
      const payload: LabelPayload = {
        itemKey: l.itemKey,
        itemType,
        label: 'archived',
        props: l.props,
      };
      await syncQueue.enqueue('create', 'label', `${l.itemKey}\0archived`, payload);
    }
  }

  /** When a save was done with, by any of its keys; 0 if it isn't. */
  function archivedAt(itemKeys: string[]): number {
    return Math.max(0, ...itemKeys.map((key) => getLabel(key, 'archived')?.updatedAt ?? 0));
  }

  async function unarchiveItem(itemKey: string, itemType: ItemLabelType = 'article') {
    if (!isArchived(itemKey)) return;
    removeFromState(itemKey, 'archived');
    triggerReactivity();
    await deleteLabel(itemKey, 'archived');

    await syncArchiveToBackend(itemKey, false, itemType);
  }

  // --- Shelf (kept) ---
  //
  // Whether a save is on the Shelf — the reference half of Saved — is a `kept`
  // label with `props.kept` true or false. No label means "the default for this
  // kind of save", which the caller decides (uploaded PDFs and EPUBs default to
  // on, webpages to off); `false` is how a default-on save is taken off. A save
  // answers to several keys (see utils/savedPile.ts), so reads take the newest
  // label across all of them and writes cover every key that already has one.

  /** The explicit kept state across a save's keys, or null when none is set. */
  function getKeptState(itemKeys: string[]): boolean | null {
    let newest: ItemLabel | undefined;
    for (const key of itemKeys) {
      if (!key) continue;
      const lbl = getLabel(key, 'kept');
      if (lbl && (!newest || lbl.updatedAt > newest.updatedAt)) newest = lbl;
    }
    if (!newest) return null;
    return newest.props.kept !== false;
  }

  /**
   * Put a save on the Shelf or take it off. `kept: null` clears the explicit
   * state back to the default. Writes the primary key (`itemKeys[0]`) and any
   * alias already carrying a label, so no stale alias can outvote this write.
   */
  async function setKeptState(
    itemKeys: string[],
    kept: boolean | null,
    itemType: ItemLabelType = 'saved'
  ) {
    const keys = itemKeys.filter(Boolean);
    if (keys.length === 0) return;
    const targets = new Set([keys[0], ...keys.filter((k) => hasLabel(k, 'kept'))]);
    const now = Date.now();
    for (const itemKey of targets) {
      const props: Record<string, unknown> = kept === null ? {} : { kept, keptAt: now };
      const payload: LabelPayload = { itemKey, itemType, label: 'kept', props };
      if (kept === null) {
        if (!hasLabel(itemKey, 'kept')) continue;
        await deleteLabel(itemKey, 'kept');
      } else {
        await putLabel({
          itemKey,
          itemType,
          label: 'kept',
          props,
          createdAt: getLabel(itemKey, 'kept')?.createdAt ?? now,
          updatedAt: now,
        });
      }
      triggerReactivity();

      const op = kept === null ? 'delete' : 'create';
      if (canReachBackend()) {
        try {
          if (kept === null) await api.deleteLabel(itemKey, 'kept', now);
          else
            await api.addLabel({
              itemKey,
              itemType,
              label: 'kept',
              props,
              updatedAt: now,
            });
          continue;
        } catch (e) {
          console.error('Failed to sync kept label, queueing for retry:', e);
        }
      }
      await syncQueue.enqueue(op, 'label', `${itemKey}\0kept`, payload);
    }
  }

  // --- The Desk ---
  //
  // What's pinned to the Desk, and where: a `desk` label with `props.place`, a number
  // (the lower, the further left). `deskStore` decides what it says and keeps the
  // pieces themselves; here it's kept, sent and fetched. `updatedAt` is when the
  // reader did it, not when the server heard, as the server orders changes by.

  const DESK_SYNCED_KEY = 'deskSynced';
  // This device has had every `desk` label once: its cursor may be from before they were
  // synced. Until then `deskStore` neither sends nor takes in.
  let deskReady = $state(false);
  const onPulledFns: (() => void)[] = [];

  // The last change to each key made in this tab: when the reader made it, and when the
  // server (or the queue) had it, null while it's on its way.
  const deskChanges = new Map<string, { at: number; done: number | null }>();
  let lastDeskChange = 0;
  let deskQueued = Promise.resolve();
  let deskWrites = Promise.resolve();

  /**
   * When the reader last changed what an answer asked for at `since` may not know of, by key.
   */
  async function unsentDesk(since: number): Promise<Map<string, number>> {
    const changes = await syncQueue.pendingDesk();
    for (const [key, { at, done }] of deskChanges)
      if (done === null || done >= since) changes.set(key, at);
    return changes;
  }

  const labelSetAt = (raw: LabelRowDTO) => raw.clientUpdatedAt ?? raw.updatedAt * 1000;

  function deskLabelFrom(raw: LabelRowDTO): ItemLabel | null {
    if (raw.deletedAt != null || !Number.isFinite(raw.props?.place)) return null;
    return {
      itemKey: raw.itemKey,
      itemType: 'saved',
      label: 'desk',
      props: { place: raw.props.place },
      createdAt: raw.createdAt * 1000,
      updatedAt: labelSetAt(raw),
    };
  }

  /** Every `desk` label here. Tracks what's done with too, which decides what they mean. */
  function deskLabels(): { itemKey: string; place: number; updatedAt: number }[] {
    labelSignals.track('desk');
    labelSignals.track('archived');
    return [...labelMap.values()]
      .filter((lbl) => lbl.label === 'desk')
      .map((lbl) => ({
        itemKey: lbl.itemKey,
        place: lbl.props.place as number,
        updatedAt: lbl.updatedAt,
      }));
  }

  function deskPlace(itemKey: string): number | undefined {
    return getLabel(itemKey, 'desk')?.props.place as number | undefined;
  }

  function noteDeskPlace(itemKey: string, place: number | null, now: number): Promise<void> {
    const written =
      place === null
        ? deleteLabel(itemKey, 'desk')
        : putLabel({
            itemKey,
            itemType: 'saved',
            label: 'desk',
            props: { place },
            createdAt: getLabel(itemKey, 'desk')?.createdAt ?? now,
            updatedAt: now,
          });
    triggerReactivity();
    return written;
  }

  /** Pin what's filed under `itemKey` at `place`, or take it off (null), on every device. */
  function setDeskPlace(itemKey: string, place: number | null) {
    // Later than what it changes, whatever this device's clock says, and no two alike.
    const known = getLabel(itemKey, 'desk')?.updatedAt ?? 0;
    const at = (lastDeskChange = Math.max(Date.now(), lastDeskChange + 1, known + 1));
    void noteDeskPlace(itemKey, place, at).catch((e) =>
      console.error('Failed to save the Desk locally:', e)
    );
    const change: { at: number; done: number | null } = { at, done: null };
    deskChanges.set(itemKey, change);
    const queued = (deskQueued = deskQueued
      .then(() => syncQueue.queueDesk(itemKey, place, at))
      .catch((e) => console.error('Failed to queue a Desk change:', e)));
    // One after another, so a pin and its removal a moment later arrive in order.
    deskWrites = deskWrites.then(async () => {
      await queued;
      // Changed again since: that change says it all.
      if (deskChanges.get(itemKey) !== change) return;
      if (canReachBackend()) {
        try {
          const label = { itemKey, itemType: 'saved' as const, label: 'desk', updatedAt: at };
          if (place === null) await api.deleteLabel(itemKey, 'desk', at);
          else await api.addLabel({ ...label, props: { place } });
          await syncQueue.clearDesk(itemKey, at);
        } catch (e) {
          console.error('Failed to sync the Desk; it stays in the queue:', e);
        }
      }
      change.done = Date.now();
    });
  }

  /** What another tab did and has sent: only this one's memory needs it. */
  function mirrorDeskPlace(itemKey: string, place: number | null) {
    if (deskPlace(itemKey) === (place ?? undefined)) return;
    if (place === null) removeFromState(itemKey, 'desk');
    else {
      const now = Date.now();
      const props = { place };
      addToState({
        itemKey,
        itemType: 'saved',
        label: 'desk',
        props,
        createdAt: now,
        updatedAt: now,
      });
    }
    triggerReactivity();
  }

  /**
   * This device's first look at the Desk the others share: adds `own`, what's pinned
   * here, after what's there, each as if done at its `at`, long ago, so that one taken
   * off elsewhere stays off. True once the labels here are the server's. In line with
   * other changes: one made meanwhile is sent after.
   */
  function joinDesk(own: () => { itemKey: string; at: number }[]): Promise<boolean> {
    const joined = deskWrites.then(() => fetchAndJoinDesk(own));
    deskWrites = joined.then(() => {});
    return joined;
  }

  async function fetchAndJoinDesk(own: () => { itemKey: string; at: number }[]): Promise<boolean> {
    if (deskReady || !canReachBackend()) return false;
    const askedAt = Date.now();
    const fetchAll = async () =>
      (await api.getAllLabels({ labels: ['desk'] })).labels.flatMap((raw) => {
        const lbl = raw.label === 'desk' && deskLabelFrom(raw);
        return lbl ? [lbl] : [];
      });
    try {
      let there = await fetchAll();
      const has = new Set(there.map((lbl) => lbl.itemKey));
      const last = Math.max(-1, ...there.map((lbl) => lbl.props.place as number));
      const add = own().filter((o) => !has.has(o.itemKey));
      if (add.length > 0) {
        await api.bulkAddLabels(
          add.map(({ itemKey, at }, i) => ({
            itemKey,
            itemType: 'saved',
            label: 'desk',
            props: { place: last + 1 + i },
            updatedAt: at,
          }))
        );
        there = await fetchAll();
      }
      const unsent = await unsentDesk(askedAt);
      there = there.filter((lbl) => !unsent.has(lbl.itemKey));
      const now = new Set([...there.map((lbl) => lbl.itemKey), ...unsent.keys()]);
      const gone = deskLabels().filter((lbl) => !now.has(lbl.itemKey));
      await safeBulkPut(db.itemLabels, there);
      for (const { itemKey } of gone) await deleteLabel(itemKey, 'desk');
      for (const lbl of there) addToState(lbl);
      triggerReactivity();
      return true;
    } catch (e) {
      console.error('Failed to fetch the Desk; trying again at the next pull:', e);
      return false;
    }
  }

  /** `deskStore` has made its pieces match the labels: from here on it follows them. */
  function deskJoined() {
    deskReady = true;
    void setMetadata(DESK_SYNCED_KEY, true).catch((e) =>
      console.error('Failed to note that the Desk is synced:', e)
    );
  }

  // --- Come back to this (resurface) ---
  //
  // A save the reader asked to see again: a `resurface` label with `props.at`
  // (when) and `props.setAt` (when they asked). Like `kept`, a save answers to
  // several keys, so reads take the newest label across them and writes cover
  // the primary key and any alias already carrying one. Clearing deletes it.

  /** When the save comes back, or null when the reader hasn't asked. */
  function getResurface(itemKeys: string[]): ResurfaceProps | null {
    let newest: ItemLabel | undefined;
    for (const key of itemKeys) {
      if (!key) continue;
      const lbl = getLabel(key, 'resurface');
      if (lbl && (!newest || lbl.updatedAt > newest.updatedAt)) newest = lbl;
    }
    return newest && isResurfaceProps(newest.props) ? newest.props : null;
  }

  /** Ask for a save to come back at `at` (epoch ms), or clear it with null. */
  async function setResurface(
    itemKeys: string[],
    at: number | null,
    itemType: ItemLabelType = 'saved'
  ) {
    const keys = itemKeys.filter(Boolean);
    if (keys.length === 0) return;
    const targets = new Set([keys[0], ...keys.filter((k) => hasLabel(k, 'resurface'))]);
    const now = Date.now();
    for (const itemKey of targets) {
      const props: Record<string, unknown> =
        at === null ? {} : ({ at, setAt: now } satisfies ResurfaceProps);
      const payload: LabelPayload = { itemKey, itemType, label: 'resurface', props };
      if (at === null) {
        if (!hasLabel(itemKey, 'resurface')) continue;
        await deleteLabel(itemKey, 'resurface');
      } else {
        await putLabel({
          itemKey,
          itemType,
          label: 'resurface',
          props,
          createdAt: getLabel(itemKey, 'resurface')?.createdAt ?? now,
          updatedAt: now,
        });
      }
      triggerReactivity();

      const op = at === null ? 'delete' : 'create';
      if (canReachBackend()) {
        try {
          if (at === null) await api.deleteLabel(itemKey, 'resurface', now);
          else await api.addLabel({ itemKey, itemType, label: 'resurface', props, updatedAt: now });
          continue;
        } catch (e) {
          console.error('Failed to sync resurface label, queueing for retry:', e);
        }
      }
      await syncQueue.enqueue(op, 'label', `${itemKey}\0resurface`, payload);
    }
  }

  // --- Readings (passes through one piece) ---
  //
  // Stored under the highlights' canonical key, read across every alias, so a
  // saved feed article opened from the feed or from the Library is one piece.

  /** The piece's readings, oldest first; empty means one (or none) so far. */
  function getReadings(itemKey: string): Reading[] {
    const { keys } = resolveHighlightAliases(itemKey, savesStore.articles);
    return mergeReadings(...keys.map((key) => coerceReadings(getLabel(key, 'readings')?.props)));
  }

  /**
   * When the piece was last worked on (read progress, a PDF place, a
   * highlight, a "Still matters"), counting only what happened before
   * `before`, so this opening's own progress doesn't hide the gap. A `read`
   * mark alone isn't reading: mark-all-read touches pieces never opened.
   */
  function readingActivity(
    itemKey: string,
    activityKeys: string[],
    before: number
  ): { firstActivityAt: number; lastActivityAt: number } | null {
    const times: number[] = [];
    for (const key of new Set([itemKey, ...activityKeys])) {
      const rp = getLabel(key, 'readProgress');
      if (rp) times.push((rp.props.lastReadAt as number) || rp.updatedAt || 0);
      const place = getLabel(key, 'pdfPlace');
      if (place && isPdfPlace(place.props)) {
        times.push(place.props.lastReadAt || place.updatedAt || 0);
      }
    }
    for (const h of getHighlights(itemKey)) times.push(h.createdAt, ...(h.rereadAt ?? []));
    const seen = times.filter((t) => Number.isFinite(t) && t > 0 && t < before);
    if (seen.length === 0) return null;
    return { firstActivityAt: Math.min(...seen), lastActivityAt: Math.max(...seen) };
  }

  /**
   * Count an opening of the piece: when it comes after a long enough gap since
   * anything was last done with it, a new reading starts at `openedAt`. Call
   * once labels are fresh (after the open-time delta pull), with `earlier`, the
   * activity this device saw when the piece opened, since this opening's own
   * progress may since have replaced it. `activityKeys` are every key its
   * read progress may sit under.
   */
  async function noteReadingOpened(
    itemKey: string,
    itemType: ItemLabelType,
    activityKeys: string[],
    openedAt: number,
    earlier: { firstActivityAt: number; lastActivityAt: number } | null
  ): Promise<boolean> {
    const fresh = readingActivity(itemKey, activityKeys, openedAt);
    const both = [earlier, fresh].filter((a) => a !== null);
    const activity =
      both.length > 0
        ? {
            firstActivityAt: Math.min(...both.map((a) => a.firstActivityAt)),
            lastActivityAt: Math.max(...both.map((a) => a.lastActivityAt)),
          }
        : null;
    const next = readingsAfterOpening(getReadings(itemKey), activity, openedAt);
    if (!next) return false;
    await writeReadings(canonicalKey(itemKey), itemType, next);
    return true;
  }

  /**
   * Whether opening the piece at `openedAt` looks like a new reading, from what
   * this device holds now: the reader asks before restoring the old place, so
   * a new reading can open at the top. `noteReadingOpened` makes the call.
   */
  function wouldStartReading(itemKey: string, activityKeys: string[], openedAt: number): boolean {
    const activity = readingActivity(itemKey, activityKeys, openedAt);
    return readingsAfterOpening(getReadings(itemKey), activity, openedAt) !== null;
  }

  async function writeReadings(key: string, itemType: ItemLabelType, readings: Reading[]) {
    const now = Date.now();
    const props: Record<string, unknown> = { readings };
    await putLabel({
      itemKey: key,
      itemType,
      label: 'readings',
      props,
      createdAt: getLabel(key, 'readings')?.createdAt ?? now,
      updatedAt: now,
    });
    triggerReactivity();

    const payload: LabelPayload = { itemKey: key, itemType, label: 'readings', props };
    if (canReachBackend()) {
      try {
        await api.addLabel({ itemKey: key, itemType, label: 'readings', props, updatedAt: now });
        return;
      } catch (e) {
        console.error('Failed to sync readings, queueing for retry:', e);
      }
    }
    await syncQueue.enqueue('create', 'label', `${key}\0readings`, payload);
  }

  // --- Tag mutations ---

  async function syncTaggedLabel(itemKey: string, itemType: ItemLabelType, tags: string[]) {
    const payload: LabelPayload = {
      itemKey,
      itemType,
      label: 'tagged',
      props: { tags },
    };
    if (tags.length === 0) {
      // No tags left — delete the label
      if (canReachBackend()) {
        try {
          await api.deleteLabel(itemKey, 'tagged');
        } catch (e) {
          console.error('Failed to delete tagged label, queueing for retry:', e);
          await syncQueue.enqueue('delete', 'label', `${itemKey}\0tagged`, payload);
        }
      } else {
        await syncQueue.enqueue('delete', 'label', `${itemKey}\0tagged`, payload);
      }
    } else {
      // Upsert the tagged label with current tags
      if (canReachBackend()) {
        try {
          await api.addLabel({
            itemKey,
            itemType,
            label: 'tagged',
            props: { tags },
          });
        } catch (e) {
          console.error('Failed to sync tagged label, queueing for retry:', e);
          await syncQueue.enqueue('create', 'label', `${itemKey}\0tagged`, payload);
        }
      } else {
        await syncQueue.enqueue('create', 'label', `${itemKey}\0tagged`, payload);
      }
    }
  }

  async function addTag(itemKey: string, itemType: ItemLabelType, tag: string) {
    const trimmed = tag.trim().slice(0, 64);
    if (!trimmed) return;
    if (hasTag(itemKey, trimmed)) return;

    // Max 10 tags per item
    const currentTags = getTagsForItem(itemKey);
    if (currentTags.length >= 10) return;

    const now = Date.now();
    const newTags = [...currentTags, trimmed];
    const existing = getLabel(itemKey, 'tagged');

    const label: ItemLabel = {
      itemKey,
      itemType: existing?.itemType || itemType,
      label: 'tagged',
      props: { tags: newTags },
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    addToState(label);
    triggerReactivity();
    await safePut(db.itemLabels, label);

    await syncTaggedLabel(itemKey, label.itemType as ItemLabelType, newTags);
  }

  async function removeTag(itemKey: string, tag: string) {
    if (!hasTag(itemKey, tag)) return;

    const existing = getLabel(itemKey, 'tagged')!;
    const currentTags = (existing.props.tags as string[]) || [];
    const newTags = currentTags.filter((t) => t !== tag);
    const now = Date.now();

    if (newTags.length === 0) {
      removeFromState(itemKey, 'tagged');
      triggerReactivity();
      try {
        await db.itemLabels.where('[itemKey+label]').equals([itemKey, 'tagged']).delete();
      } catch (e) {
        console.error('Failed to delete tagged label from DB:', e);
      }
    } else {
      const label: ItemLabel = {
        ...existing,
        props: { tags: newTags },
        updatedAt: now,
      };
      addToState(label);
      triggerReactivity();
      await safePut(db.itemLabels, label);
    }

    await syncTaggedLabel(itemKey, existing.itemType as ItemLabelType, newTags);
  }

  async function toggleTag(itemKey: string, itemType: ItemLabelType, tag: string) {
    if (hasTag(itemKey, tag)) {
      await removeTag(itemKey, tag);
    } else {
      await addTag(itemKey, itemType, tag);
    }
  }

  async function deleteTagFromAll(tag: string) {
    // Find all items that have this tag
    const toUpdate: Array<{ itemKey: string; lbl: ItemLabel }> = [];
    for (const [, lbl] of labelMap) {
      if (lbl.label === 'tagged') {
        const tags = (lbl.props.tags as string[]) || [];
        if (tags.includes(tag)) {
          toUpdate.push({ itemKey: lbl.itemKey, lbl });
        }
      }
    }

    const now = Date.now();
    for (const { itemKey, lbl } of toUpdate) {
      const currentTags = (lbl.props.tags as string[]) || [];
      const newTags = currentTags.filter((t) => t !== tag);

      if (newTags.length === 0) {
        removeFromState(itemKey, 'tagged');
        try {
          await db.itemLabels.where('[itemKey+label]').equals([itemKey, 'tagged']).delete();
        } catch (e) {
          console.error('Failed to delete tagged label from DB:', e);
        }
      } else {
        const updated: ItemLabel = {
          ...lbl,
          props: { tags: newTags },
          updatedAt: now,
        };
        addToState(updated);
        await safePut(db.itemLabels, updated);
      }

      await syncTaggedLabel(itemKey, lbl.itemType as ItemLabelType, newTags);
    }

    triggerReactivity();
  }

  // --- Social reading mutations ---

  function isSocialRead(itemUri: string): boolean {
    return hasLabel(itemUri, 'read');
  }

  async function markSocialAsRead(
    type: SocialItemType,
    itemUri: string,
    authorDid: string,
    itemUrl: string,
    itemTitle?: string,
    again = false
  ) {
    if (again ? isReadHere(itemUri) : isSocialRead(itemUri)) return;

    const rkey = generateTid();
    const now = Date.now();
    const nowIso = new Date().toISOString();

    const itemType: ItemLabelType = 'document';
    const readLabel: ItemLabel = {
      itemKey: itemUri,
      itemType,
      label: 'read',
      props: {
        readAt: nowIso,
        rkey,
        authorDid,
        itemUrl,
        itemTitle,
      },
      createdAt: now,
      updatedAt: now,
    };

    addToState(readLabel);
    // Guard the optimistic local read against a concurrent forward delta until
    // its push resolves (see isMarkReadInFlight / loadReadDeltaFromBackend).
    pendingDocumentMarkRead.add(itemUri);
    triggerReactivity();
    await safePut(db.itemLabels, readLabel);

    const payload: SocialReadingPayload = {
      type,
      rkey,
      itemUri,
      authorDid,
      itemUrl: isHttpUrl(itemUrl) ? itemUrl : undefined,
      itemTitle: itemTitle || undefined,
    };

    // Document reads are unified onto the article read path: the same
    // /api/reading writers, parameterized by itemType. The sync-queue
    // 'socialReading' collection routes to those writers too.
    try {
      if (canReachBackend()) {
        try {
          await api.markAsRead({
            itemGuid: itemUri,
            itemType: 'document',
            rkey,
            authorDid,
            itemUrl: payload.itemUrl,
            itemTitle: payload.itemTitle,
          });
        } catch (e) {
          console.error('Failed to mark social item as read, queueing for retry:', e);
          await syncQueue.enqueue('create', 'socialReading', itemUri, payload);
        }
      } else {
        await syncQueue.enqueue('create', 'socialReading', itemUri, payload);
      }
    } finally {
      pendingDocumentMarkRead.delete(itemUri);
    }
  }

  async function markAllSocialAsRead(
    items: Array<{
      type: SocialItemType;
      itemUri: string;
      authorDid: string;
      itemUrl: string;
      itemTitle?: string;
    }>
  ) {
    const unreadItems = items.filter((item) => !isSocialRead(item.itemUri));
    if (unreadItems.length === 0) return;

    const now = Date.now();
    const nowIso = new Date().toISOString();
    const itemsWithRkeys = unreadItems.map((item) => ({
      ...item,
      rkey: generateTid(),
    }));

    const dbOps: ItemLabel[] = [];

    for (const item of itemsWithRkeys) {
      const itemType: ItemLabelType = 'document';
      const readLabel: ItemLabel = {
        itemKey: item.itemUri,
        itemType,
        label: 'read',
        props: {
          readAt: nowIso,
          rkey: item.rkey,
          authorDid: item.authorDid,
          itemUrl: item.itemUrl,
          itemTitle: item.itemTitle,
        },
        createdAt: now,
        updatedAt: now,
      };
      addToState(readLabel);
      dbOps.push(readLabel);
    }

    // Guard each optimistic local read against a concurrent forward delta until
    // the bulk push resolves (see isMarkReadInFlight / loadReadDeltaFromBackend).
    for (const item of itemsWithRkeys) pendingDocumentMarkRead.add(item.itemUri);
    triggerReactivity();

    if (dbOps.length > 0) {
      await safeBulkPut(db.itemLabels, dbOps);
    }

    // Build API payloads
    const apiItems = itemsWithRkeys.map((item) => ({
      type: item.type,
      rkey: item.rkey,
      itemUri: item.itemUri,
      authorDid: item.authorDid,
      itemUrl: isHttpUrl(item.itemUrl) ? item.itemUrl : undefined,
      itemTitle: item.itemTitle || undefined,
    }));

    try {
      if (canReachBackend()) {
        try {
          for (let i = 0; i < apiItems.length; i += BULK_BATCH_SIZE) {
            // Unified read path: documents bulk-mark through /api/reading too.
            await api.markAsReadBulk(
              apiItems.slice(i, i + BULK_BATCH_SIZE).map((item) => ({
                itemGuid: item.itemUri,
                itemType: 'document' as const,
                rkey: item.rkey,
                authorDid: item.authorDid,
                itemUrl: item.itemUrl,
                itemTitle: item.itemTitle,
              }))
            );
          }
        } catch (e) {
          console.error('Failed to bulk mark social items as read, queueing for retry:', e);
          for (const item of apiItems) {
            await syncQueue.enqueue(
              'create',
              'socialReading',
              item.itemUri,
              item as SocialReadingPayload
            );
          }
        }
      } else {
        for (const item of apiItems) {
          await syncQueue.enqueue(
            'create',
            'socialReading',
            item.itemUri,
            item as SocialReadingPayload
          );
        }
      }
    } finally {
      for (const item of itemsWithRkeys) pendingDocumentMarkRead.delete(item.itemUri);
    }
  }

  async function markSocialAsUnread(itemUri: string) {
    const readLabel = getLabel(itemUri, 'read');
    if (!readLabel) return;

    const rkey = (readLabel.props.rkey as string) || '';
    const authorDid = (readLabel.props.authorDid as string) || '';

    const now = Date.now();
    removeFromState(itemUri, 'read');
    // Same guard as articles: the removed label leaves nothing for the delta to
    // compare against, so the un-read intent is remembered for the race window.
    recordUnreadIntent(itemUri, now);
    triggerReactivity();

    try {
      await db.itemLabels.where('[itemKey+label]').equals([itemUri, 'read']).delete();
    } catch (e) {
      console.error('Failed to remove social read label from DB:', e);
    }

    const payload: SocialReadingPayload = {
      type: 'document',
      rkey,
      itemUri,
      authorDid,
    };

    // Unified unread: keyed by itemUri (item_key), so it goes through the same
    // soft-delete writer as articles. The backend tombstones the row so the
    // un-read carries on the forward read delta to other devices.
    if (canReachBackend()) {
      try {
        await api.markAsUnread(itemUri, now);
      } catch (e) {
        console.error('Failed to mark social item as unread, queueing for retry:', e);
        await syncQueue.enqueue('delete', 'socialReading', itemUri, payload);
      }
    } else {
      await syncQueue.enqueue('delete', 'socialReading', itemUri, payload);
    }
  }

  // --- Read progress tracking ---

  // One pending write per item. A single shared timer dropped the first item's
  // last position whenever the reader moved on to another within the debounce.
  const pendingReadProgress = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; run: () => void }
  >();
  const READ_PROGRESS_DEBOUNCE_MS = 500;

  async function persistReadProgress(
    itemKey: string,
    itemType: ItemLabelType,
    paragraphIndex: number,
    totalParagraphs: number,
    // When the reader was there. Stamped when the position is handed over, not
    // when the debounce fires: the later time made the reader's own next
    // position, queued in between, look older than this one and get dropped.
    at = Date.now()
  ) {
    const current = getReadProgress(itemKey);
    const now = at;
    const lbl: ItemLabel = {
      itemKey,
      itemType,
      label: 'readProgress',
      props: { paragraphIndex, totalParagraphs, lastReadAt: now },
      createdAt: current ? (labelMap.get(makeKey(itemKey, 'readProgress'))?.createdAt ?? now) : now,
      updatedAt: now,
    };
    await putLabel(lbl);
    triggerReactivity();

    const props = { paragraphIndex, totalParagraphs, lastReadAt: now };
    if (canReachBackend()) {
      try {
        await api.addLabel({
          itemKey,
          itemType,
          label: 'readProgress',
          props,
          updatedAt: now,
        });
      } catch (e) {
        console.error('Failed to sync read progress, queueing for retry:', e);
        await syncQueue.enqueue('create', 'label', `${itemKey}\0readProgress`, {
          itemKey,
          itemType,
          label: 'readProgress',
          props,
        } as LabelPayload);
      }
    } else {
      await syncQueue.enqueue('create', 'label', `${itemKey}\0readProgress`, {
        itemKey,
        itemType,
        label: 'readProgress',
        props,
      } as LabelPayload);
    }
  }

  function getReadProgress(
    itemKey: string
  ): { paragraphIndex: number; totalParagraphs: number } | null {
    const lbl = getLabel(itemKey, 'readProgress');
    if (!lbl) return null;
    return {
      paragraphIndex: lbl.props.paragraphIndex as number,
      totalParagraphs: lbl.props.totalParagraphs as number,
    };
  }

  // The newest saved scroll position across every key one item can be filed
  // under. The reader writes progress under whichever key the surface that
  // opened it uses — a feed article's guid, a save's AT-URI, a link's URL — and
  // a save made a moment ago has no AT-URI yet, so the same article read on two
  // devices (or opened from two surfaces) can carry its progress under different
  // keys. Restoring from the one key the reader happens to hold opened it at the
  // top while Home showed it half read. Newest `lastReadAt` wins, as in
  // `mergeReadProgress`; the `markOpened` sentinel (index -1) isn't a position.
  function getLatestReadProgress(
    itemKeys: string[]
  ): { paragraphIndex: number; totalParagraphs: number; lastReadAt: number } | null {
    let best: { paragraphIndex: number; totalParagraphs: number; lastReadAt: number } | null = null;
    for (const key of new Set(itemKeys)) {
      if (!key) continue;
      const lbl = getLabel(key, 'readProgress');
      if (!lbl) continue;
      const paragraphIndex = lbl.props.paragraphIndex;
      const totalParagraphs = lbl.props.totalParagraphs;
      if (typeof paragraphIndex !== 'number' || paragraphIndex < 0) continue;
      const lastReadAt = (lbl.props.lastReadAt as number) || lbl.updatedAt || 0;
      if (!best || lastReadAt > best.lastReadAt) {
        best = {
          paragraphIndex,
          totalParagraphs: typeof totalParagraphs === 'number' ? totalParagraphs : 0,
          lastReadAt,
        };
      }
    }
    return best;
  }

  // Most recent reading activity for an item, resolved across the several keys a
  // single logical item can be addressed by (a saved feed article is keyed by its
  // guid in one place and by the save's AT-URI in another). Returns the newest
  // `readAt` (finished) or `lastReadAt` (in-progress) timestamp seen across those
  // keys, plus the current scroll progress when one exists. Returns null when the
  // item has never been opened. Drives the Home "Continue reading" lane.
  // A PDF read in its Original view keeps its place in `pdfPlace` rather than
  // `readProgress`, so that counts too, and its position is the progress when
  // it's the more recent of the two (see `pdfPlaceProgress`).
  // Tracks each key, so it stays reactive when called inside a $derived.
  function getReadActivity(itemKeys: string[]): {
    lastActivityAt: number;
    progress: { paragraphIndex: number; totalParagraphs: number } | null;
  } | null {
    let lastActivityAt = 0;
    let progress: { paragraphIndex: number; totalParagraphs: number } | null = null;
    let placeAt = 0;
    let placeProgress: { paragraphIndex: number; totalParagraphs: number } | null = null;
    let progressAt = 0;

    for (const key of itemKeys) {
      if (!key) continue;

      const read = getLabel(key, 'read');
      if (read) {
        const at = (read.props.readAt as number) || read.updatedAt || 0;
        if (at > lastActivityAt) lastActivityAt = at;
      }

      const rp = getLabel(key, 'readProgress');
      if (rp) {
        const at = (rp.props.lastReadAt as number) || rp.updatedAt || 0;
        if (at > lastActivityAt) lastActivityAt = at;
        const paragraphIndex = rp.props.paragraphIndex as number;
        const totalParagraphs = rp.props.totalParagraphs as number;
        // The newest across the aliases, whatever order they came in: it's the one
        // the reader opens at (utils/readProgressKeys.ts).
        if (
          at >= progressAt &&
          typeof paragraphIndex === 'number' &&
          typeof totalParagraphs === 'number'
        ) {
          progress = { paragraphIndex, totalParagraphs };
          progressAt = at;
        }
      }

      const place = getLabel(key, 'pdfPlace');
      if (place && isPdfPlace(place.props)) {
        const at = place.props.lastReadAt || place.updatedAt || 0;
        if (at > lastActivityAt) lastActivityAt = at;
        if (at >= placeAt) {
          placeAt = at;
          placeProgress = pdfPlaceProgress(place.props);
        }
      }
    }

    if (placeProgress && placeAt >= progressAt) progress = placeProgress;

    if (lastActivityAt === 0) return null;
    return { lastActivityAt, progress };
  }

  function setReadProgress(
    itemKey: string,
    itemType: ItemLabelType,
    paragraphIndex: number,
    totalParagraphs: number
  ) {
    // Skip only when NOTHING changed. Comparing paragraphIndex alone dropped
    // updates that carried a corrected `totalParagraphs` — the reader learns the
    // real total after layout, so the first write for an article was usually the
    // one with the wrong denominator, and it was the one that stuck.
    const current = getReadProgress(itemKey);
    if (
      current &&
      paragraphIndex === current.paragraphIndex &&
      totalParagraphs === current.totalParagraphs
    ) {
      return;
    }

    // Debounce the actual persist
    const pending = pendingReadProgress.get(itemKey);
    if (pending) clearTimeout(pending.timer);
    const at = Date.now();
    const run = () => {
      pendingReadProgress.delete(itemKey);
      void persistReadProgress(itemKey, itemType, paragraphIndex, totalParagraphs, at);
    };
    pendingReadProgress.set(itemKey, { timer: setTimeout(run, READ_PROGRESS_DEBOUNCE_MS), run });
  }

  /**
   * Write every debounced position now. Called when the page is hidden: a phone
   * locked or switched away from suspends timers, so a position still waiting
   * out its debounce would reach the server only when the app came back — after
   * the reader had already picked the article up on another device.
   */
  function flushReadProgress() {
    for (const { timer, run } of [...pendingReadProgress.values()]) {
      clearTimeout(timer);
      run();
    }
  }

  // Record that a combined reading surface reached this item without inventing
  // paragraph progress. The sentinel (-1 / 0) is visible to getReadActivity,
  // but ignored by the single-article reader's restore/progress calculations.
  function markOpened(itemKey: string, itemType: ItemLabelType) {
    if (getReadActivity([itemKey])) return;
    void persistReadProgress(itemKey, itemType, -1, 0);
  }

  // --- PDF place (the Original view's scroll position) ---

  /** Where a saved PDF's Original view was left, or null to open at its top. */
  function getPdfPlace(itemKey: string): PdfPlace | null {
    const props = getLabel(itemKey, 'pdfPlace')?.props;
    if (!isPdfPlace(props)) return null;
    return props.pages
      ? { page: props.page, at: props.at, pages: props.pages }
      : { page: props.page, at: props.at };
  }

  /**
   * Remember where a saved PDF's Original view was left, here and on the server
   * so another device opens it there too. The viewer debounces its calls.
   */
  async function setPdfPlace(itemKey: string, itemType: ItemLabelType, place: PdfPlace) {
    if (!isPdfPlace(place)) return;
    const current = getPdfPlace(itemKey);
    const at = Math.round(place.at * 1000) / 1000;
    if (
      current &&
      current.page === place.page &&
      current.at === at &&
      current.pages === place.pages
    ) {
      return;
    }
    const now = Date.now();
    const props: Record<string, unknown> = {
      page: place.page,
      at,
      ...(place.pages ? { pages: place.pages } : {}),
      lastReadAt: now,
    } satisfies PdfPlaceProps;
    await putLabel({
      itemKey,
      itemType,
      label: 'pdfPlace',
      props,
      createdAt: labelMap.get(makeKey(itemKey, 'pdfPlace'))?.createdAt ?? now,
      updatedAt: now,
    });
    triggerReactivity();

    const payload: LabelPayload = { itemKey, itemType, label: 'pdfPlace', props };
    if (canReachBackend()) {
      try {
        await api.addLabel({ itemKey, itemType, label: 'pdfPlace', props, updatedAt: now });
        return;
      } catch (e) {
        console.error('Failed to sync PDF place, queueing for retry:', e);
      }
    }
    await syncQueue.enqueue('create', 'label', `${itemKey}\0pdfPlace`, payload);
  }

  // --- Highlight mutations ---

  // A logical item can be addressed by more than one key: a saved feed article is
  // keyed by its guid on the feed card/reader, but by the save's AT-URI in the
  // saved-list reader. We store every highlight under ONE canonical key — the
  // guid when a save bridges to one, else the key itself — so a single item never
  // splits into two rows. This resolves any incoming key (guid or uri) to that
  // canonical key; an item with no save (or no guid) resolves to itself.
  // Depends on savesStore being loaded: a highlight created before saves hydrate
  // resolves to its uri and is folded back under the guid by a later write.
  function canonicalKey(itemKey: string): string {
    return resolveHighlightAliases(itemKey, savesStore.articles).canonicalKey;
  }

  // Exact-key read. Used by reconcile (which reconciles each server row by its
  // own key) and internally by the mutations after they've canonicalized.
  function rawHighlights(key: string): Highlight[] {
    const lbl = getLabel(key, 'highlights');
    return lbl ? (lbl.props.highlights as Highlight[]) || [] : [];
  }

  function highlightContext(itemKey: string) {
    const resolution = resolveHighlightAliases(itemKey, savesStore.articles);
    const labels = resolution.keys
      .map((key) => getLabel(key, 'highlights'))
      .filter((label): label is ItemLabel => Boolean(label));
    const highlights = unionHighlightSources(
      labels.map((label) => ({
        key: label.itemKey,
        updatedAt: label.updatedAt,
        highlights: (label.props.highlights as Highlight[]) || [],
      }))
    );
    return { ...resolution, labels, highlights };
  }

  // Public read: callers may hold a guid or a uri — serve the union of every
  // alias row. This keeps URI-keyed highlights visible when saves hydrate later
  // and reveal that the canonical key is the article guid.
  function getHighlights(itemKey: string): Highlight[] {
    return highlightContext(itemKey).highlights;
  }

  function hasHighlights(itemKey: string): boolean {
    return getHighlights(itemKey).length > 0;
  }

  // Highlight changes on their way to the server.
  const sendingHighlights = new Set<HighlightChange>();

  /**
   * Send changed highlights to the backend, one change each, so what another device
   * did to this item's other highlights (or to other parts of these) is kept.
   */
  async function sendHighlightChanges(changes: HighlightChange[]) {
    if (changes.length === 0) return;
    for (const change of changes) sendingHighlights.add(change);
    try {
      await syncQueue.changeHighlights(changes, canReachBackend());
    } catch (e) {
      console.error('Failed to sync highlights:', e);
    } finally {
      for (const change of changes) sendingHighlights.delete(change);
    }
  }

  async function persistHighlightUnion(
    itemKey: string,
    itemType: ItemLabelType,
    highlights: Highlight[]
  ) {
    const context = highlightContext(itemKey);
    const canonicalExisting = context.labels.find(
      (label) => label.itemKey === context.canonicalKey
    );
    const newestExisting = context.labels.reduce<ItemLabel | undefined>(
      (newest, label) => (!newest || label.updatedAt > newest.updatedAt ? label : newest),
      undefined
    );
    const resolvedType = canonicalExisting?.itemType || newestExisting?.itemType || itemType;
    const aliasKeys = context.keys.filter((key) => key !== context.canonicalKey);
    void sendHighlightChanges(
      highlightChanges(
        context.highlights,
        highlights,
        {
          itemKey: context.canonicalKey,
          itemType: resolvedType,
          ...(aliasKeys.length > 0 ? { aliases: aliasKeys } : {}),
        },
        Date.now()
      )
    );

    if (highlights.length > 0) {
      const now = Date.now();
      const createdAt = context.labels.reduce(
        (oldest, label) => Math.min(oldest, label.createdAt),
        canonicalExisting?.createdAt || newestExisting?.createdAt || now
      );
      const canonicalLabel: ItemLabel = {
        itemKey: context.canonicalKey,
        itemType: resolvedType,
        label: 'highlights',
        props: { highlights },
        createdAt,
        updatedAt: now,
      };

      // Write the canonical row before deleting aliases so a failed local write
      // never strands the only copy of a highlight.
      addToState(canonicalLabel);
      triggerReactivity();
      await safePut(db.itemLabels, canonicalLabel);
      for (const aliasKey of aliasKeys) removeFromState(aliasKey, 'highlights');
      triggerReactivity();
      for (const aliasKey of aliasKeys) {
        try {
          await db.itemLabels.where('[itemKey+label]').equals([aliasKey, 'highlights']).delete();
        } catch (error) {
          console.error('Failed to delete migrated highlights alias from DB:', error);
        }
      }
      return;
    }

    for (const key of context.keys) removeFromState(key, 'highlights');
    triggerReactivity();
    for (const key of context.keys) {
      try {
        await db.itemLabels.where('[itemKey+label]').equals([key, 'highlights']).delete();
      } catch (error) {
        console.error('Failed to delete highlights label from DB:', error);
      }
    }
  }

  async function addHighlight(itemKey: string, itemType: ItemLabelType, highlight: Highlight) {
    const mutation = mutateHighlightUnion(getHighlights(itemKey), { type: 'add', highlight });
    await persistHighlightUnion(itemKey, itemType, mutation.highlights);
  }

  /**
   * Add several highlights to one item in a single union write. Used by the
   * Margin import, where a heavily-annotated article can arrive with dozens of
   * highlights at once and one write per highlight would mean one API round trip
   * (and one full-array rewrite) each.
   */
  async function addHighlights(itemKey: string, itemType: ItemLabelType, highlights: Highlight[]) {
    if (highlights.length === 0) return;
    let merged = getHighlights(itemKey);
    for (const highlight of highlights) {
      merged = mutateHighlightUnion(merged, { type: 'add', highlight }).highlights;
    }
    await persistHighlightUnion(itemKey, itemType, merged);
  }

  async function removeHighlight(itemKey: string, highlightId: string) {
    const context = highlightContext(itemKey);
    const mutation = mutateHighlightUnion(context.highlights, { type: 'remove', highlightId });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  /**
   * Remove several of one item's highlights in a single write (the reader's
   * Highlights panel). One `removeHighlight` per id would each start from a
   * union the previous write hasn't landed in yet.
   */
  async function removeHighlights(itemKey: string, highlightIds: readonly string[]) {
    const context = highlightContext(itemKey);
    let highlights = context.highlights;
    let changed = false;
    for (const highlightId of highlightIds) {
      const mutation = mutateHighlightUnion(highlights, { type: 'remove', highlightId });
      highlights = mutation.highlights;
      changed ||= mutation.changed;
    }
    if (!changed) return;
    await persistHighlightUnion(itemKey, context.labels[0]?.itemType || 'saved', highlights);
  }

  /**
   * Record (or clear) the Margin sync state for a single highlight — persists
   * the at.margin.note uri/rkey so the UI can show "saved" state and later
   * delete the note. Synced to the backend with the rest of the highlights.
   */
  async function setHighlightMargin(
    itemKey: string,
    highlightId: string,
    margin: { uri: string; rkey: string } | null,
    syncedNote?: string
  ) {
    const context = highlightContext(itemKey);
    const mutation = mutateHighlightUnion(context.highlights, {
      type: 'margin',
      highlightId,
      margin,
      ...(syncedNote !== undefined ? { syncedNote } : {}),
    });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  /**
   * Record that each highlight's Margin record (`rkey`) now holds `note` (see
   * `Highlight.marginNote`); with `applyNote`, take it as the highlight's note
   * too. One write for the item, however many highlights: the Margin sync can
   * have a whole article's worth at once.
   */
  async function setHighlightsMarginSynced(
    itemKey: string,
    entries: { highlightId: string; rkey: string; note: string | undefined; applyNote: boolean }[]
  ) {
    const context = highlightContext(itemKey);
    let highlights = context.highlights;
    let changed = false;
    for (const entry of entries) {
      const mutation = mutateHighlightUnion(highlights, { type: 'marginSynced', ...entry });
      highlights = mutation.highlights;
      changed ||= mutation.changed;
    }
    if (!changed) return;
    await persistHighlightUnion(itemKey, context.labels[0]?.itemType || 'saved', highlights);
  }

  /**
   * Set (or clear) the note attached to a single highlight, then persist and
   * sync. Pass an empty/whitespace note to drop the field entirely. The Margin
   * note record (if any) is updated separately by the caller.
   */
  async function setHighlightNote(itemKey: string, highlightId: string, note: string | undefined) {
    const context = highlightContext(itemKey);
    const mutation = mutateHighlightUnion(context.highlights, {
      type: 'note',
      highlightId,
      note,
    });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  async function setHighlightSelector(
    itemKey: string,
    highlightId: string,
    selector: Highlight['selector'],
    passage?: string
  ) {
    const context = highlightContext(itemKey);
    const mutation = mutateHighlightUnion(context.highlights, {
      type: 'selector',
      highlightId,
      selector,
      passage,
    });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  /**
   * Stamp a highlight as reviewed (review deck). Rides the same union write as
   * every other highlight mutation, so it syncs and queues offline for free.
   * No-op when the stamp wouldn't move forward.
   */
  async function markHighlightReviewed(itemKey: string, highlightId: string, at = Date.now()) {
    const context = highlightContext(itemKey);
    const mutation = mutateHighlightUnion(context.highlights, {
      type: 'reviewed',
      highlightId,
      at,
    });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  /**
   * Set how often a highlight should come back around in the review deck, or
   * pass null to put it back at the default pace. Nothing is deleted, even for
   * 'never': the highlight stays in the highlights list and on Margin, it just
   * stops being dealt. Rides the same union write as every other highlight
   * mutation, so it reaches D1 with the rest of the highlights array (and so
   * syncs across devices, and queues when offline) for free.
   */
  async function setHighlightReviewIntent(
    itemKey: string,
    highlightId: string,
    intent: ReviewIntent | null
  ) {
    const context = highlightContext(itemKey);
    const mutation = mutateHighlightUnion(context.highlights, {
      type: 'intent',
      highlightId,
      intent,
    });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  /**
   * Pin a highlight to the top of the highlights list, or pass false to unpin.
   * Same union write as every other highlight mutation.
   */
  async function setHighlightPinned(itemKey: string, highlightId: string, pinned: boolean) {
    const context = highlightContext(itemKey);
    const mutation = mutateHighlightUnion(context.highlights, {
      type: 'pin',
      highlightId,
      pinnedAt: pinned ? Date.now() : null,
    });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  /**
   * "Still matters": mark an earlier reading's highlight into this reading too,
   * or (`false`) take that back. Same union write as every highlight mutation.
   */
  async function setHighlightMarkedAgain(itemKey: string, highlightId: string, again: boolean) {
    const context = highlightContext(itemKey);
    const readings = getReadings(itemKey);
    // Only meaningful in a reread: the reading this one is.
    if (readings.length < 2) return;
    const mutation = mutateHighlightUnion(context.highlights, {
      type: 'reread',
      highlightId,
      at: again ? Date.now() : null,
      since: readings[readings.length - 1].startedAt,
    });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  /** Replace a highlight's tags (an empty list clears them). */
  async function setHighlightTags(itemKey: string, highlightId: string, tags: string[]) {
    const context = highlightContext(itemKey);
    const mutation = mutateHighlightUnion(context.highlights, {
      type: 'tags',
      highlightId,
      tags,
    });
    if (!mutation.changed) return;
    await persistHighlightUnion(
      itemKey,
      context.labels[0]?.itemType || 'saved',
      mutation.highlights
    );
  }

  // --- Derived helpers ---

  function getSavedArticles(): SavedArticle[] {
    return savesStore.articles
      .filter((bm) => bm.source === 'feed' && bm.itemGuid)
      .map((bm) => ({
        articleGuid: bm.itemGuid!,
        articleUrl: bm.url || undefined,
        articleTitle: bm.title || undefined,
        readAt: new Date(bm.savedAt).getTime(),
      }));
  }

  /** Get all saved item keys grouped by source type */
  function getSavedItemKeys(): Map<ItemLabelType, Set<string>> {
    const result = new Map<ItemLabelType, Set<string>>();
    for (const bm of savesStore.articles) {
      const type = savedItemLabelType(bm);
      let set = result.get(type);
      if (!set) {
        set = new Set();
        result.set(type, set);
      }
      set.add(bm.itemGuid || bm.uri || bm.rkey);
    }
    return result;
  }

  async function getUnreadCount(subscriptionId: number): Promise<number> {
    try {
      const articles = await db.articles.where('subscriptionId').equals(subscriptionId).toArray();
      return articles.filter((a) => !isRead(a.guid)).length;
    } catch {
      return 0;
    }
  }

  return {
    // Backward-compat: readPositions map for feedViewStore/articlesStore
    get readPositions() {
      return readPositions;
    },
    get isLoading() {
      return isLoading;
    },
    // Tags
    get allTags() {
      return allTags;
    },
    get tagsByItem() {
      labelSignals.trackAll();
      return labelsByItem;
    },
    // Social positions (backward compat)
    get socialPositions() {
      return socialPositions;
    },
    // Lifecycle
    load,
    loadCached,
    settleStartup,
    // Cheap mid-session freshness: both deltas, no cache rebuild.
    pullDelta,
    // Inline read annotation (called by feedFetcher after a batch fetch)
    seedReadCursor,
    applyAnnotatedReads,
    pruneStaleReads,
    adoptServedReads,
    // Raw label access — the eviction guard needs "does this item carry a tag",
    // and the count reconciliation needs a label's own timestamp.
    hasLabel,
    getLabel,
    // Article read
    isRead,
    isReadHere,
    markAsRead,
    markAllAsRead,
    markAsUnread,
    // Article save (decoupled from read)
    isSaved,
    toggleSave,
    // Archive
    isArchived,
    toggleArchive,
    archiveMany,
    archivedAt,
    archiveItem,
    unarchiveItem,
    // Shelf
    getKeptState,
    setKeptState,
    // The Desk (for `deskStore`)
    get deskReady() {
      return deskReady;
    },
    deskLabels,
    deskPlace,
    setDeskPlace,
    mirrorDeskPlace,
    joinDesk,
    deskJoined,
    /** After every pull of labels from the server. */
    onPulled: (fn: () => void) => void onPulledFns.push(fn),
    getResurface,
    setResurface,
    getReadings,
    readingActivity,
    wouldStartReading,
    noteReadingOpened,
    setHighlightMarkedAgain,
    // Tags
    getTagsForItem,
    hasTag,
    addTag,
    removeTag,
    toggleTag,
    deleteTag: deleteTagFromAll,
    itemHasAnyTag,
    // Social reading
    isSocialRead,
    markSocialAsRead,
    markAllSocialAsRead,
    markSocialAsUnread,
    // Read progress
    getReadProgress,
    getLatestReadProgress,
    getReadActivity,
    setReadProgress,
    flushReadProgress,
    markOpened,
    // PDF place
    getPdfPlace,
    setPdfPlace,
    // Highlights
    get allHighlights() {
      return allHighlights;
    },
    getHighlights,
    canonicalKey,
    hasHighlights,
    addHighlight,
    addHighlights,
    removeHighlight,
    removeHighlights,
    setHighlightMargin,
    setHighlightsMarginSynced,
    setHighlightNote,
    setHighlightSelector,
    markHighlightReviewed,
    setHighlightReviewIntent,
    setHighlightPinned,
    setHighlightTags,
    // Derived helpers
    getSavedArticles,
    getSavedItemKeys,
    getUnreadCount,
  };
}

export const itemLabelsStore = createItemLabelsStore();
