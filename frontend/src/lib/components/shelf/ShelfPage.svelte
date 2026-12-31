<script lang="ts">
  // The Shelf: everything saved (see stores/shelf.svelte.ts). The Queue is the part
  // still to read, and finishing something leaves it here. `?show=` narrows to
  // what's to read or what's done, and collections narrow it
  // (ShelfCollectionNav; `?collection=` so a reload or a link lands on the same
  // one). A "Continue reading" row picks up what's in progress, and the
  // grid/list toggle is remembered per device.
  //
  // In the new desktop design it opens on its collections instead, as piles
  // (ShelfPiles), and one opens into a page of its own; what's new and what's
  // under way are on Home. With no collections yet, it's just what's on it.
  //
  // A collection shared on Semble or Margin (hooks/useSharedCollection.svelte.ts)
  // also shows who reads along with it, and what others added. `?shared=` is one by
  // its at-uri: someone else's, whether this reader is on it or only looking.
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { tick, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ViewSwitch from '$lib/components/common/ViewSwitch.svelte';
  import { shellToolbar } from '$lib/actions/shell-toolbar';
  import { appScrollTo, appScrollTop } from '$lib/utils/appScroll';
  import NavigationDropdown from '$lib/components/NavigationDropdown.svelte';
  import InfiniteScrollSentinel from '$lib/components/common/InfiniteScrollSentinel.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import ReaderPages from '$lib/components/feed/ReaderPages.svelte';
  import SavedReader from '$lib/components/feed/SavedReader.svelte';
  import MobileBottomBar from '$lib/components/feed/MobileBottomBar.svelte';
  import MobileFeedSwitcher from '$lib/components/feed/MobileFeedSwitcher.svelte';
  import BottomSheet from '$lib/components/common/BottomSheet.svelte';
  import NotificationList from '$lib/components/NotificationList.svelte';
  import ShelfItem from './ShelfItem.svelte';
  import BringIn from './BringIn.svelte';
  import EverythingPublic from './EverythingPublic.svelte';
  import ShelfCollectionNav from './ShelfCollectionNav.svelte';
  import ShelfPiles from './ShelfPiles.svelte';
  import ShelfSwitch from './ShelfSwitch.svelte';
  import NewCollection from './NewCollection.svelte';
  import ReadAlong from './ReadAlong.svelte';
  import SharedHead from './SharedHead.svelte';
  import ShowReading from './ShowReading.svelte';
  import WhoCanSee from './WhoCanSee.svelte';
  import { whoCanSee } from './whoCanSee';
  import {
    EVERYTHING,
    KEPT,
    READ_ALONG,
    coverName,
    pileCovers,
    sharedByOthers,
    sharedPieces,
  } from './pile';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import LibraryIntro from '$lib/components/library/LibraryIntro.svelte';
  import NewConnections from '$lib/components/library/NewConnections.svelte';
  import WatchedUpdates from '$lib/components/library/WatchedUpdates.svelte';
  import SelectionBar from '$lib/components/library/SelectionBar.svelte';
  import { librarySelection } from '$lib/stores/librarySelection.svelte';
  import HomeLane from '$lib/components/feed/HomeLane.svelte';
  import { laneOpening, type LaneCardVM } from '$lib/components/feed/homeLane';
  import { savedCoverUrl } from '$lib/services/api';
  import { getFaviconUrl } from '$lib/utils/favicon';
  import { formatTimeLeft } from '$lib/utils/readTime';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { savedConnectionsStore } from '$lib/stores/savedConnections.svelte';
  import { savedWatchesStore } from '$lib/stores/savedWatches.svelte';
  import { type FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import { finishShared, setDone, toggleDone } from '$lib/services/finish';
  import { hideReading, leaveQuietly, showReading, takeOffShelf } from '$lib/services/readAlong';
  import { roomsStore, type JoinedRoom } from '$lib/stores/rooms.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { useScrollDirection } from '$lib/hooks/useScrollDirection.svelte';
  import { usePieceKeys } from '$lib/hooks/usePieceKeys.svelte';
  import { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
  import { useSharedCollection } from '$lib/hooks/useSharedCollection.svelte';
  import { savedItemLabelKeys } from '$lib/utils/savedPile';
  import { deletesCanBeUndone, deleteSavesWithUndo } from '$lib/utils/deleteSaves';
  import {
    continueReading,
    filterShelf,
    progressFraction,
    shelfByline,
    shelfKind,
    shelfTitle,
    sortShelf,
    type ShelfEntry,
    type ShelfKindFilter,
    type ShelfSort,
  } from '$lib/utils/shelf';
  import { roomArticleForReader, sortRoomItems } from '$lib/utils/roomArticle';
  import { saveLink, toggleSavedLink } from '$lib/utils/saveLink';
  import {
    copySharedLink,
    eachOnce,
    nameOf,
    pieceAsSave,
    pieceKey,
    readCountLabel,
  } from '$lib/utils/sharedCollection';
  import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
  import { urlKey } from '$lib/utils/urlKey';
  import type { RoomItem, SavedItem, ShelfCollection } from '$lib/types';
  import { shelfLinkLabel } from '$lib/types';

  const VIEW_KEY = 'skyreader-shelf-view';
  const PAGE_SIZE = 60;

  function readView(): 'grid' | 'list' {
    try {
      return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  }

  let view = $state<'grid' | 'list'>(readView());
  function setView(next: 'grid' | 'list') {
    view = next;
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private mode: the toggle still works for this visit.
    }
  }

  let collectionId = $derived.by(() => {
    const id = page.url.searchParams.get('collection');
    // The new design's own pile; elsewhere, just the Shelf.
    return !newDesign.on && id === EVERYTHING ? null : id;
  });
  let collection = $derived(collectionId ? shelfStore.find(collectionId) : undefined);
  let findingToRead = $derived(collectionId === READ_ALONG);
  // Someone else's, or one of their own that isn't on their Shelf.
  let sharedUri = $derived(collectionId ? null : page.url.searchParams.get('shared'));
  let openId = $derived(collectionId ?? sharedUri);
  // One of theirs that others can see.
  let ownUri = $derived(
    collection?.link && collection.link.provider !== 'bookmarks' ? collection.link.uri : null
  );
  const common = useSharedCollection(() => sharedUri ?? ownUri);
  let room = $derived(common.room);
  let othersRoom = $derived(sharedUri ? room : null);
  let others = $derived(sharedByOthers(roomsStore.rooms, shelfStore.collections));

  // The new design: the piles, or one of them open.
  let hasPiles = $derived(
    newDesign.on &&
      // Kept stays a page of its own once its last piece is out.
      (shelfStore.collections.length > 0 ||
        others.length > 0 ||
        shelfStore.kept.length > 0 ||
        collectionId === KEPT ||
        findingToRead ||
        sharedUri !== null)
  );
  let front = $derived(hasPiles && !openId);
  let keptOpen = $derived(collectionId === KEPT);
  let isEverything = $derived(!collection && !keptOpen && !front && !findingToRead && !sharedUri);
  // Not known yet whether there are piles, or what the one asked for is.
  let unknown = $derived(
    Boolean(collectionId) &&
      !collection &&
      collectionId !== EVERYTHING &&
      collectionId !== KEPT &&
      !findingToRead
  );
  let waiting = $derived(
    Boolean(auth.user) &&
      ((newDesign.on &&
        (!shelfStore.ready || !roomsStore.ready || (unknown && shelfStore.loading))) ||
        (sharedUri !== null && !room && !common.failed))
  );

  // One of theirs that's on their Shelf opens as that.
  $effect(() => {
    if (!sharedUri || !shelfStore.ready) return;
    const own = shelfStore.collections.find((c) => c.link?.uri === sharedUri);
    if (own) void selectCollection(own.id, true);
  });

  // All of it, or what's to read, or done. In the URL, so other pages can link to it.
  type Show = 'all' | 'queue' | 'done';
  const SHOWS: { value: Show; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'queue', label: 'To read' },
    { value: 'done', label: 'Done' },
  ];
  let show = $derived.by((): Show => {
    const asked = page.url.searchParams.get('show');
    return !front && (asked === 'queue' || asked === 'done') ? asked : 'all';
  });
  function setShow(next: Show) {
    const url = new URL(page.url);
    if (next === 'all') url.searchParams.delete('show');
    else url.searchParams.set('show', next);
    loadedCount = PAGE_SIZE;
    void goto(`${url.pathname}${url.search}`, {
      keepFocus: true,
      noScroll: true,
      replaceState: true,
    });
  }

  let kind = $state<ShelfKindFilter>('all');
  let query = $state('');
  // A collection opens in its own order; the whole Shelf by what was read last.
  let sortChoice = $state<ShelfSort | null>(null);
  let sort = $derived<ShelfSort>(
    sortChoice ?? (collection || sharedUri ? 'collection' : 'activity')
  );

  // A different collection starts fresh, whatever moved the URL: the chips here,
  // the sidebar or switcher's Library children, or Back. `prevOpenId` is a
  // plain variable so this effect doesn't track its own edge state.
  let prevOpenId: string | null | undefined;
  // A collection asked for from its pile's menu, to open with its fields showing.
  let editNext: string | null = null;
  $effect(() => {
    const id = openId;
    if (prevOpenId !== undefined && id !== prevOpenId) {
      sortChoice = null;
      editing = false;
      if (newDesign.on) {
        query = '';
        kind = 'all';
      }
      asking = null;
      showing = null;
      adding = false;
      loadedCount = PAGE_SIZE;
      librarySelection.end();
    }
    if (id && id === editNext) startEdit();
    editNext = null;
    prevOpenId = id;
  });

  // --- Select mode (bulk add to / remove from a collection) ---
  // Selecting is for saves, and not all of a shared collection's pieces are.
  let canSelect = $derived(librarySelection.available && !sharedUri && !findingToRead);
  let selecting = $derived(librarySelection.active);

  // The piles have no kinds, sort or selection: one from a narrower window, where
  // the Shelf has them, would have no way out.
  $effect(() => {
    if (!front) return;
    kind = 'all';
    sortChoice = null;
    untrack(() => librarySelection.end());
  });

  // Leaving the Shelf ends the selection, so the Queue doesn't open in it.
  $effect(() => () => librarySelection.end());

  /** `id`: a collection's, or a shared one's at-uri. */
  function selectCollection(id: string | null, replaceState = false) {
    const url = new URL(page.url);
    url.searchParams.delete('read');
    url.searchParams.delete('show');
    // One-shot params: already acted on, and carried into the next URL they'd act again.
    url.searchParams.delete('spaces');
    url.searchParams.delete('share');
    url.searchParams.delete('shared');
    if (id?.startsWith('at://')) {
      url.searchParams.set('shared', id);
      url.searchParams.delete('collection');
    } else if (id) url.searchParams.set('collection', id);
    else url.searchParams.delete('collection');
    return goto(`${url.pathname}${url.search}`, {
      keepFocus: true,
      noScroll: true,
      replaceState,
    });
  }

  // A pile spreads into its page, and gathers again on the way back: the covers
  // on the pile are the same ones in the page.
  let moving = $state<string | null>(null);
  let movingCovers = $derived.by(() => {
    if (!moving) return new Set<string>();
    const items =
      moving === EVERYTHING
        ? shelfStore.items
        : moving === KEPT
          ? shelfStore.kept
          : moving.startsWith('at://')
            ? sharedPieces(roomsStore.find(moving)?.items ?? [])
            : shelfStore.itemsIn(moving);
    return new Set(pileCovers(items).map(pieceKey));
  });

  let frontTop = 0;

  async function turnTo(id: string | null) {
    const pile = id ?? openId;
    if (front) frontTop = query.trim() ? 0 : appScrollTop();
    const turn = async () => {
      await selectCollection(id);
      // The shell starts each page at its top; the piles are where they were left.
      if (!id) appScrollTo({ top: frontTop });
      await tick();
      // What had the focus is gone, so it goes to what's here now.
      if (document.activeElement !== document.body) return;
      const piles = [...document.querySelectorAll<HTMLElement>('.shelf-body .pile')];
      const next = id
        ? document.querySelector<HTMLElement>('.shelf-body h1')
        : piles.find((el) => el.getAttribute('href')?.endsWith(`=${encodeURIComponent(pile!)}`));
      next?.focus({ preventScroll: true });
    };
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // From what a search found, there's no pile on the page to open.
    if (!document.startViewTransition || still || !pile || query.trim() || view === 'list') {
      await turn();
    } else {
      moving = pile;
      await tick();
      const transition = document.startViewTransition(turn);
      // Another one starting first cuts this one short.
      transition.ready.catch(() => {});
      await transition.finished.catch(() => {});
      if (moving === pile) moving = null;
    }
  }

  function entryFor(save: SavedItem): ShelfEntry {
    const activity = itemLabelsStore.getReadActivity(savedItemLabelKeys(save));
    return {
      save,
      lastActivityAt: activity?.lastActivityAt ?? 0,
      progress: progressFraction(activity?.progress),
      connectedAt: savedConnectionsStore.latestAt(save.rkey),
    };
  }

  let baseSaves = $derived(
    collection ? shelfStore.itemsIn(collection.id) : keptOpen ? shelfStore.kept : shelfStore.items
  );
  // The same page twice (an upload has none) is one piece in a shared collection.
  let roomItems = $derived(new Map((room?.items ?? []).map((i) => [i.urlNormalized, i])));
  const roomItemFor = (save: SavedItem) => roomItems.get(urlKey(save.url ?? '') ?? '');
  function sharedEntry(item: RoomItem): ShelfEntry {
    const save = savesStore.getByUrl(item.url);
    return { ...(save ? entryFor(save) : unsavedEntry(item)), shared: item };
  }
  const unsavedEntry = (item: RoomItem): ShelfEntry => ({
    save: pieceAsSave(item),
    lastActivityAt: 0,
    progress: null,
  });
  let allEntries = $derived.by((): ShelfEntry[] => {
    if (findingToRead) return [];
    if (sharedUri) {
      const all = eachOnce((room?.items ?? []).map(sharedEntry), (e) => pieceKey(e.save));
      // Still to read first, then in the order it was built.
      const sorted = sortRoomItems(
        all.map((entry) => ({
          entry,
          readByMe: isEntryDone(entry),
          addedAt: entry.shared!.addedAt,
        }))
      );
      return sorted.map(({ entry }) => entry);
    }
    const own = baseSaves.map(entryFor);
    if (!ownUri || !room) return own;
    // Theirs, in their order, then what others added.
    const has = new Set(baseSaves.map((save) => urlKey(save.url ?? '')));
    const added = room.items.filter(
      (i) => i.addedBy && i.addedBy !== auth.user?.did && !has.has(i.urlNormalized)
    );
    return eachOnce(
      [
        ...own.map((entry) => ({ ...entry, shared: roomItemFor(entry.save) })),
        ...sortRoomItems(added).map(sharedEntry),
      ],
      (e) => pieceKey(e.save)
    );
  });
  function isEntryDone(entry: ShelfEntry): boolean {
    return entry.save.rkey ? shelfStore.isDone(entry.save) : Boolean(entry.shared?.readByMe);
  }
  const isBorrowed = (entry: ShelfEntry) =>
    !collection || !shelfStore.collectionIdsFor(entry.save).includes(collection.id);
  let ownCount = $derived(collection ? baseSaves.length : 0);
  let nextToRead = $derived(allEntries.filter((e) => e.shared && !isEntryDone(e)));
  let found = $derived(filterShelf(allEntries, kind, query));
  let finished = $derived(new Set(found.filter(isEntryDone)));
  let counts = $derived<Record<Show, number>>({
    all: found.length,
    queue: found.length - finished.size,
    done: finished.size,
  });
  let shown = $derived.by(() => {
    if (show === 'all') return found;
    if (show === 'queue') return found.filter((e) => !finished.has(e));
    // Finishing one counts as reading it, so the last one done is first.
    return [...finished].map((e) => ({
      ...e,
      lastActivityAt: Math.max(e.lastActivityAt, e.save.rkey ? shelfStore.doneAt(e.save) : 0),
    }));
  });
  let entries = $derived(sortShelf(shown, sort));
  let entrySaves = $derived(entries.map((e) => e.save).filter((save) => save.rkey));
  let filtering = $derived(kind !== 'all' || show !== 'all' || query.trim().length > 0);
  let inProgress = $derived(
    isEverything && !filtering
      ? continueReading(allEntries.filter((e) => !shelfStore.isDone(e.save)))
      : []
  );
  let foundCollections = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!front || !q) return [];
    return [
      ...shelfStore.collections.map((c) => ({
        id: c.id,
        name: c.name,
        count: shelfStore.itemsIn(c.id).length,
      })),
      ...others.map((r) => ({ id: r.subject, name: r.name ?? '', count: r.items.length })),
    ].filter((c) => c.name.toLowerCase().includes(q));
  });

  // Continue reading as a Home-style lane: one swipeable row of tiles instead of a
  // stack of full-width cards pushing the Shelf itself below the fold on a phone.
  // A book or PDF is credited to its author; an article to its site.
  const WORDS_PER_MIN = 200;
  let inProgressByKey = $derived(new Map(inProgress.map((e) => [e.save.rkey, e])));
  let continueItems = $derived(
    inProgress.map((entry): LaneCardVM => {
      const save = entry.save;
      const isArticle = shelfKind(save) === 'article';
      const fraction = entry.progress ?? 0;
      const totalMin = save.wordCount
        ? Math.max(1, Math.round(save.wordCount / WORDS_PER_MIN))
        : null;
      return {
        key: save.rkey,
        title: shelfTitle(save),
        domain: shelfByline(save),
        image: savedCoverUrl(save),
        faviconUrl: isArticle && save.url ? getFaviconUrl(save.url) : '',
        metaLabel: totalMin
          ? formatTimeLeft(totalMin, fraction)
          : `${Math.round(fraction * 100)}% read`,
        progress: fraction,
        opening: laneOpening(save.description, shelfTitle(save)),
      };
    })
  );

  // New connections: saves that other
  // people drew Semble connections off since the reader last looked, newest
  // first, each with who connected it to what. Semble's notification feed,
  // grouped by the thing it's about. A save leaves the lane once the reader
  // marks its connections seen.
  let connectedSaves = $derived.by(() => {
    if (!isEverything || filtering) return [];
    return savedConnectionsStore.unseenFor(savesStore.articles);
  });

  // Updates on what you're watching: saves the reader switched Watch on, with
  // new mentions or citations since they last looked.
  let watchedSaves = $derived.by(() => {
    if (!isEverything || filtering) return [];
    return savedWatchesStore.unseenFor(savesStore.articles);
  });

  let loadedCount = $state(PAGE_SIZE);
  let displayed = $derived(entries.slice(0, loadedCount));

  function highlightCount(save: SavedItem): number {
    return itemLabelsStore.getHighlights(savedItemLabelKeys(save)[0] ?? save.rkey).length;
  }

  // --- Reader ---
  const reader = useReaderStack();
  let readerItem = $derived(reader.readerItem);

  function displayItemFor(save: SavedItem): FeedDisplayItem {
    return { type: 'saved', item: save, key: save.uri || save.itemGuid || save.rkey };
  }

  function open(save: SavedItem) {
    reader.openReader(displayItemFor(save));
  }

  // --- A piece read in a shared collection ---
  let sharedName = $derived(collection?.name ?? room?.name ?? 'Untitled');
  // Someone else's counts whoever reads it. On their own, only once they show they read it.
  let counted = $derived(!!room && (Boolean(sharedUri) || common.shown));
  let opening = $state<string | null>(null);
  // Which piece each open page is of: one that's a save opens under the save's own key.
  let openPieces = $state<Record<string, string>>({});

  /** `instead`: in place of the open page of that key. */
  async function openShared(item: RoomItem, instead?: string) {
    if (opening) return;
    opening = item.url;
    const from = room?.uri;
    try {
      const opened = await roomArticleForReader(item);
      // They've gone elsewhere meanwhile.
      if (from !== room?.uri || (instead && !reader.readerItem)) return;
      openPieces[opened.key] = item.urlNormalized;
      if (instead) reader.replaceReader(opened, instead);
      else reader.openReader(opened);
    } finally {
      opening = null;
    }
  }

  function openEntry(entry: ShelfEntry) {
    // Their own copy is here, so there's nothing to wait for.
    if (entry.shared && isBorrowed(entry)) return void openShared(entry.shared);
    if (entry.shared) openPieces[displayItemFor(entry.save).key] = entry.shared.urlNormalized;
    open(entry.save);
  }

  function finishPiece(item: RoomItem, save: SavedItem | undefined) {
    const count = counted ? (piece: RoomItem) => void common.markRead(piece) : undefined;
    finishShared(item, sharedName, save, count);
  }

  function setEntryDone(entry: ShelfEntry, done: boolean) {
    if (entry.shared && done) finishPiece(entry.shared, entry.save.rkey ? entry.save : undefined);
    else setDone(displayItemFor(entry.save), done, { fly: false });
  }

  usePieceKeys({
    page: () => openId,
    acts: () => !selecting,
    finish: (key) => {
      const entry = entries.find((e) => savedItemDisplayKey(e.save) === key);
      if (!entry) return;
      const done = isEntryDone(entry);
      // What isn't theirs is only counted, and that stands.
      if (entry.save.rkey || (counted && !done)) setEntryDone(entry, !done);
    },
  });

  /** What the reader is told of a piece of the open shared collection. */
  function readingShared(item: FeedDisplayItem) {
    const piece = roomItems.get(openPieces[item.key] ?? '');
    if (!piece) return undefined;
    const save =
      item.type === 'saved' && item.item.rkey ? item.item : savesStore.getByUrl(piece.url);
    const at = allEntries.findIndex((e) => e.shared?.urlNormalized === piece.urlNormalized);
    const next =
      allEntries.slice(at + 1).find((e) => nextToRead.includes(e)) ??
      nextToRead.find((e) => e.shared?.urlNormalized !== piece.urlNormalized);
    const done = save ? shelfStore.isDone(save) : piece.readByMe;
    return {
      piece,
      save,
      done,
      shared: {
        name: sharedName,
        readCount: piece.readCount,
        counts: counted,
        done: done || piece.readByMe,
        next: next && {
          title: shelfTitle(next.save),
          onclick: () => void openShared(next.shared!, item.key),
        },
      },
    };
  }

  /** Who added it, when that isn't always the same one, and how many have read it. */
  let severalAdd = $derived(new Set(room?.items.map((i) => i.addedBy)).size > 1);
  function pieceNote(entry: ShelfEntry): string | null {
    const item = entry.shared;
    if (!room) return null;
    if (!item) {
      return ownUri && entry.save.source === 'upload' ? 'Only you see this one' : null;
    }
    const by =
      !severalAdd || !item.addedBy
        ? null
        : item.addedBy === auth.user?.did
          ? 'you'
          : nameOf(common.people.get(item.addedBy));
    return (
      [by && `Added by ${by}`, readCountLabel(item.readCount)].filter(Boolean).join(' · ') || null
    );
  }

  // Same as the Queue and Home: Done toggles, and closes the reader.
  function handleReaderArchive(item: FeedDisplayItem) {
    toggleDone(item);
    reader.closeItem(item);
  }

  async function deleteSave(save: SavedItem) {
    if (
      !(await deletesCanBeUndone()) &&
      !confirm(`Delete “${shelfTitle(save)}”?\n\nThis can't be undone.`)
    )
      return;
    await deleteSavesWithUndo([save.rkey]);
  }

  function handleReaderRemove(item: FeedDisplayItem) {
    if (item.type !== 'saved') return;
    const rkey = item.item.rkey;
    reader.closeItem(item);
    void deleteSavesWithUndo([rkey]);
  }

  // --- Collections ---
  let editing = $state(false);
  let editName = $state('');
  let editDescription = $state('');

  function startEdit() {
    if (!collection) return;
    editName = collection.name;
    editDescription = collection.description ?? '';
    editing = true;
  }

  async function submitEdit(e: SubmitEvent) {
    e.preventDefault();
    if (!collection) return;
    const ok = await shelfStore.update(collection.id, {
      name: editName,
      description: editDescription,
    });
    if (ok) editing = false;
  }

  async function deleteCollection(gone: ShelfCollection | undefined) {
    if (!gone) return;
    // Shared: say the other side keeps its copy, so no one goes looking.
    const kept = gone.link
      ? gone.link.provider === 'bookmarks'
        ? ' Your bookmarks stay public.'
        : ` The collection on ${shelfLinkLabel(gone.link)} stays public.`
      : '';
    const ok = confirm(`Delete the collection “${gone.name}”?\n\nIts items stay saved.${kept}`);
    if (!ok) return;
    if (collectionId === gone.id) void selectCollection(null, true);
    if ((await shelfStore.remove(gone.id)) && gone.link) await leaveQuietly(gone.link.uri);
  }

  /** What can be done to a collection, on its pile or on its page. */
  function collectionMenu(c: ShelfCollection): Parameters<typeof PopoverMenu>[1]['items'] {
    const disabled = !shelfStore.canWrite;
    return [
      {
        label: 'Edit',
        icon: 'edit',
        disabled,
        onclick: () => {
          if (collectionId === c.id) return startEdit();
          editNext = c.id;
          void turnTo(c.id);
        },
      },
      {
        label: c.pinned ? 'Unpin' : 'Pin to the front',
        icon: 'pin',
        disabled,
        onclick: () => void shelfStore.setPinned(c.id, !c.pinned),
      },
      {
        label: c.link ? 'Who can see it' : 'Share',
        icon: c.link ? 'globe' : 'users',
        disabled,
        onclick: () => ask(c.id, c.link ? null : 'anyone'),
      },
      {
        label: 'Delete collection',
        icon: 'trash',
        variant: 'danger' as const,
        disabled,
        onclick: () => void deleteCollection(c),
      },
    ];
  }

  /** And to one of someone else's on their Shelf. */
  function sharedMenu({
    subject,
    info,
    shown,
  }: JoinedRoom): Parameters<typeof PopoverMenu>[1]['items'] {
    return [
      pinItem(subject),
      copyItem(subject),
      showItem(
        shown,
        { adds: false, onShow: () => showReading(info) },
        () => void hideReading(subject, true)
      ),
      {
        label: 'Take off my Shelf',
        icon: 'log-out',
        disabled: !shelfStore.canWrite,
        onclick: () => void takeOffShelf(subject),
      },
    ];
  }

  function pinItem(uri: string) {
    const { pinned } = shelfStore.placeOf(uri);
    return {
      label: pinned ? 'Unpin' : 'Pin to the front',
      icon: 'pin',
      disabled: !shelfStore.canWrite,
      onclick: () => void shelfStore.setSharedPinned(uri, !pinned),
    };
  }

  const copyItem = (uri: string) => ({
    label: 'Copy link',
    icon: 'link',
    onclick: () => void copySharedLink(uri),
  });

  // --- Showing they read one, which anyone can see ---
  let showing = $state.raw<{ adds: boolean; onShow: () => Promise<boolean> } | null>(null);
  const showItem = (shown: boolean, ask: NonNullable<typeof showing>, hide: () => void) => ({
    label: shown ? 'Stop showing you’re reading' : 'Show you’re reading',
    icon: 'users',
    disabled: !shelfStore.canWrite,
    onclick: () => (shown ? hide() : (showing = ask)),
  });

  // The box to add an article to the open one.
  let adding = $state(false);

  /** What can be done with the open collection's public side. */
  let publicMenu = $derived.by((): Parameters<typeof PopoverMenu>[1]['items'] => {
    if (!room) return [];
    const { uri } = room;
    const add = { label: 'Add an article', icon: 'plus', onclick: () => (adding = true) };
    return [
      ...(room.canAdd && (collection || uri === everythingUri) ? [add] : []),
      copyItem(uri),
      ...(sharedUri && common.link
        ? [
            {
              label: `Open on ${common.link.provider}`,
              icon: 'external-link',
              onclick: () => void window.open(common.link!.url, '_blank', 'noopener'),
            },
          ]
        : []),
      ...(common.shownKnown
        ? [
            showItem(
              common.shown,
              { adds: !collection && !common.onShelf, onShow: common.show },
              () => void common.hide()
            ),
          ]
        : []),
    ];
  });

  let pageMenu = $derived.by(() => {
    const select = {
      label: 'Select',
      icon: 'check',
      onclick: () => librarySelection.start(),
    };
    return [
      ...(canSelect && allEntries.length > 0 ? [select] : []),
      ...publicMenu,
      ...(collection ? collectionMenu(collection) : []),
      ...(sharedUri && common.onShelf
        ? [
            pinItem(sharedUri),
            {
              label: 'Take off my Shelf',
              icon: 'log-out',
              disabled: !shelfStore.canWrite,
              onclick: () => void common.takeOff(),
            },
          ]
        : []),
    ];
  });

  // --- Who can see it (WhoCanSee) ---
  // A collection's id, or Everything; and `start`, as the dialog has it.
  let asking = $state<{ id: string; start: string | null } | null>(null);
  let askedOf = $derived(
    asking && asking.id !== EVERYTHING ? shelfStore.find(asking.id) : undefined
  );
  function ask(id: string, start: string | null = null) {
    asking = { id, start };
  }

  // Asked from elsewhere (whoCanSeePath), or back from allowing Skyreader to write there.
  $effect(() => {
    const start = page.url.searchParams.get('share');
    const id = page.url.searchParams.get('collection');
    if (start === null || !id || (id !== EVERYTHING && !collection)) return;
    // Once the address is tidied: a dialog closes when the page moves.
    void selectCollection(id, true).then(() => ask(id, start || null));
  });

  // Everything's, or the open collection's.
  let seen = $derived(collection || isEverything ? whoCanSee(collection ?? null) : null);
  let everythingUri = $derived(
    saveBackingStore.backing && 'collectionUri' in saveBackingStore.backing
      ? saveBackingStore.backing.collectionUri
      : null
  );

  async function shareSome() {
    asking = null;
    if (hasPiles) await turnTo(null);
    toastStore.update(
      toastStore.add('', 'shelf'),
      'success',
      shelfStore.collections.length > 0
        ? 'Open a collection, and choose Share'
        : 'Make a collection, and choose Share'
    );
  }

  // One they keep in another app, as a new collection here.
  let bringing = $state(false);

  // Opening a linked collection brings in what changed over there (the server
  // gates it to once a minute). Keyed on the id so it runs once per visit.
  let syncedOnOpen: string | null = null;
  $effect(() => {
    const id = collection?.link ? collection.id : null;
    if (id && id !== syncedOnOpen) {
      syncedOnOpen = id;
      void shelfStore.sync(id);
    } else if (!id) {
      syncedOnOpen = null;
    }
  });

  // A link to a collection that's gone (deleted on another device) drops back
  // to the whole Shelf once collections have loaded.
  $effect(() => {
    if (unknown && !shelfStore.loading && shelfStore.collections.length) {
      void selectCollection(null, true);
    }
  });

  $effect(() => {
    void shelfStore.load();
    if (auth.user && syncStore.isOnline) untrack(() => void saveBackingStore.load());
    // Once: a load that fails would ask again as soon as it's over, for ever.
    if (auth.user) untrack(() => void roomsStore.load());
    void savedConnectionsStore.load();
    void savedWatchesStore.load();
  });

  // --- Mobile chrome, matching the other top-level pages ---
  const scrollDirection = useScrollDirection();
  let feedSwitcherOpen = $state(false);
  let notifSheetOpen = $state(false);

  function handleCreateChannel(type: 'feed' | 'saved' = 'feed') {
    feedSwitcherOpen = false;
    sidebarStore.openChannelModal(null, type);
  }

  function handleEditChannel(id: number) {
    feedSwitcherOpen = false;
    sidebarStore.openChannelModal(id);
  }

  const KIND_OPTIONS: { value: ShelfKindFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'book', label: 'Books' },
    { value: 'pdf', label: 'PDFs' },
    { value: 'article', label: 'Articles' },
  ];

  let sortOptions = $derived<{ value: ShelfSort; label: string }[]>([
    ...(collection || sharedUri
      ? [{ value: 'collection' as const, label: 'Collection order' }]
      : []),
    { value: 'activity', label: 'Recently read' },
    { value: 'connected', label: 'Recently connected' },
    { value: 'saved', label: 'Recently saved' },
    { value: 'title', label: 'Title' },
    { value: 'author', label: 'Author' },
  ]);
  // The new design's one menu for both.
  let sortMenu = $derived([
    ...sortOptions.map((option) => ({
      label: option.label,
      section: 'Sort',
      active: sort === option.value,
      onclick: () => (sortChoice = option.value),
    })),
    ...KIND_OPTIONS.map((option) => ({
      label: option.label,
      section: 'Show',
      active: kind === option.value,
      onclick: () => (kind = option.value),
    })),
  ]);
  let sortLabel = $derived(
    [
      kind === 'all' ? '' : KIND_OPTIONS.find((o) => o.value === kind)!.label,
      sortOptions.find((o) => o.value === sort)?.label,
    ]
      .filter(Boolean)
      .join(' · ')
  );
