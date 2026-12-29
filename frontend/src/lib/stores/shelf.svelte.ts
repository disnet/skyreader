import { SvelteSet } from 'svelte/reactivity';
import { api } from '$lib/services/api';
import { getMetadata, setMetadata } from '$lib/services/db';
import { generateTid } from '$lib/utils/tid';
import { savedItemLabelKeys } from '$lib/utils/savedPile';
import type {
  SavedItem,
  ShelfCollection,
  ShelfCollectionItem,
  ShelfLinkProvider,
  ShelfLinkSync,
} from '$lib/types';
import { urlKey } from '$lib/utils/urlKey';
import { auth } from './auth.svelte';
import { itemLabelsStore } from './itemLabels.svelte';
import { savesStore } from './saves.svelte';
import { syncStore } from './sync.svelte';
import { toastStore } from './toast.svelte';

/**
 * The Shelf: the reference half of Saved.
 *
 * Saved is a queue — read it, archive it, it leaves. The Shelf is what a reader
 * keeps and comes back to: books, papers, long references. It isn't a separate
 * pile, it's a view over the same saves, so a save can be on both (it leaves the
 * queue when archived and stays on the Shelf).
 *
 * Two things put a save on the Shelf:
 *  - its `kept` label (itemLabelsStore.getKeptState), or, with no label, its
 *    kind: an uploaded or linked PDF/EPUB is on by default;
 *  - being in a collection.
 *
 * Collections are private, ordered groups of saves, held server-side
 * (routes/shelf.ts) and cached whole in Dexie metadata for offline display.
 * They're account-only, like Semble/Margin saves: writes need the network and
 * fail visibly rather than queueing. A collection can be linked to one of the
 * reader's Semble/Margin collections, which the server keeps in step both ways
 * (services/shelf-link.ts); `sync` asks it to now. See docs/plans/SHELF_PLAN.md.
 */

const CACHE_KEY = 'shelfCollections';

/** How many saves a collection holds (routes/shelf.ts MAX_ITEMS_PER_COLLECTION). */
export const MAX_COLLECTION_ITEMS = 2000;

/** "1 uploaded file stays" / "3 uploaded files stay", for a linked collection. */
export function uploadsStay(n: number): string {
  return n === 1 ? '1 uploaded file stays' : `${n} uploaded files stay`;
}

/** How many back-to-back syncs finish writing a big collection over there. */
const MAX_SYNC_ROUNDS = 25;
/** Waiting out a sync another request is running. */
const LOCKED_RETRIES = 4;
const LOCKED_RETRY_MS = 1500;
/** While a large collection comes in, how often to show what has arrived. */
const SHOW_PROGRESS_MS = 4000;

/** Kinds of save that are on the Shelf unless taken off ('book': imported as its highlights). */
export function isReferenceKind(save: Pick<SavedItem, 'contentType'>): boolean {
  return save.contentType === 'pdf' || save.contentType === 'epub' || save.contentType === 'book';
}

function sortCollections(list: ShelfCollection[]): ShelfCollection[] {
  return [...list].sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
}

