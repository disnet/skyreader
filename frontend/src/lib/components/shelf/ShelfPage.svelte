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
  import ShelfLinkDialog from './ShelfLinkDialog.svelte';
  import ShelfCollectionNav from './ShelfCollectionNav.svelte';
  import ShelfPiles from './ShelfPiles.svelte';
  import NewCollection from './NewCollection.svelte';
  import { EVERYTHING, KEPT, coverName, pileCovers } from './pile';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import { formatRelativeTime } from '$lib/utils/date';
  import LibraryIntro from '$lib/components/library/LibraryIntro.svelte';
  import QueueBacking from '$lib/components/library/QueueBacking.svelte';
  import NewConnections from '$lib/components/library/NewConnections.svelte';
  import WatchedUpdates from '$lib/components/library/WatchedUpdates.svelte';
  import SelectionBar from '$lib/components/library/SelectionBar.svelte';
  import { librarySelection } from '$lib/stores/librarySelection.svelte';
  import HomeLane from '$lib/components/feed/HomeLane.svelte';
  import { laneOpening, type LaneCardVM } from '$lib/components/feed/homeLane';
  import { savedCoverUrl } from '$lib/services/api';
  import { getFaviconUrl } from '$lib/utils/favicon';
  import { formatTimeLeft } from '$lib/utils/readTime';
  import { shelfStore, uploadsStay } from '$lib/stores/shelf.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { savedConnectionsStore } from '$lib/stores/savedConnections.svelte';
  import { savedWatchesStore } from '$lib/stores/savedWatches.svelte';
  import { type FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import { setDone, toggleDone } from '$lib/services/finish';
  import { auth } from '$lib/stores/auth.svelte';
  import { ownCollectionHref } from '$lib/services/rooms';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { useScrollDirection } from '$lib/hooks/useScrollDirection.svelte';
  import { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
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
  import type { SavedItem, ShelfCollection } from '$lib/types';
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

  // The new design: the piles, or one of them open.
  let hasPiles = $derived(
    newDesign.on &&
      // Kept stays a page of its own once its last piece is out.
      (shelfStore.collections.length > 0 || shelfStore.kept.length > 0 || collectionId === KEPT)
  );
  let front = $derived(hasPiles && !collectionId);
  let keptOpen = $derived(collectionId === KEPT);
  let isEverything = $derived(!collection && !keptOpen && !front);
  // Not known yet whether there are piles, or what the one asked for is.
  let unknown = $derived(
    Boolean(collectionId) && !collection && collectionId !== EVERYTHING && collectionId !== KEPT
  );
  let waiting = $derived(
    newDesign.on && Boolean(auth.user) && (!shelfStore.ready || (unknown && shelfStore.loading))
  );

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
  let sort = $derived<ShelfSort>(sortChoice ?? (collection ? 'collection' : 'activity'));

  // A different collection starts fresh, whatever moved the URL: the chips here,
  // the sidebar or switcher's Library children, or Back. `prevCollectionId` is a
  // plain variable so this effect doesn't track its own edge state.
  let prevCollectionId: string | null | undefined;
  // A collection asked for from its pile's menu, to open with its fields showing.
  let editNext: string | null = null;
  $effect(() => {
    const id = collectionId;
    if (prevCollectionId !== undefined && id !== prevCollectionId) {
      sortChoice = null;
      editing = false;
      if (newDesign.on) {
        query = '';
        kind = 'all';
      }
      linkOpen = false;
      loadedCount = PAGE_SIZE;
      librarySelection.end();
    }
    if (id && id === editNext) startEdit();
    editNext = null;
    prevCollectionId = id;
  });

  // --- Select mode (bulk add to / remove from a collection) ---
  let canSelect = $derived(librarySelection.available);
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

  function selectCollection(id: string | null, replaceState = false) {
    const url = new URL(page.url);
    url.searchParams.delete('read');
    url.searchParams.delete('show');
    // One-shot params from a permission grant: already acted on, and carried
    // into the next URL they'd act again (reopening the backing dialog).
    url.searchParams.delete('backing');
    url.searchParams.delete('spaces');
    if (id) url.searchParams.set('collection', id);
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
          : shelfStore.itemsIn(moving);
    return new Set(pileCovers(items).map((save) => save.rkey));
  });

  let frontTop = 0;

  async function turnTo(id: string | null) {
    const pile = id ?? collectionId;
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
        : piles.find((el) => el.getAttribute('href')?.endsWith(`=${pile}`));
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
  let allEntries = $derived(baseSaves.map(entryFor));
  let found = $derived(filterShelf(allEntries, kind, query));
  let finished = $derived(new Set(found.filter((e) => shelfStore.isDone(e.save))));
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
      lastActivityAt: Math.max(e.lastActivityAt, shelfStore.doneAt(e.save)),
    }));
  });
  let entries = $derived(sortShelf(shown, sort));
  let entrySaves = $derived(entries.map((e) => e.save));
  let filtering = $derived(kind !== 'all' || show !== 'all' || query.trim().length > 0);
  let inProgress = $derived(
    isEverything && !filtering
      ? continueReading(allEntries.filter((e) => !shelfStore.isDone(e.save)))
      : []
  );
  let foundCollections = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return front && q ? shelfStore.collections.filter((c) => c.name.toLowerCase().includes(q)) : [];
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
    // A linked one: say the other side keeps its copy, so no one goes looking.
    const kept = gone.link
      ? gone.link.provider === 'bookmarks'
        ? ' Your bookmarks keep their tags.'
        : ` The ${shelfLinkLabel(gone.link)} collection stays as it is.`
      : '';
    const ok = confirm(`Delete the collection “${gone.name}”?\n\nIts items stay saved.${kept}`);
    if (!ok) return;
    if (collectionId === gone.id) void selectCollection(null, true);
    await shelfStore.remove(gone.id);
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
      ...(c.link
        ? []
        : [
            {
              label: 'Link to the Atmosphere',
              icon: 'link',
              disabled,
              onclick: () => {
                linking = c.id;
                linkOpen = true;
              },
            },
          ]),
      {
        label: 'Delete collection',
        icon: 'trash',
        variant: 'danger' as const,
        disabled,
        onclick: () => void deleteCollection(c),
      },
    ];
  }

  let pageMenu = $derived.by(() => {
    const select = {
      label: 'Select',
      icon: 'check',
      onclick: () => librarySelection.start(),
    };
    return [
      ...(canSelect && allEntries.length > 0 ? [select] : []),
      ...(collection ? collectionMenu(collection) : []),
    ];
  });

  // --- Linked to Semble / Margin ---
  let linkOpen = $state(false);
  // Which one: the open one, or a pile's whose menu asked.
  let linking = $state<string | null>(null);
  let linkTarget = $derived(collection ?? (linking ? shelfStore.find(linking) : undefined));
  // Import: one of the reader's Semble/Margin collections, as a new linked one.
  let importOpen = $state(false);
  // Uploads in a linked collection never go over there; say so on the line.
  let linkUploads = $derived(collection?.link ? shelfStore.linkSplit(collection.id).uploads : 0);
  let linkHref = $derived(
    collection?.link && collection.link.provider !== 'bookmarks'
      ? ownCollectionHref(collection.link.uri, auth.user)
      : null
  );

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

  async function unlinkCollection() {
    if (!collection?.link) return;
    const ok = confirm(
      `Unlink “${collection.name}” from ${shelfLinkLabel(collection.link)}?\n\n` +
        'Both keep what they hold now. Changes stop flowing between them.'
    );
    if (ok) await shelfStore.unlink(collection.id);
  }

  // A link to a collection that's gone (deleted on another device) drops back
  // to the whole Shelf once collections have loaded.
  $effect(() => {
    if (unknown && !shelfStore.loading && shelfStore.collections.length) {
      void selectCollection(null, true);
    }
  });

  $effect(() => {
    void shelfStore.load();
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
    ...(collection ? [{ value: 'collection' as const, label: 'Collection order' }] : []),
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

{#snippet backing()}
  <div hidden={Boolean(collectionId)}>
    <QueueBacking returnPath="/shelf" />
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
      {#if mobileStore.isMobile}<h1>Shelf</h1>{/if}
      {@render find('Find on your Shelf')}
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
            label="More for {collection?.name ?? (keptOpen ? 'Kept' : 'Everything')}"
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
        {collectionId}
        onSelect={selectCollection}
        onImport={() => (importOpen = true)}
      />
    {/if}

    <!-- Where all saves live, as on the Queue: Everything's link, where an
         opened collection has its own. Hidden, not unmounted, while a
         collection is open, so going back to Everything doesn't refetch it. -->
    {#if !newDesign.on}
      {@render backing()}
    {:else if front}
      {#if !mobileStore.isMobile}<h1 class="sr-only">Shelf</h1>{/if}
    {:else if !collection && !waiting}
      <div class="everything-head">
        {#if hasPiles}<h1 tabindex="-1">{keptOpen ? 'Kept' : 'Everything'}</h1>{/if}
        {#if keptOpen}{@render aboutKept()}{/if}
        {#if isEverything}
          <QueueBacking returnPath="/shelf?collection={EVERYTHING}" />
        {/if}
        {#if !hasPiles}
          <NewCollection onCreated={selectCollection} onImport={() => (importOpen = true)} />
        {/if}
      </div>
    {/if}

    {#if keptOpen && !newDesign.on}<div class="about-kept">{@render aboutKept()}</div>{/if}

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
            {#if !newDesign.on}
              <button
                class="text-btn"
                onclick={startEdit}
                disabled={!shelfStore.canWrite}
                aria-label="Edit collection"
              >
                <Icon name="edit" size={14} />
                Edit
              </button>
              {#if !collection.link}
                <button
                  class="text-btn"
                  onclick={() => (linkOpen = true)}
                  disabled={!shelfStore.canWrite}
                >
                  <Icon name="link" size={14} />
                  Link to the Atmosphere
                </button>
              {/if}
            {/if}
          </div>
          {#if collection.description}
            <p class="collection-desc">{collection.description}</p>
          {/if}
          {#if collection.link}
            <p class="collection-link">
              <Icon name="link" size={13} />
              <span>
                Linked to
                {#if linkHref}<a href={linkHref} target="_blank" rel="noopener noreferrer"
                    >{shelfLinkLabel(collection.link)}</a
                  >{:else}your {shelfLinkLabel(collection.link)}{/if}, public.
                {#if linkUploads > 0}
                  {uploadsStay(linkUploads)} in Skyreader.
                {/if}
                {#if shelfStore.isSyncing(collection.id)}
                  Syncing…
                {:else if shelfStore.pendingIn(collection.id) > 0}
                  {shelfStore.pendingIn(collection.id)}
                  {collection.link.provider === 'bookmarks'
                    ? 'not bookmarked'
                    : `not on ${shelfLinkLabel(collection.link)}`} yet.
                {:else if collection.link.syncedAt}
                  Synced {formatRelativeTime(collection.link.syncedAt)}.
                {/if}
              </span>
              {#if collection.link.provider !== 'bookmarks'}
                <a class="text-btn" href={`/rooms?uri=${encodeURIComponent(collection.link.uri)}`}>
                  Open as room
                </a>
              {/if}
              <button class="text-btn" onclick={unlinkCollection} disabled={!shelfStore.canWrite}>
                Unlink
              </button>
            </p>
          {/if}
        {/if}
      </section>
    {/if}
    {#if linkTarget}
      <ShelfLinkDialog
        open={linkOpen}
        collection={linkTarget}
        onclose={() => {
          linkOpen = false;
          linking = null;
        }}
      />
    {/if}
    <ShelfLinkDialog
      open={importOpen}
      onclose={() => (importOpen = false)}
      onimported={(id) => {
        // The import just synced it; opening it needn't ask again.
        syncedOnOpen = id;
        selectCollection(id);
      }}
    />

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
          <button onclick={() => turnTo(c.id)}>
            {c.name} <span>{shelfStore.itemsIn(c.id).length}</span>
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
        onOpen={turnTo}
        onImport={() => (importOpen = true)}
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
        {#each displayed as entry, index (entry.save.rkey)}
          <ShelfItem
            {entry}
            {view}
            highlightCount={highlightCount(entry.save)}
            transitionName={movingCovers.has(entry.save.rkey) && !front
              ? coverName(entry.save.rkey)
              : undefined}
            collectionId={collection?.id ?? null}
            reorderable={sort === 'collection' && !filtering}
            isFirst={index === 0}
            isLast={index === entries.length - 1}
            onOpen={() => open(entry.save)}
            inKept={keptOpen}
            onSetDone={(done) => setDone(displayItemFor(entry.save), done, { fly: false })}
            onDelete={() => void deleteSave(entry.save)}
            {selecting}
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
      <SavedReader
        readerItem={item}
        onClose={() => reader.closeItem(item)}
        onArchive={() => handleReaderArchive(item)}
        onRemove={() => handleReaderRemove(item)}
      />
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
    min-height: 2.5rem;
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

  .everything-head > :global(.queue-backing) {
    margin: 0;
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
    padding: 0.5rem 0;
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

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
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

  .collection-link a {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .collection-link a.text-btn {
    text-decoration: none;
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