</script>

<!-- Who can see it, beside its name, and the way to change that. -->
{#snippet chip(id: string)}
  {#if seen}
    <button
      class="seen"
      class:open={seen.open}
      aria-haspopup="dialog"
      aria-label="Who can see it: {seen.label}"
      onclick={() => ask(id)}
      disabled={!shelfStore.canWrite}
    >
      <Icon name={seen.open ? 'globe' : 'lock'} size={14} />
      {seen.label}
    </button>
  {/if}
{/snippet}

<!-- The old design's, which has no bar to hold it. -->
{#snippet headMenu(name: string)}
  {#if !newDesign.on && pageMenu.length > 0}
    <PopoverMenu items={pageMenu.filter((i) => i.label !== 'Select')} label="More for {name}" />
  {/if}
{/snippet}

{#snippet share(id: string)}
  <button class="text-btn" onclick={() => ask(id, 'anyone')} disabled={!shelfStore.canWrite}>
    <Icon name="users" size={14} />
    Share
  </button>
{/snippet}

{#snippet everythingTitle()}
  <div class="collection-title-row">
    {#if hasPiles}
      <h1 class="collection-title" tabindex="-1">Everything</h1>
    {:else}
      <h2 class="collection-title">Everything</h2>
    {/if}
    {@render chip(EVERYTHING)}
    {#if everythingUri}
      <button class="text-btn" onclick={() => void copySharedLink(everythingUri)}>
        <Icon name="link" size={14} />
        Copy link
      </button>
    {:else if seen}
      {@render share(EVERYTHING)}
    {/if}
  </div>
{/snippet}

{#snippet find(where: string)}
  <label class="find">
    <Icon name="search" size={15} />
    <input type="search" placeholder={where} aria-label={where} bind:value={query} />
  </label>
{/snippet}

<!-- The new design's one row: where you are, and what changes how it's shown. -->
{#snippet bar()}
  <div class="bar">
    {#if front}
      <h1>Shelf</h1>
      <ShelfSwitch side="collections" />
      <!-- A phone has Search in reach instead. What a wider window looked for stays
           until it's cleared. -->
      {#if !mobileStore.isMobile || query}
        {@render find('Find on your Shelf')}
      {/if}
    {:else}
      {#if hasPiles}
        <a
          class="up"
          href="/shelf"
          onclick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            void turnTo(null);
          }}
        >
          <Icon name="chevron-left" size={16} />
          Shelf
        </a>
      {:else}
        <h1>Shelf</h1>
        <ShelfSwitch side="collections" />
      {/if}
      <div class="tools">
        {#if allEntries.length > 0 && !waiting}
          {@render find('Title or author')}
          <PopoverMenu items={sortMenu} label="Sort and show: {sortLabel}">
            {#snippet trigger()}
              <span class="sort-trigger">{sortLabel}<Icon name="chevron-down" size={14} /></span>
            {/snippet}
          </PopoverMenu>
          <ViewSwitch
            label="Layout"
            options={[
              { value: 'grid', name: 'Covers', icon: 'grid' },
              { value: 'list', name: 'List', icon: 'list' },
            ]}
            value={view}
            onchange={setView}
          />
        {/if}
        {#if selecting}
          <button class="select-btn" onclick={() => librarySelection.end()}>Cancel</button>
        {:else if pageMenu.length > 0}
          <PopoverMenu
            items={pageMenu}
            label="More for {collection?.name ??
              othersRoom?.name ??
              (keptOpen ? 'Kept' : 'Everything')}"
          />
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet aboutKept()}
  <p class="collection-desc about">
    What you put on your Shelf by hand. Everything you save is on it now, so these are here until
    you add them to a collection, or take them out of Kept.
  </p>
{/snippet}

{#snippet shows()}
  <div class="shows" role="group" aria-label="Show">
    {#each SHOWS as option (option.value)}
      <button aria-pressed={show === option.value} onclick={() => setShow(option.value)}>
        {option.label}
        <span>{counts[option.value].toLocaleString()}</span>
      </button>
    {/each}
  </div>
{/snippet}

{#snippet select()}
  {#if canSelect && allEntries.length > 0}
    <button
      class="select-btn"
      aria-pressed={selecting}
      onclick={() => (selecting ? librarySelection.end() : librarySelection.start())}
      >{selecting ? 'Cancel' : 'Select'}</button
    >
  {/if}
{/snippet}

<div class="shelf-page" class:lies-on-ground={newDesign.on}>
  {#if !newDesign.on}
    <header class="shelf-header" use:shellToolbar>
      <div class="header-inner">
        <NavigationDropdown currentTitle="Shelf" />
        <div class="view-toggle" role="group" aria-label="Layout">
          <button
            class="icon-btn"
            class:active={view === 'grid'}
            aria-pressed={view === 'grid'}
            aria-label="Covers"
            onclick={() => setView('grid')}
          >
            <Icon name="grid" size={16} />
          </button>
          <button
            class="icon-btn"
            class:active={view === 'list'}
            aria-pressed={view === 'list'}
            aria-label="List"
            onclick={() => setView('list')}
          >
            <Icon name="list" size={16} />
          </button>
        </div>
      </div>
    </header>
  {/if}

  <div class="shelf-body" class:selecting>
    <!-- Select sits where the Queue's does: on the Library switch's row. -->
    {#if newDesign.on}
      {@render bar()}
    {:else}
      <div class="library-intro-row">
        <LibraryIntro mode="shelf" />
        {@render select()}
      </div>
    {/if}

    {#if !newDesign.on}
      <ShelfCollectionNav
        collectionId={openId}
        onSelect={selectCollection}
        onImport={() => (bringing = true)}
      />
    {/if}

    {#if !newDesign.on}
      {#if !openId}
        <div class="everything-head">
          {@render everythingTitle()}
          <EverythingPublic />
        </div>
      {/if}
    {:else if (isEverything || keptOpen) && !waiting}
      <div class="everything-head">
        {#if keptOpen}
          {#if hasPiles}<h1 tabindex="-1">Kept</h1>{/if}
          {@render aboutKept()}
        {:else}
          {@render everythingTitle()}
          <EverythingPublic />
        {/if}
        {#if !hasPiles}
          <NewCollection
            onCreated={selectCollection}
            onImport={() => (bringing = true)}
            onReadAlong={() => selectCollection(READ_ALONG)}
          />
        {/if}
      </div>
    {/if}

    {#if keptOpen && !newDesign.on}<div class="about-kept">{@render aboutKept()}</div>{/if}

    {#if findingToRead && !waiting}
      <ReadAlong onOpen={(uri) => selectCollection(uri)} />
    {/if}

    {#if othersRoom}
      <section class="collection-head">
        <div class="collection-title-row">
          <h1 class="collection-title" tabindex="-1">{othersRoom.name ?? 'Untitled'}</h1>
          {@render headMenu(othersRoom.name ?? 'Untitled')}
        </div>
        {#if othersRoom.description}
          <p class="collection-desc">{othersRoom.description}</p>
        {/if}
        <SharedHead
          {common}
          room={othersRoom}
          own={sharedUri === everythingUri}
          bind:adding
          onAdded={common.noteAdded}
        />
      </section>
    {/if}

    {#if collection}
      <section class="collection-head">
        {#if editing}
          <form class="edit-form" onsubmit={submitEdit}>
            <input
              class="edit-name"
              type="text"
              maxlength="100"
              bind:value={editName}
              aria-label="Collection name"
            />
            <textarea
              class="edit-desc"
              rows="2"
              maxlength="1000"
              placeholder="What's this collection for? (optional)"
              bind:value={editDescription}
              aria-label="Description"></textarea>
            <div class="edit-actions">
              <button
                type="button"
                class="text-btn danger"
                onclick={() => deleteCollection(collection)}
              >
                Delete collection
              </button>
              <span class="spacer"></span>
              <button type="button" class="text-btn" onclick={() => (editing = false)}>
                Cancel
              </button>
              <button type="submit" class="primary-btn" disabled={!editName.trim()}>Save</button>
            </div>
          </form>
        {:else}
          <div class="collection-title-row">
            <h1 class="collection-title" tabindex="-1">{collection.name}</h1>
            {@render chip(collection.id)}
            {#if !collection.link}{@render share(collection.id)}{/if}
            {#if ownUri}
              {@render headMenu(collection.name)}
            {:else if !newDesign.on}
              <button
                class="text-btn"
                onclick={startEdit}
                disabled={!shelfStore.canWrite}
                aria-label="Edit collection"
              >
                <Icon name="edit" size={14} />
                Edit
              </button>
            {/if}
          </div>
          {#if collection.description}
            <p class="collection-desc">{collection.description}</p>
          {/if}
          {#if ownUri && room}
            <SharedHead
              {common}
              {room}
              own
              bind:adding
              urls={baseSaves.flatMap((save) => (save.url ? [save.url] : []))}
              onAdded={(item) => {
                common.noteAdded(item);
                // It's theirs, so it comes onto their Shelf as a save too.
                void shelfStore.sync(collection.id, { force: true });
              }}
            />
          {/if}
          <!-- Only what they'd want to know now; the rest is behind the Anyone button. -->
          {#if collection.link && shelfStore.isSyncing(collection.id)}
            <p class="collection-link">Syncing…</p>
          {:else if collection.link && shelfStore.pendingIn(collection.id) > 0}
            <p class="collection-link">
              {shelfStore.pendingIn(collection.id)}
              {collection.link.provider === 'bookmarks'
                ? 'not bookmarked'
                : `not on ${shelfLinkLabel(collection.link)}`} yet.
            </p>
          {/if}
        {/if}
      </section>
    {/if}
    {#if asking && (askedOf || asking.id === EVERYTHING)}
      {#key asking}
        <WhoCanSee
          collection={askedOf ?? null}
          start={asking.start}
          open={room && room.uri === askedOf?.link?.uri ? room.open : undefined}
          onclose={() => (asking = null)}
          onPublic={() => {
            const id = asking?.id;
            asking = null;
            if (id && id !== EVERYTHING && id !== collectionId) void turnTo(id);
          }}
          onEverything={() => ask(EVERYTHING)}
          onSome={shareSome}
        />
      {/key}
    {/if}
    {#if showing}
      <ShowReading {...showing} onclose={() => (showing = null)} />
    {/if}
    {#if bringing}
      <BringIn
        onclose={() => (bringing = false)}
        onBrought={(id) => {
          bringing = false;
          // Bringing it in just synced it; opening it needn't ask again.
          syncedOnOpen = id;
          selectCollection(id);
        }}
      />
    {/if}

    <!-- The lanes step aside in select mode: a tap there would open, not select. -->
    {#if continueItems.length > 0 && !selecting && !newDesign.on}
      <HomeLane
        title="Continue reading"
        icon="clock"
        items={continueItems}
        onOpen={(vm) => {
          const entry = inProgressByKey.get(vm.key);
          if (entry) open(entry.save);
        }}
        onHover={(vm) => void savesStore.prefetchContent(vm.key)}
      />
    {/if}

    {#if connectedSaves.length > 0 && !selecting && !newDesign.on}
      <NewConnections
        entries={connectedSaves}
        onOpen={open}
        onHover={(save) => void savesStore.prefetchContent(save.rkey)}
        onMarkSeen={(save) => savedConnectionsStore.markSeen(save.rkey)}
        onClearAll={() => savedConnectionsStore.markAllSeen()}
      />
    {/if}

    {#if watchedSaves.length > 0 && !selecting && !newDesign.on}
      <WatchedUpdates
        entries={watchedSaves}
        onOpen={open}
        onHover={(save) => void savesStore.prefetchContent(save.rkey)}
        onMarkSeen={(save) => savedWatchesStore.markSeen(save.rkey)}
        onClearAll={() => savedWatchesStore.markAllSeen()}
      />
    {/if}

    {#if allEntries.length > 0 && !newDesign.on}
      <div class="controls-wrap">
        <div class="controls">
          <input
            class="search"
            type="search"
            placeholder="Title or author"
            bind:value={query}
            aria-label="Filter the Shelf"
          />
          <div class="kinds" role="group" aria-label="Kind">
            {#each KIND_OPTIONS as option (option.value)}
              <button
                class="kind-btn"
                class:active={kind === option.value}
                aria-pressed={kind === option.value}
                onclick={() => (kind = option.value)}>{option.label}</button
              >
            {/each}
          </div>
          <select
            class="sort"
            aria-label="Sort"
            value={sort}
            onchange={(e) => (sortChoice = e.currentTarget.value as ShelfSort)}
          >
            {#each sortOptions as option (option.value)}
              <option value={option.value}>{option.label}</option>
            {/each}
          </select>
        </div>
      </div>
    {/if}

    {#if allEntries.length > 0 && !front && !waiting}
      {@render shows()}
    {/if}

    {#if foundCollections.length > 0}
      <h2 class="section-label">Collections</h2>
      <div class="found">
        {#each foundCollections as c (c.id)}
          <button data-step="" onclick={() => turnTo(c.id)}>
            {c.name} <span>{c.count}</span>
          </button>
        {/each}
      </div>
      {#if entries.length > 0}<h2 class="section-label">Pieces</h2>{/if}
    {/if}

    {#if waiting}
      <!-- A moment, while its collections are read. -->
    {:else if front && !filtering}
      <ShelfPiles
        {moving}
        menu={collectionMenu}
        {sharedMenu}
        onOpen={turnTo}
        onImport={() => (bringing = true)}
        onReadAlong={() => void turnTo(READ_ALONG)}
      />
    {:else if findingToRead}
      <!-- Its own page, above. -->
    {:else if sharedUri && !room}
      <EmptyState
        title="Couldn't open this collection"
        description="It may have been deleted, or the app it's kept on isn't answering. Try again later."
      />
    {:else if entries.length === 0 && foundCollections.length > 0}
      <!-- What was looked for is a collection. -->
    {:else if entries.length === 0}
      {#if filtering}
        {#if query.trim() || kind !== 'all'}
          <EmptyState title="Nothing matches" description="Try another word, or show every kind." />
        {:else if show === 'done'}
          <EmptyState
            title="Nothing done yet"
            description="Choose Done when you've read something. It stays here, out of your Queue."
          />
        {:else}
          <EmptyState
            title="Nothing left to read"
            description="You're done with everything here."
          />
        {/if}
      {:else if sharedUri}
        <EmptyState
          title="Nothing here yet"
          description={room?.canAdd ? 'Be the first to add something.' : 'Come back later.'}
        />
      {:else if collection}
        <EmptyState
          title="This collection is empty"
          description="Add to it from any item's ⋯ menu, here or in your Queue."
        />
      {:else if keptOpen}
        <EmptyState
          title="Nothing kept here"
          description="Everything you save is still on your Shelf."
        />
      {:else}
        <EmptyState
          title="Your Shelf is empty"
          description="Everything you save is here, before you read it and after."
        />
      {/if}
    {:else}
      {#if !newDesign.on && !collection && !selecting && (inProgress.length > 0 || connectedSaves.length > 0)}
        <h2 class="section-label">Everything</h2>
      {/if}
      <div class={view === 'grid' ? 'grid' : 'list'}>
        {#each displayed as entry, index (pieceKey(entry.save))}
          {@const borrowed = Boolean(entry.shared) && isBorrowed(entry)}
          <ShelfItem
            {entry}
            {view}
            highlightCount={highlightCount(entry.save)}
            transitionName={movingCovers.has(pieceKey(entry.save)) && !front
              ? coverName(pieceKey(entry.save))
              : undefined}
            collectionId={borrowed ? null : (collection?.id ?? null)}
            reorderable={!borrowed && sort === 'collection' && !filtering}
            isFirst={index === 0}
            isLast={index === (collection ? ownCount : entries.length) - 1}
            onOpen={() => openEntry(entry)}
            inKept={keptOpen}
            onSetDone={entry.save.rkey || counted ? (done) => setEntryDone(entry, done) : undefined}
            note={pieceNote(entry)}
            opening={opening !== null && opening === entry.shared?.url}
            onSave={entry.shared && !entry.save.rkey
              ? () => saveLink(entry.shared!.url, { title: entry.shared!.title })
              : undefined}
            onDelete={() => void deleteSave(entry.save)}
            selecting={selecting && Boolean(entry.save.rkey)}
            selected={selecting && librarySelection.has(entry.save.rkey)}
            onToggleSelect={() => librarySelection.toggle(entry.save.rkey)}
          />
        {/each}
      </div>
      <InfiniteScrollSentinel
        hasMore={loadedCount < entries.length}
        isLoading={false}
        onLoadMore={() => (loadedCount += PAGE_SIZE)}
      />
    {/if}
  </div>

  {#if selecting && !readerItem}
    <SelectionBar saves={entrySaves} {collection} />
  {/if}

  {#if mobileStore.isMobile && !readerItem}
    <MobileBottomBar
      controlsVisible={scrollDirection.controlsVisible}
      currentTitle="Shelf"
      onScrollToTop={() => appScrollTo({ top: 0, behavior: 'smooth' })}
      onOpenFeedSwitcher={() => (feedSwitcherOpen = true)}
      onOpenNotifications={() => {
        notifSheetOpen = true;
        void notificationsStore.load();
      }}
      onOpenFilterSheet={() => {}}
      hasActiveFilters={false}
      hideFilterButton={true}
    />

    <BottomSheet
      open={feedSwitcherOpen}
      onclose={() => (feedSwitcherOpen = false)}
      title="Switch Feed"
      keepMounted
    >
      <MobileFeedSwitcher
        open={feedSwitcherOpen}
        onclose={() => (feedSwitcherOpen = false)}
        currentTitle="Shelf"
        onEditChannel={handleEditChannel}
        onCreateChannel={handleCreateChannel}
      />
    </BottomSheet>

    <BottomSheet
      open={notifSheetOpen}
      onclose={() => {
        notifSheetOpen = false;
        void notificationsStore.markAllSeen();
      }}
      title="Notifications"
    >
      <NotificationList onItemClick={() => (notifSheetOpen = false)} />
    </BottomSheet>
  {/if}
</div>

{#if readerItem}
  <ReaderPages {reader}>
    {#snippet children(item)}
      {@const reading = readingShared(item)}
      {#if reading}
        {@const { piece, save, shared, done } = reading}
        {@const finish = () => {
          finishPiece(piece, save);
          reader.closeItem(item);
        }}
        <SavedReader
          readerItem={item}
          onClose={() => reader.closeItem(item)}
          onArchive={save ? finish : undefined}
          onMarkRead={!save && counted ? finish : undefined}
          markedRead={!save && done}
          onToggleSave={item.type === 'saved' && !item.item.rkey
            ? () => void toggleSavedLink(piece.url, piece.title)
            : undefined}
          onRemove={item.type === 'saved' && item.item.rkey
            ? () => handleReaderRemove(item)
            : undefined}
          {shared}
        />
      {:else}
        <SavedReader
          readerItem={item}
          onClose={() => reader.closeItem(item)}
          onArchive={() => handleReaderArchive(item)}
          onRemove={item.type === 'saved' && !item.item.rkey
            ? undefined
            : () => handleReaderRemove(item)}
        />
      {/if}
    {/snippet}
  </ReaderPages>
{/if}

<style>
  .shelf-page {
    width: 100%;
  }

  .shelf-header {
    background: transparent;
  }

  @media (--shell-mobile) {
    .shelf-header {
      display: none;
    }

    .shelf-page {
      padding-top: 0.5rem;
      padding-bottom: calc(var(--bottom-bar-height) + var(--safe-area-bottom) + 1rem);
    }
  }

  .header-inner {
    min-height: var(--shell-bar-height);
    padding: 0.25rem var(--shell-bar-inset);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }

  .view-toggle {
    display: inline-flex;
    gap: 0.125rem;
  }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .icon-btn:hover {
    color: var(--color-text);
    background: var(--color-bg-secondary);
  }

  .icon-btn.active {
    color: var(--color-primary);
    background: var(--color-sidebar-active);
  }

  /* Same column as the Queue's .feed-page-body.library (1040px, 0.5rem top on
     desktop, 1rem inset), so the Queue | Shelf switch stays put when you flip. */
  .shelf-body {
    max-width: 1040px;
    margin: 0 auto;
    padding: 0 1rem 2rem;
  }

  @media (--shell-framed) {
    .shelf-body {
      padding-top: 0.5rem;
    }
  }

  :global(html.new-design) .shelf-body {
    max-width: 1240px;
  }

  :global(html.new-design) .shelf-body {
    padding-bottom: 4rem;
  }

  .bar {
    --color-text-secondary: var(--ground-dim);
    --color-bg-secondary: color-mix(in srgb, var(--ground-card) 60%, var(--ground));
    position: relative;
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 1rem;
    /* As tall as PageTitle, which the Shelf's highlights have. */
    min-height: 3.75rem;
    padding: 0.75rem 0;
    margin-bottom: 0.5rem;
  }

  .bar h1,
  .everything-head h1 {
    margin: 0;
    font-size: var(--text-2xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
    letter-spacing: var(--tracking-tight);
  }

  .bar > .find {
    margin-left: auto;
  }

  /* The name, or the way back, has the first row with the buttons at the end of it
     (PlacesEnd); the rest is under it. */
  @media (--shell-mobile) {
    :global(html.new-design) .shelf-page {
      padding-top: 0;
    }

    .bar {
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .bar > :is(h1, .up) {
      display: flex;
      align-items: center;
      min-height: 2.875rem;
    }

    .bar > h1 {
      flex: 1 0 100%;
      padding-right: var(--places-end-width);
      font-size: var(--phone-title);
      font-weight: var(--weight-bold);
    }

    .bar .find,
    .tools {
      flex: 1 0 100%;
    }

    .tools {
      flex-wrap: wrap;
    }

    .tools > :global(.view-switch) {
      margin-left: auto;
    }
  }

  h1:focus {
    outline: none;
  }

  .everything-head {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
    margin-bottom: 1.25rem;
  }

  .seen {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.3rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    background: var(--color-bg);
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .seen.open {
    color: var(--color-primary);
  }

  .seen:hover:not(:disabled) {
    border-color: currentColor;
  }

  .seen:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .seen:disabled {
    cursor: default;
  }

  .up {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    margin-left: -0.5rem;
    padding: 0.4rem 0.625rem 0.4rem 0.375rem;
    border-radius: 8px;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    color: var(--ground-dim);
    text-decoration: none;
  }

  .up:hover {
    background: var(--color-bg-secondary);
    color: var(--color-text);
  }

  .up:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .tools {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    margin-left: auto;
  }

  .find {
    display: flex;
    flex: 0 1 16.5rem;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    padding: 0 0.875rem;
    border-radius: 999px;
    background: color-mix(in srgb, var(--ground-dim) 12%, transparent);
    color: var(--ground-dim);
  }

  .find:focus-within {
    background: var(--ground-card);
    outline: 2px solid var(--color-primary);
  }

  .find input {
    flex: 1;
    min-width: 0;
    /* No taller than the highlights' bar allows, so the switch stays put between the two. */
    height: 2.25rem;
    padding: 0;
    border: none;
    outline: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
  }

  @media (--shell-mobile) {
    /* Below 16px, iOS zooms the page to the field. */
    .find input {
      font-size: 1rem;
    }
  }

  .find input::placeholder {
    color: var(--ground-dim);
    opacity: 1;
  }

  .bar :global(.popover-menu > button:not(.menu-trigger)) {
    padding: 0;
    border: none;
    border-radius: 8px;
    background: none;
    font: inherit;
    cursor: pointer;
  }

  .sort-trigger {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.4rem 0.5rem;
    border-radius: 8px;
    font-size: var(--text-md);
    white-space: nowrap;
    color: var(--ground-dim);
  }

  .sort-trigger:hover {
    background: var(--color-bg-secondary);
    color: var(--color-text);
  }

  .found {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-bottom: 1.5rem;
  }

  .found button {
    padding: 0.5rem 0.875rem;
    border: none;
    border-radius: 999px;
    background: var(--ground-card);
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .found button:hover {
    color: var(--color-primary);
  }

  .found span {
    margin-left: 0.25rem;
    font-size: var(--text-sm);
    font-weight: var(--weight-normal);
    color: var(--ground-dim);
  }

  /* Cards as wide as the Queue's. */
  :global(html.new-design) .grid {
    grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
    gap: 1rem;
  }

  @media (--shell-mobile) {
    :global(html.new-design) .grid {
      grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
      gap: 0.75rem;
    }
  }

  /* Its rows lie on a sheet of their own. */
  :global(html.new-design) .list {
    padding: 0.375rem 0.5rem;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  /* --- Collection head --- */
  .collection-head {
    margin-bottom: 1rem;
  }

  /* A long name keeps its words whole; the buttons wrap under it instead. */
  .collection-title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.75rem;
  }

  .collection-title {
    margin: 0;
    font-size: var(--text-2xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
    color: var(--color-text);
    overflow-wrap: break-word;
    min-width: 0;
  }

  .collection-link {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.375rem;
    margin: 0.375rem 0 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .about-kept {
    margin-bottom: 0.75rem;
  }

  .collection-desc {
    margin: 0.375rem 0 0;
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
    white-space: pre-line;
  }

  /* Ours, so it has no line breaks of the reader's to keep. */
  .collection-desc.about {
    white-space: normal;
  }

  .edit-form {
    max-width: 40rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .edit-name,
  .edit-desc,
  .search {
    padding: 0.45rem 0.625rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
  }

  .sort {
    padding-top: 0.45rem;
    padding-bottom: 0.45rem;
    font-size: var(--text-md);
  }

  .edit-name {
    font-size: var(--text-lg);
    font-weight: var(--weight-medium);
  }

  .edit-desc {
    resize: vertical;
  }

  .edit-name:focus,
  .edit-desc:focus,
  .search:focus {
    outline: none;
    border-color: var(--color-primary);
  }

  .edit-actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .spacer {
    flex: 1;
  }

  .text-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.375rem 0.5rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .text-btn:hover:not(:disabled) {
    color: var(--color-text);
    background: var(--color-bg-secondary);
  }

  .text-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .text-btn.danger {
    color: var(--color-error);
  }

  .primary-btn {
    padding: 0.375rem 0.875rem;
    border: none;
    border-radius: 6px;
    background: var(--color-primary);
    color: #fff;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .primary-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* --- Section labels --- */
  .section-label {
    margin: 0 0 0.5rem;
    font-size: var(--text-2xs);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-wider);
    text-transform: uppercase;
    color: var(--color-text-secondary);
  }

  /* --- Controls --- */
  /* One row when there's room (search | kinds | sort). When narrow, search and
     sort share the first row and the kinds span the second as a full-width
     segmented control, so the sort never strands on a line of its own. */
  .controls-wrap {
    container-type: inline-size;
    margin-bottom: 1rem;
  }

  .controls {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 0.5rem;
  }

  .search {
    min-width: 0;
  }

  .kinds {
    display: inline-flex;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    overflow: hidden;
  }

  .kind-btn {
    padding: 0.4rem 0.625rem;
    border: none;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .kind-btn + .kind-btn {
    border-left: 1px solid var(--color-border);
  }

  .kind-btn.active {
    color: var(--color-primary);
    background: var(--color-sidebar-active);
  }

  .library-intro-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  /* Quiet text, matching the Queue's controls beside the same switch. */
  .select-btn {
    margin-left: auto;
    padding: 0.4rem 0.5rem;
    border: 1px solid transparent;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-md);
    line-height: 1.3;
    cursor: pointer;
  }

  .select-btn:hover {
    background: var(--color-bg-secondary);
  }

  .select-btn:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .select-btn[aria-pressed='true'] {
    color: var(--color-primary);
  }

  @container (max-width: 36rem) {
    .controls {
      grid-template-columns: minmax(0, 1fr) auto;
    }

    .kinds {
      grid-column: 1 / -1;
      order: 1;
      display: flex;
    }

    .kind-btn {
      flex: 1;
    }
  }

  .shows {
    display: flex;
    gap: 0.25rem;
    margin-bottom: 1.25rem;
  }

  .shows button {
    display: inline-flex;
    align-items: baseline;
    gap: 0.375rem;
    padding: 0.375rem 0.75rem;
    border: none;
    border-radius: 999px;
    background: none;
    font: inherit;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .shows button:hover {
    color: var(--color-text);
  }

  .shows button[aria-pressed='true'] {
    background: var(--color-sidebar-active);
    color: var(--color-primary);
    font-weight: var(--weight-medium);
  }

  .shows button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .shows span {
    font-size: var(--text-xs);
    font-weight: var(--weight-normal);
    opacity: 0.8;
  }

  /* --- Items --- */
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 1.25rem 1rem;
  }

  .list {
    display: flex;
    flex-direction: column;
  }

  /* Room under the last item so the selection bar never sits on it. */
  .shelf-body.selecting {
    padding-bottom: 5rem;
  }

  @media (max-width: 480px) {
    .grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 1rem 0.75rem;
    }
  }

  /* iOS Safari zooms the viewport when a focused input is smaller than 16px. */
  @media (hover: none) and (pointer: coarse) {
    .search,
    .sort,
    .edit-name,
    .edit-desc {
      font-size: 1rem;
    }
  }
</style>