function createShelfStore() {
  let collections = $state<ShelfCollection[]>([]);
  let orderSend: Promise<unknown> = Promise.resolve();
  let loadedFor = $state<string | null>(null);
  let loading = $state(false);
  // This account's collections are known (if only as last cached here), or can't be.
  let ready = $state(false);
  let inflight: Promise<void> | null = null;
  let loadToken: object | null = null;
  // The saves the collection picker (ShelfCollectionPicker, mounted in AppShell)
  // is open for: one from an item's menu, or the Library's selection. Null when
  // it's closed.
  let pickerSaves = $state<SavedItem[] | null>(null);
  // The linked collection a sync is running for, so the page can say so.
  // Collections syncing now: link and import return before their first sync
  // is done, so several can run at once.
  const syncing = new SvelteSet<string>();
  // Per linked collection: members the last sync couldn't write over there yet.
  let pendingById = $state<Record<string, number>>({});

  // rkey → ids of the collections holding it.
  let membership = $derived.by(() => {
    const map = new Map<string, string[]>();
    for (const c of collections) {
      for (const item of c.items) {
        const ids = map.get(item.rkey);
        if (ids) ids.push(c.id);
        else map.set(item.rkey, [c.id]);
      }
    }
    return map;
  });

  function canWrite(): boolean {
    return Boolean(auth.user) && syncStore.isOnline;
  }

  async function persist() {
    try {
      await setMetadata(CACHE_KEY, $state.snapshot(collections));
    } catch (e) {
      console.error('[shelf] Failed to cache collections:', e);
    }
  }

  /**
   * Load collections: the cached copy first, then the server's. Once per
   * account per session unless `force`.
   */
  async function load(force = false) {
    const did = auth.user?.did ?? null;
    if (!did) {
      collections = [];
      loadedFor = null;
      ready = false;
      return;
    }
    if (loadedFor === did && !force) return;
    // One load at a time, and `loading` from the first await: the cached and
    // fresh lists replace `collections` whole, so a collection created while a
    // load is in flight would vanish (the picker holds its create until done).
    if (inflight && !force) return inflight;
    loading = true;
    const token = {};
    loadToken = token;
    const run = (async () => {
      await Promise.resolve();
      try {
        if (loadedFor !== did) {
          const cached = await getMetadata<ShelfCollection[]>(CACHE_KEY).catch(() => null);
          if (loadToken !== token) return;
          collections = Array.isArray(cached) ? sortCollections(cached) : [];
          ready = Array.isArray(cached);
        }
        if (!syncStore.isOnline) {
          loadedFor = did;
          return;
        }
        const { collections: fresh } = await api.getShelfCollections();
        // A forced reload that started since has the newer list.
        if (loadToken !== token) return;
        collections = sortCollections(fresh);
        loadedFor = did;
        await persist();
      } catch (e) {
        console.error('[shelf] Failed to load collections:', e);
      } finally {
        if (loadToken === token) {
          inflight = null;
          loading = false;
          ready = true;
        }
      }
    })();
    inflight = run;
    return run;
  }

  /**
   * Apply a change optimistically, send it, and roll back (with a toast) if the
   * server refuses. Returns whether it landed.
   */
  async function mutate(
    apply: () => void,
    send: () => Promise<unknown>,
    failure: string
  ): Promise<boolean> {
    if (!canWrite()) {
      const id = toastStore.add(failure);
      toastStore.update(
        id,
        'error',
        auth.user ? 'Collections need a connection' : 'Collections need an account'
      );
      return false;
    }
    const before = $state.snapshot(collections) as ShelfCollection[];
    apply();
    try {
      await send();
      await persist();
      return true;
    } catch (e) {
      console.error(`[shelf] ${failure}:`, e);
      collections = before;
      const id = toastStore.add(failure);
      toastStore.update(id, 'error', e instanceof Error && e.message ? e.message : failure);
      return false;
    }
  }

  function find(id: string): ShelfCollection | undefined {
    return collections.find((c) => c.id === id);
  }

  async function create(name: string, description: string | null = null) {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const id = generateTid();
    const now = Math.floor(Date.now() / 1000);
    const position = collections.reduce((max, c) => Math.max(max, c.position), -1) + 1;
    const ok = await mutate(
      () => {
        collections = [
          ...collections,
          {
            id,
            name: trimmed,
            description: description?.trim() || null,
            position,
            createdAt: now,
            updatedAt: now,
            items: [],
          },
        ];
      },
      () => api.createShelfCollection({ id, name: trimmed, description }),
      "Couldn't create the collection"
    );
    return ok ? id : null;
  }

  async function update(id: string, data: { name?: string; description?: string | null }) {
    const name = data.name?.trim();
    if (data.name !== undefined && !name) return false;
    return mutate(
      () => {
        const c = find(id);
        if (!c) return;
        if (name !== undefined) c.name = name;
        if (data.description !== undefined) c.description = data.description?.trim() || null;
      },
      () =>
        api.updateShelfCollection(id, {
          ...(name !== undefined ? { name } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
        }),
      "Couldn't update the collection"
    );
  }

  /** Keep a collection on the Shelf's row (or let it go back to the menu). */
  async function setPinned(id: string, pinned: boolean) {
    if (Boolean(find(id)?.pinned) === pinned) return true;
    return mutate(
      () => {
        const c = find(id);
        if (c) c.pinned = pinned;
      },
      () => api.updateShelfCollection(id, { pinned }),
      pinned ? "Couldn't pin the collection" : "Couldn't unpin the collection"
    );
  }

  async function remove(id: string) {
    return mutate(
      () => {
        collections = collections.filter((c) => c.id !== id);
      },
      () => api.deleteShelfCollection(id),
      "Couldn't delete the collection"
    );
  }

  async function addItem(id: string, save: SavedItem) {
    if (find(id)?.items.some((i) => i.rkey === save.rkey)) return true;
    return mutate(
      () => {
        find(id)?.items.push({ rkey: save.rkey, addedAt: Math.floor(Date.now() / 1000) });
      },
      () => api.addToShelfCollection(id, save.rkey),
      "Couldn't add to the collection"
    );
  }

  /** Room left in a collection before the cap. */
  function roomIn(id: string): number {
    return Math.max(0, MAX_COLLECTION_ITEMS - (find(id)?.items.length ?? 0));
  }

  /**
   * File several saves in a collection at once, in the order given; ones already
   * in it keep their place. All or nothing at the cap, like the server: a reader
   * told "room for 120 more" can narrow the selection, where a partial add would
   * leave them guessing which saves made it.
   */
  async function addItems(id: string, saves: SavedItem[]) {
    const c = find(id);
    if (!c) return false;
    const members = new Set(c.items.map((i) => i.rkey));
    const fresh = [...new Map(saves.map((s) => [s.rkey, s])).values()].filter(
      (s) => !members.has(s.rkey)
    );
    if (fresh.length === 0) return true;
    const room = roomIn(id);
    if (fresh.length > room) {
      const toast = toastStore.add("Couldn't add to the collection");
      toastStore.update(
        toast,
        'error',
        room === 0
          ? `“${c.name}” is full (${MAX_COLLECTION_ITEMS.toLocaleString()} items)`
          : `“${c.name}” has room for ${room.toLocaleString()} more`
      );
      return false;
    }
    const rkeys = fresh.map((s) => s.rkey);
    return mutate(
      () => {
        const now = Math.floor(Date.now() / 1000);
        find(id)?.items.push(...rkeys.map((rkey) => ({ rkey, addedAt: now })));
      },
      () => api.addManyToShelfCollection(id, rkeys),
      "Couldn't add to the collection"
    );
  }

  /** Take several saves out of a collection at once. */
  async function removeItems(id: string, rkeys: string[]) {
    const c = find(id);
    if (!c) return false;
    const drop = new Set(rkeys);
    const members = c.items.filter((i) => drop.has(i.rkey)).map((i) => i.rkey);
    if (members.length === 0) return true;
    return mutate(
      () => {
        const target = find(id);
        if (target) target.items = target.items.filter((i) => !drop.has(i.rkey));
      },
      () => api.removeManyFromShelfCollection(id, members),
      "Couldn't remove from the collection"
    );
  }

  async function removeItem(id: string, rkey: string) {
    return mutate(
      () => {
        const c = find(id);
        if (c) c.items = c.items.filter((i) => i.rkey !== rkey);
      },
      () => api.removeFromShelfCollection(id, rkey),
      "Couldn't remove from the collection"
    );
  }

  /**
   * Forget deleted saves' places in every collection, locally: the server drops
   * them itself when a save is deleted (removeSavedFromCollections), so this
   * only keeps the counts here honest until the next load. Returns how to put
   * some of them back where they were, for an Undo.
   */
  function forgetSaves(rkeys: string[]): (back: Set<string>) => void {
    const gone = new Set(rkeys);
    const before = new Map<string, ShelfCollectionItem[]>();
    for (const c of collections) {
      if (c.items.some((i) => gone.has(i.rkey))) {
        before.set(c.id, $state.snapshot(c.items));
        c.items = c.items.filter((i) => !gone.has(i.rkey));
      }
    }
    if (before.size > 0) void persist();
    return (back) => {
      for (const [id, items] of before) {
        const c = find(id);
        if (!c) continue;
        const now = new Set(c.items.map((i) => i.rkey));
        const were = items.filter((i) => now.has(i.rkey) || (gone.has(i.rkey) && back.has(i.rkey)));
        const kept = new Set(were.map((i) => i.rkey));
        c.items = [...were, ...c.items.filter((i) => !kept.has(i.rkey))];
      }
      if (before.size > 0) void persist();
    };
  }

  /** Move a member one place up (-1) or down (+1). */
  async function moveItem(id: string, rkey: string, delta: -1 | 1) {
    const c = find(id);
    if (!c) return false;
    const from = c.items.findIndex((i) => i.rkey === rkey);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= c.items.length) return false;
    const order = c.items.map((i) => i.rkey);
    [order[from], order[to]] = [order[to], order[from]];
    return mutate(
      () => {
        const target = find(id);
        if (!target) return;
        const byRkey = new Map(target.items.map((i) => [i.rkey, i]));
        target.items = order.map((r) => byRkey.get(r)!).filter(Boolean);
      },
      () => api.reorderShelfCollection(id, order),
      "Couldn't reorder the collection"
    );
  }

  /** Put the collections in a new order (their ids, top first). */
  async function reorderCollections(order: string[]) {
    const index = new Map(order.map((id, i) => [id, i]));
    return mutate(
      () => {
        collections = sortCollections(
          collections.map((c) => ({ ...c, position: index.get(c.id) ?? order.length + c.position }))
        );
      },
      // One at a time, so two quick moves can't land out of order.
      () => (orderSend = orderSend.catch(() => {}).then(() => api.reorderShelfCollections(order))),
      "Couldn't reorder your collections"
    );
  }

  // --- Linked collections (Semble / Margin) ---

  /**
   * Link a collection to one of the reader's Semble/Margin collections, or to a
   * new one named after it. Throws, ScopeUpgradeError included, so the dialog
   * can say why. Returns once the link is saved; the first sync, which brings
   * the other side's members in, carries on behind it (`isSyncing` shows it).
   */
  async function link(
    id: string,
    provider: ShelfLinkProvider,
    collectionUri?: string,
    tag?: string
  ) {
    const res = await api.linkShelfCollection(id, {
      provider,
      collectionUri,
      tag,
      deferSync: true,
    });
    await linked(id, res);
  }

  /** The server took the link: show it, and start the first sync. */
  async function linked(id: string, res: Awaited<ReturnType<typeof api.linkShelfCollection>>) {
    const c = find(id);
    if (c) c.link = res.link;
    // Start the sync before anything awaits, so it, forced (a failure says so),
    // is the one that runs, not the sync-on-open the new link also sets off.
    void sync(id, { force: true });
    await persist();
  }

  /**
   * Bring in one of the reader's Semble/Margin collections as a new Shelf
   * collection, linked from the start: made under its name, then linked. Its
   * members come in behind, as with `link`. If the link is refused, the new
   * collection goes again. Null when the collection couldn't be made (create
   * has said why).
   */
  async function importLinked(
    provider: 'semble' | 'margin',
    collectionUri: string,
    name: string,
    description: string | null = null
  ): Promise<string | null> {
    // The Shelf's own limits (routes/shelf.ts parseName / parseDescription).
    const id = await create(
      name.trim().slice(0, 100) || 'Untitled',
      description?.trim().slice(0, 1000) || null
    );
    if (!id) return null;
    let res;
    try {
      res = await api.linkShelfCollection(id, { provider, collectionUri, deferSync: true });
    } catch (e) {
      await remove(id);
      throw e;
    }
    await linked(id, res);
    return id;
  }

  /**
   * Bring in the reader's public bookmarks with `tag` as a new Shelf collection
   * named after the tag, linked from the start, as `importLinked` does for a
   * Semble/Margin collection. Null when the collection couldn't be made.
   */
  async function importBookmarkTag(tag: string): Promise<string | null> {
    const id = await create(tag.trim().slice(0, 100) || 'Bookmarks');
    if (!id) return null;
    let res;
    try {
      res = await api.linkShelfCollection(id, { provider: 'bookmarks', tag, deferSync: true });
    } catch (e) {
      await remove(id);
      throw e;
    }
    await linked(id, res);
    return id;
  }

  /** Stop keeping it in step. Both sides keep what they hold. */
  async function unlink(id: string) {
    return mutate(
      () => {
        const c = find(id);
        if (c) c.link = null;
      },
      () => api.unlinkShelfCollection(id),
      "Couldn't unlink the collection"
    );
  }

  /**
   * Bring a linked collection in step now. The server gates this to once a
   * minute unless `force`; while members are still waiting to be written over
   * there, it goes round again. Anything that came in or went out reloads the
   * collections, and the saves when new ones arrived.
   */
  async function sync(id: string, opts: { force?: boolean } = {}) {
    if (!canWrite() || !find(id)?.link || syncing.has(id)) return;
    syncing.add(id);
    try {
      const { result, waited } = await syncRound(id, opts.force ?? false);
      // Another sync held it (one a change here just started, say) to the end
      // of the wait: show what it did, which we can't see from here.
      if (waited && !result.synced) {
        await refreshAfterSync(true);
        return;
      }
      await settle(id, result);
    } catch (e) {
      console.error('[shelf] Sync failed:', e);
      if (opts.force) {
        const toast = toastStore.add("Couldn't sync the collection");
        toastStore.update(toast, 'error', e instanceof Error && e.message ? e.message : '');
      }
    } finally {
      syncing.delete(id);
    }
  }

  /** One sync request, waiting a little while another sync holds the lock. */
  async function syncRound(id: string, force: boolean) {
    let result = await api.syncShelfCollection(id, force);
    let waited = false;
    for (let i = 0; i < LOCKED_RETRIES && !result.synced && result.reason === 'locked'; i++) {
      await new Promise((resolve) => setTimeout(resolve, LOCKED_RETRY_MS));
      waited = true;
      result = await api.syncShelfCollection(id, force);
    }
    return { result, waited };
  }

  async function settle(id: string, first: ShelfLinkSync) {
    let result = first;
    let imported = 0;
    let changed = false;
    let shownAt = Date.now();
    for (let round = 0; ; round++) {
      if (!result.synced) break;
      imported += result.imported;
      changed ||= result.imported > 0 || result.removed > 0;
      const c = find(id);
      if (c?.link) c.link.syncedAt = Date.now();
      pendingById[id] = result.pending;
      // Go round again while a round makes progress on work it couldn't finish:
      // members still to write over there, or (a large collection, a share per
      // round) more of the other side still to read.
      const morePush = result.pending > 0 && result.pushed > 0;
      const moreIn = !result.complete && (result.resolved ?? result.imported) > 0;
      if ((!morePush && !moreIn) || round >= MAX_SYNC_ROUNDS) break;
      // Show what came in so far before fetching the next share, but reload
      // the saves at most every few seconds, not once a round.
      if (imported > 0 && Date.now() - shownAt >= SHOW_PROGRESS_MS) {
        await refreshAfterSync(true);
        shownAt = Date.now();
        imported = 0;
        changed = false;
      }
      ({ result } = await syncRound(id, true));
    }
    if (changed) await refreshAfterSync(imported > 0);
    else await persist();
  }

  async function refreshAfterSync(newSaves: boolean) {
    if (newSaves) {
      try {
        // Saves a link brings in arrive archived (server-side). Labels first,
        // so they don't flash through the Queue's inbox on the way.
        await itemLabelsStore.pullDelta();
        await savesStore.load();
      } catch (e) {
        console.error('[shelf] Failed to refresh saves after a sync:', e);
      }
    }
    await load(true);
  }

  // --- Shelf membership ---

  function collectionIdsFor(save: Pick<SavedItem, 'rkey'>): string[] {
    return membership.get(save.rkey) ?? [];
  }

  /** The explicit kept state, falling back to the save's kind. */
  function isKept(save: SavedItem): boolean {
    const explicit = itemLabelsStore.getKeptState(savedItemLabelKeys(save));
    return explicit ?? isReferenceKind(save);
  }

  function isOnShelf(save: SavedItem): boolean {
    return isKept(save) || collectionIdsFor(save).length > 0;
  }

  /**
   * Put a save on the Shelf, or take it off — which also takes it out of its
   * collections, since a collection member is on the Shelf by definition.
   */
  async function setOnShelf(save: SavedItem, on: boolean) {
    const keys = savedItemLabelKeys(save);
    if (on) {
      await itemLabelsStore.setKeptState(keys, true);
      return;
    }
    // Off: clear back to the default when that already means "off", else say so.
    await itemLabelsStore.setKeptState(keys, isReferenceKind(save) ? false : null);
    for (const id of collectionIdsFor(save)) {
      await removeItem(id, save.rkey);
    }
  }

  /** Every save on the Shelf, in the saves store's order. */
  let items = $derived(savesStore.articles.filter((save) => isOnShelf(save)));

  let savesByRkey = $derived(new Map(savesStore.articles.map((save) => [save.rkey, save])));

  /** A collection's members that resolve to a local save, in collection order. */
  function itemsIn(id: string): SavedItem[] {
    const c = find(id);
    if (!c) return [];
    const out: SavedItem[] = [];
    for (const member of c.items) {
      const save = savesByRkey.get(member.rkey);
      if (save) out.push(save);
    }
    return out;
  }

  /**
   * How a collection's members split across a Semble/Margin link: the distinct
   * articles that can go over there, and the uploads that stay here. Mirrors the
   * server (services/shelf-link.ts linkableKey): one per normalized URL, and
   * anything without a web URL stays. `other` counts those that aren't uploads.
   */
  function linkSplit(id: string): { linkable: number; uploads: number; other: number } {
    const keys = new Set<string>();
    let uploads = 0;
    let other = 0;
    for (const save of itemsIn(id)) {
      const key = save.source === 'upload' || !save.url ? null : urlKey(save.url);
      if (key) keys.add(key);
      else if (save.source === 'upload') uploads++;
      else other++;
    }
    return { linkable: keys.size, uploads, other };
  }

  return {
    get collections() {
      return collections;
    },
    get ready() {
      return ready;
    },
    get loading() {
      return loading;
    },
    get items() {
      return items;
    },
    get canWrite() {
      return canWrite();
    },
    get pickerSaves() {
      return pickerSaves;
    },
    /** A sync of this collection is running (it shows "Syncing…"). */
    isSyncing(id: string): boolean {
      return syncing.has(id);
    },
    /** Members of a linked collection still waiting to be written over there. */
    pendingIn(id: string): number {
      return pendingById[id] ?? 0;
    },
    /** Open the collection picker for one save, or several (a Library selection). */
    openPicker(saves: SavedItem | SavedItem[]) {
      const list = Array.isArray(saves) ? saves : [saves];
      if (list.length === 0) return;
      pickerSaves = list;
      void load();
    },
    closePicker() {
      pickerSaves = null;
    },
    load,
    find,
    create,
    update,
    setPinned,
    remove,
    addItem,
    addItems,
    removeItem,
    removeItems,
    roomIn,
    forgetSaves,
    moveItem,
    reorderCollections,
    link,
    importLinked,
    importBookmarkTag,
    unlink,
    sync,
    collectionIdsFor,
    isKept,
    isOnShelf,
    setOnShelf,
    itemsIn,
    linkSplit,
  };
}

export const shelfStore = createShelfStore();
