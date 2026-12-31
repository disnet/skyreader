<script lang="ts">
  import { marginPublishQueue } from '$lib/stores/marginPublishQueue.svelte';
  import { packCards } from '$lib/actions/pack-cards';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import PageTitle from '$lib/components/common/PageTitle.svelte';
  import ShelfSwitch from '$lib/components/shelf/ShelfSwitch.svelte';
  import { shellToolbar } from '$lib/actions/shell-toolbar';
  import { appScrollTo } from '$lib/utils/appScroll';
  import NavigationDropdown from '$lib/components/NavigationDropdown.svelte';
  import InfiniteScrollSentinel from '$lib/components/common/InfiniteScrollSentinel.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import Icon, { type IconName } from '$lib/components/Icon.svelte';
  import ReaderPages from '$lib/components/feed/ReaderPages.svelte';
  import SavedReader from '$lib/components/feed/SavedReader.svelte';
  import MobileBottomBar from '$lib/components/feed/MobileBottomBar.svelte';
  import MobileFeedSwitcher from '$lib/components/feed/MobileFeedSwitcher.svelte';
  import { perfBegin, PERF_SHEET_OPEN } from '$lib/utils/perfMarks';
  import HighlightPopover from '$lib/components/feed/HighlightPopover.svelte';
  import RemoveHighlightModal from '$lib/components/feed/RemoveHighlightModal.svelte';
  import BottomSheet from '$lib/components/common/BottomSheet.svelte';
  import NotificationList from '$lib/components/NotificationList.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { blueskyComposerStore } from '$lib/stores/blueskyComposer.svelte';
  import { saveHighlightImage } from '$lib/utils/highlightImage';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { articlesStore } from '$lib/stores/articles.svelte';
  import { socialStore } from '$lib/stores/social.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { viewTitleStore } from '$lib/stores/viewTitle.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { useScrollDirection } from '$lib/hooks/useScrollDirection.svelte';
  import { useHighlightPiece } from '$lib/hooks/useHighlightPiece.svelte';
  import { usePieceKeys } from '$lib/hooks/usePieceKeys.svelte';
  import { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
  import {
    saveHighlightToMargin,
    deleteHighlight,
    updateHighlightNoteOnMargin,
  } from '$lib/services/marginHighlights';
  import { formatRelativeTime } from '$lib/utils/date';
  import {
    buildHighlightSourceLookups,
    highlightQuote,
    resolveHighlightSource,
  } from '$lib/utils/highlightSource';
  import { highlightReviewStore } from '$lib/stores/highlightReview.svelte';
  import { REVIEW_INTENT_DEFAULT } from '$lib/utils/highlightReview';
  import { maybeImportMarginHighlights } from '$lib/services/marginHighlightImport';
  import MarginSyncControl from '$lib/components/settings/MarginSyncControl.svelte';
  import { tick } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import HighlightTagPicker from '$lib/components/feed/HighlightTagPicker.svelte';
  import {
    EMPTY_FILTER,
    countSources,
    filterHighlights,
    groupBySource,
    highlightFacets,
    pinnedHighlights,
    sortHighlights,
    type HighlightFilter,
    type HighlightLibraryRow,
    type HighlightSort,
    type HighlightSourceInfo,
    type HighlightView,
  } from '$lib/utils/highlightLibrary';
  import type { ReviewIntent } from '$lib/types';
  import { readingIndexAt, readingName, type Reading } from '$lib/utils/readings';

  // Set the browser-tab title while this page is mounted.
  $effect(() => {
    viewTitleStore.set('Highlights');
    return () => viewTitleStore.set('');
  });

  // Opening the list is one of the two moments we poll Margin for highlights the
  // reader made elsewhere. Minute-gated; silent when off or offline.
  //
  // Gated on the stores, exactly as the review deck is: the import unions against
  // the highlights it can see and writes the result back as the item's whole set,
  // so polling before the local read has landed would import against an empty
  // corpus and overwrite the item's existing highlights with only the imported
  // ones. The two surfaces also share one in-flight poll, so an ungated caller
  // here would defeat the deck's gate as well as its own.
  let storesReady = $derived(!itemLabelsStore.isLoading && !savesStore.loading);
  let importStarted = false;

  $effect(() => {
    if (!storesReady || importStarted) return;
    importStarted = true;
    // A partial poll says so in the sync line above the list (MarginSyncControl).
    void maybeImportMarginHighlights().catch(() => {});
  });

  // Lookups for enriching a highlight's parent item with title/url/body.
  let sourceLookups = $derived(
    buildHighlightSourceLookups(
      articlesStore.allArticles,
      socialStore.documents,
      savesStore.articles,
      subscriptionsStore.subscriptions
    )
  );

  // Every highlight as one row, carrying its source. Rows stay flat for the
  // filters; they're gathered onto one card per source when they're shown.
  let rows = $derived.by((): HighlightLibraryRow[] => {
    const sources = new Map<string, HighlightSourceInfo>();
    // Highlights are written under one canonical key, but a row can briefly land
    // under the uri before saves hydrate; group by canonical key and skip ids
    // already seen so such a transient duplicate never renders twice.
    const seenIds = new Set<string>();
    const out: HighlightLibraryRow[] = [];
    // Which reading of its piece a highlight was made in, for a piece read more
    // than once (utils/readings.ts). Looked up once per source.
    const readingsBySource = new Map<string, Reading[]>();
    const readingOf = (sourceKey: string, at: number): number | undefined => {
      let readings = readingsBySource.get(sourceKey);
      if (!readings) {
        readings = itemLabelsStore.getReadings(sourceKey);
        readingsBySource.set(sourceKey, readings);
      }
      return readings.length > 1 ? readingIndexAt(readings, at) + 1 : undefined;
    };

    for (const { itemKey, itemType, highlight } of itemLabelsStore.allHighlights) {
      if (seenIds.has(highlight.id)) continue;
      seenIds.add(highlight.id);
      const sourceKey = itemLabelsStore.canonicalKey(itemKey);
      let source = sources.get(sourceKey);
      if (!source) {
        // Imported Margin highlights may have no local article at all — the
        // resolver falls back to the metadata carried on the highlight so the
        // row still shows a title and stays openable.
        const resolved = resolveHighlightSource(sourceKey, itemType, sourceLookups, highlight);
        source = {
          itemKey: sourceKey,
          itemType,
          title: resolved.title,
          author: resolved.author,
          url: resolved.url,
          domain: resolved.domain,
          displayItem: resolved.displayItem,
        };
        sources.set(sourceKey, source);
      }

      out.push({
        id: highlight.id,
        text: highlight.selector.exact,
        note: highlight.note,
        createdAt: highlight.createdAt,
        pinnedAt: highlight.pinnedAt,
        tags: highlight.tags ?? [],
        isMargin: Boolean(highlight.marginUri) || marginPublishQueue.has(highlight.id),
        intent: highlight.reviewIntent ?? REVIEW_INTENT_DEFAULT,
        reading: readingOf(sourceKey, highlight.createdAt),
        highlight,
        source,
      });
    }
    return out;
  });

  let facets = $derived(highlightFacets(rows));

  // Tag suggestions: the reader's highlight tags first (most used), then the
  // tags they put on articles, so one vocabulary serves both.
  let tagVocabulary = $derived([...facets.tags.map((t) => t.tag), ...itemLabelsStore.allTags]);

  // --- Filter state -----------------------------------------------------------

  let filter = $state<HighlightFilter>({ ...EMPTY_FILTER });
  let sort = $state<HighlightSort>('newest');

  const VIEWS: { id: HighlightView; label: string; icon: IconName }[] = [
    { id: 'all', label: 'All highlights', icon: 'highlighter' },
    { id: 'pinned', label: 'Pinned', icon: 'pin' },
    { id: 'notes', label: 'With notes', icon: 'message-circle' },
    { id: 'rereads', label: 'From rereads', icon: 'refresh-cw' },
    { id: 'published', label: 'On Margin', icon: 'margin' },
    { id: 'not-in-review', label: 'Not in Look back', icon: 'circle-slash' },
  ];

  const SORTS: { id: HighlightSort; label: string }[] = [
    { id: 'newest', label: 'Newest' },
    { id: 'oldest', label: 'Oldest' },
    { id: 'title', label: 'By title' },
  ];

  // A view with nothing in it is noise in the rail — except All, and whichever
  // one is selected, so the reader never loses the control they're standing on.
  let visibleViews = $derived(
    VIEWS.filter((v) => v.id === 'all' || v.id === filter.view || facets.views[v.id] > 0)
  );

  const SOURCES_COLLAPSED = 8;
  // Tags are a row of chips on the ground, so a long list waits behind the last one.
  const TAGS_COLLAPSED = 8;
  let showAllTags = $state(false);
  let chipTags = $derived.by((): { tag: string }[] => {
    if (!newDesign.active) return facets.tags;
    const shown = showAllTags
      ? facets.tags
      : facets.tags.filter(({ tag }, i) => i < TAGS_COLLAPSED || isTagFilter(tag));
    // Its last highlight may have lost the tag that's on: the chip is the way out.
    if (filter.tag && !shown.some(({ tag }) => isTagFilter(tag)))
      return [...shown, { tag: filter.tag }];
    return shown;
  });

  let showAllSources = $state(false);
  let railSources = $derived(
    showAllSources ? facets.sources : facets.sources.slice(0, SOURCES_COLLAPSED)
  );

  let activeSource = $derived(
    filter.sourceKey
      ? (facets.sources.find((s) => s.source.itemKey === filter.sourceKey)?.source ?? null)
      : null
  );

  let isFiltered = $derived(
    filter.view !== 'all' ||
      filter.tag !== null ||
      activeSource !== null ||
      filter.query.trim() !== ''
  );

  function setView(view: HighlightView) {
    filter.view = view;
  }

  function isTagFilter(tag: string): boolean {
    return filter.tag?.toLowerCase() === tag.toLowerCase();
  }

  function toggleTagFilter(tag: string) {
    filter.tag = isTagFilter(tag) ? null : tag;
  }

  function toggleSourceFilter(key: string) {
    filter.sourceKey = filter.sourceKey === key ? null : key;
  }

  function clearFilters() {
    filter = { ...EMPTY_FILTER };
  }

  // --- Results ----------------------------------------------------------------

  // A source filter whose last highlight was removed would narrow the list to
  // nothing with no chip left to say why; drop it instead.
  let matches = $derived(
    filterHighlights(rows, activeSource ? filter : { ...filter, sourceKey: null })
  );

  // Pins lead the page as their own shelf, and are in the list too. Narrowed, there's
  // only the list.
  let pinned = $derived(isFiltered ? [] : pinnedHighlights(matches));
  let listed = $derived(sortHighlights(matches, sort));

  // Window the list and grow it as the sentinel comes into view. A new filter
  // starts the window over.
  const PAGE_SIZE = 40;
  let loadedCount = $state(PAGE_SIZE);
  let groups = $derived(groupBySource(listed.slice(0, loadedCount)));
  // Counted over every match: the window can end partway through a source.
  let countBySource = $derived(countSources(matches));
  let lastBySource = $derived.by(() => {
    const last = new Map<string, number>();
    for (const { source, createdAt } of matches)
      last.set(source.itemKey, Math.max(last.get(source.itemKey) ?? 0, createdAt));
    return last;
  });
  let pinnedBySource = $derived(countSources(pinnedHighlights(matches)));
  let hasMore = $derived(loadedCount < listed.length);

  $effect(() => {
    void filter.view;
    void filter.tag;
    void filter.sourceKey;
    void filter.query;
    void sort;
    loadedCount = PAGE_SIZE;
  });

  // Each highlight is one line until it's opened (in the new design, its passage and note). `allOpen` is where they all
  // stand and `flipped` the ones the reader has since opened or closed by hand,
  // so rows that scroll in later follow the last Expand all too.
  let allOpen = $state(false);
  const flipped = new SvelteSet<string>();

  function isOpen(row: HighlightLibraryRow): boolean {
    return allOpen !== flipped.has(row.id);
  }

  // A search opens what it finds, since the match may be past the first line or
  // in the note; clearing it goes back to a line each.
  let searching = $derived(filter.query.trim() !== '');
  $effect(() => {
    allOpen = searching;
    flipped.clear();
  });

  // In the wide new design a passage is whole, but for one long enough to crowd out
  // the rest of its column.
  const LONG_PASSAGE = 600;

  function isCut(row: HighlightLibraryRow): boolean {
    return row.text.length > LONG_PASSAGE && !isOpen(row);
  }

  let everyOpen = $derived(listed.length > 0 && listed.every(isOpen));

  async function toggleRow(button: HTMLElement, row: HighlightLibraryRow) {
    if (!flipped.delete(row.id)) flipped.add(row.id);
    if (isOpen(row)) return;
    // Closed from the middle of a long passage, its line would be left offscreen.
    await tick();
    button.scrollIntoView({ block: 'nearest' });
  }

  function toggleAll() {
    allOpen = !everyOpen;
    flipped.clear();
  }

  function onSearchKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && filter.query) {
      e.preventDefault();
      filter.query = '';
    }
  }

  // Reader overlay — the same stack every other surface uses, so /highlights gets
  // Back-to-close, scroll restore and a `?read=` URL for free.
  const reader = useReaderStack();
  usePieceKeys();
  let readerItem = $derived(reader.readerItem);
  const piece = useHighlightPiece(reader, () => Boolean(noteEditor || tagEditor || removePrompt));

  // The highlight a piece was opened at, for the reader to go to.
  let headedTo = $state<{ key: string; highlight: string } | null>(null);
  // Only that once: Forward goes back to where the reader was.
  $effect(() => {
    if (!readerItem) headedTo = null;
  });

  function openSource(source: HighlightSourceInfo, highlight?: string) {
    void piece.open(source, (key) => (headedTo = highlight ? { key, highlight } : null));
  }

  // --- Row actions --------------------------------------------------------------

  function togglePin(row: HighlightLibraryRow) {
    void itemLabelsStore.setHighlightPinned(row.source.itemKey, row.id, row.pinnedAt === undefined);
  }

  // Removing a Margin-backed highlight deletes the user's own PDS record too —
  // always confirm, so a cross-app delete can't happen on a stray tap.
  let removePrompt = $state<HighlightLibraryRow | null>(null);

  function confirmRemove() {
    const pending = removePrompt;
    removePrompt = null;
    if (!pending) return;
    void deleteHighlight(pending.source.itemKey, pending.highlight);
  }

  // Publishing is one tap now, so guard against a second tap landing while
  // the first is still in flight: that would create a second public note.
  let publishing = new SvelteSet<string>();

  function handleSaveToMargin(row: HighlightLibraryRow) {
    if (publishing.has(row.id)) return;
    publishing.add(row.id);
    void saveHighlightToMargin(
      row.source.itemKey,
      row.highlight,
      row.source.url,
      row.source.title
    ).finally(() => publishing.delete(row.id));
  }

  function handlePostToBluesky(row: HighlightLibraryRow) {
    if (!row.source.url) return;
    blueskyComposerStore.open({
      source: { url: row.source.url, title: row.source.title },
      quote: highlightQuote(row.highlight),
      note: row.note,
      itemKey: row.source.itemKey,
    });
  }

  // Frequency tuning happens in the review deck, one card at a time. The list
  // is where you can see what you've set and get back out of 'never', which is
  // the only setting that hides a highlight from the deck entirely. Clearing it
  // returns to the default pace rather than to a previous 'soon'/'someday' —
  // the list reports the state, the deck is where you tune it.
  function toggleNeverReview(row: HighlightLibraryRow) {
    void itemLabelsStore.setHighlightReviewIntent(
      row.source.itemKey,
      row.id,
      row.intent === 'never' ? null : 'never'
    );
  }

  const REVIEW_INTENT_BADGE: Partial<Record<ReviewIntent, string>> = {
    soon: 'Soon',
    someday: 'Someday',
    never: 'Not in Look back',
  };

  // A Margin note is a record in the reader's own atproto repo, anchored on
  // the article's link, so it needs an account and a URL.
  function canPublish(row: HighlightLibraryRow): boolean {
    return !row.isMargin && Boolean(row.source.url);
  }

  // A pinned card has room for the pin and this menu only, so its menu also
  // carries Tag and Note, anchored on the card itself. A whole passage's has everything,
  // since its other buttons wait for a pointer, and is their anchor.
  function moreItems(row: HighlightLibraryRow, card: boolean, whole = false) {
    const items = [];
    if (whole) {
      items.push({
        label: row.pinnedAt !== undefined ? 'Unpin' : 'Pin to top',
        icon: 'pin',
        onclick: () => togglePin(row),
      });
    }
    if (card || whole) {
      const cardEl = () =>
        document.querySelector<HTMLElement>(
          card
            ? `[data-pinned-card="${CSS.escape(row.id)}"]`
            : `[data-passage="${CSS.escape(row.id)}"] > .more button`
        );
      items.push({
        label: 'Tag',
        icon: 'tag',
        onclick: () => {
          const el = cardEl();
          if (el) openTagEditor(el, row);
        },
      });
      items.push({
        label: row.note ? 'Edit note' : 'Add a note',
        icon: 'message-circle',
        onclick: () => {
          const el = cardEl();
          if (el) noteEditor = { row, anchorRect: el.getBoundingClientRect() };
        },
      });
    }
    // The rail's source list isn't on narrow screens, so the menu offers it too.
    if (filter.sourceKey !== row.source.itemKey) {
      items.push({
        label: 'Only this source',
        icon: 'filter',
        onclick: () => (filter.sourceKey = row.source.itemKey),
      });
    }
    // Rows have their own Publish button; a pinned card only has room for the menu.
    if ((card || whole) && canPublish(row)) {
      items.push({
        label: 'Publish to Margin',
        icon: 'margin',
        onclick: () => handleSaveToMargin(row),
      });
    }
    // Posted from the reader's own account: needs one, and a link to point at.
    if (row.source.url) {
      items.push({
        label: 'Post to Bluesky',
        icon: 'bluesky',
        onclick: () => handlePostToBluesky(row),
      });
    }
    items.push({
      label: 'Download as image',
      icon: 'download',
      onclick: () =>
        void saveHighlightImage(highlightQuote(row.highlight), {
          url: row.source.url,
          title: row.source.title,
        }),
    });
    items.push({
      label: row.intent === 'never' ? 'Put back in Look back' : 'Leave out of Look back',
      icon: 'circle-slash',
      onclick: () => toggleNeverReview(row),
    });
    items.push({
      label: 'Remove highlight',
      icon: 'trash',
      variant: 'danger' as const,
      onclick: () => (removePrompt = row),
    });
    return items;
  }

  // Note editor — a floating popover anchored to the note button, opened
  // straight into its note view. Mirrors the reader's note-editing UX.
  let noteEditor = $state<{ row: HighlightLibraryRow; anchorRect: DOMRect } | null>(null);

  function openNoteEditor(event: MouseEvent, row: HighlightLibraryRow) {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    noteEditor = { row, anchorRect: rect };
  }

  function handleSaveNote(note: string) {
    if (!noteEditor) return;
    const { row } = noteEditor;
    noteEditor = null;
    void (async () => {
      await itemLabelsStore.setHighlightNote(row.source.itemKey, row.id, note);
      // Re-read so we act on the persisted note + current Margin linkage.
      const updated = itemLabelsStore
        .getHighlights(row.source.itemKey)
        .find((h) => h.id === row.id);
      if (updated?.marginRkey) {
        await updateHighlightNoteOnMargin(
          row.source.itemKey,
          updated,
          row.source.url,
          row.source.title
        );
      }
    })();
  }

  // Tag picker — anchored to the tag button (it follows it on scroll); edits
  // apply as they're made.
  let tagEditor = $state<{ itemKey: string; id: string; anchor: HTMLElement } | null>(null);
  let tagEditorRow = $derived(
    tagEditor
      ? rows.find((r) => r.id === tagEditor!.id && r.source.itemKey === tagEditor!.itemKey)
      : null
  );

  function openTagEditor(anchor: HTMLElement, row: HighlightLibraryRow) {
    tagEditor = { itemKey: row.source.itemKey, id: row.id, anchor };
  }

  function handleTagsChange(tags: string[]) {
    if (!tagEditor) return;
    void itemLabelsStore.setHighlightTags(tagEditor.itemKey, tagEditor.id, tags);
  }

  let sortLabel = $derived(SORTS.find((s) => s.id === sort)!.label);
  let sortItems = $derived(
    SORTS.map(({ id, label }) => ({
      label,
      active: sort === id,
      onclick: () => (sort = id),
    }))
  );

  // --- Mobile chrome (floating bottom bar + sheets), matching the feed page ---
  const scrollDirection = useScrollDirection();
  let feedSwitcherOpen = $state(false);
  let notifSheetOpen = $state(false);

  function scrollToTop() {
    appScrollTo({ top: 0, behavior: 'smooth' });
  }

  // Channel create/edit from the mobile switcher routes through the always-mounted
  // sidebar modal, then navigates to the new/edited channel on the feed page.
  function handleCreateChannel(type: 'feed' | 'saved' = 'feed') {
    feedSwitcherOpen = false;
    sidebarStore.openChannelModal(null, type);
  }

  function handleEditChannel(id: number) {
    feedSwitcherOpen = false;
    sidebarStore.openChannelModal(id);
  }
</script>

{#snippet tagChips(row: HighlightLibraryRow)}
  {#each row.tags as tag (tag)}
    <button
      class="tag-chip"
      class:active={filter.tag?.toLowerCase() === tag.toLowerCase()}
      onclick={() => toggleTagFilter(tag)}
      title={`Show highlights tagged ${tag}`}>#{tag}</button
    >
  {/each}
{/snippet}

{#snippet rowActions(row: HighlightLibraryRow, card = false)}
  <span class="row-actions">
    <button
      class="action-btn pin-btn"
      class:on={row.pinnedAt !== undefined}
      onclick={() => togglePin(row)}
      title={row.pinnedAt !== undefined ? 'Unpin' : 'Pin to top'}
      aria-label={row.pinnedAt !== undefined ? 'Unpin' : 'Pin to top'}
      aria-pressed={row.pinnedAt !== undefined}
    >
      <Icon name="pin" size={15} />
    </button>
    {#if !card}
      <button
        class="action-btn"
        onclick={(e) => openTagEditor(e.currentTarget, row)}
        title="Tag"
        aria-label="Tag"
      >
        <Icon name="tag" size={15} />
      </button>
      <button
        class="action-btn"
        onclick={(e) => openNoteEditor(e, row)}
        title={row.note ? 'Edit note' : 'Add a note'}
        aria-label={row.note ? 'Edit note' : 'Add a note'}
      >
        <Icon name="message-circle" size={15} />
      </button>
      {#if canPublish(row)}
        <button
          class="action-btn"
          onclick={() => handleSaveToMargin(row)}
          disabled={publishing.has(row.id)}
          title="Publish to Margin (public)"
          aria-label="Publish to Margin (public)"
        >
          <Icon name="margin" size={15} />
        </button>
      {:else if row.isMargin}
        <!-- Holds Publish's place once it's done, so the buttons don't shift
             under the pointer, and says where the highlight now lives. -->
        <span class="action-btn published" title="Published on Margin">
          <Icon name="margin" size={15} />
          <span class="sr-only">Published on Margin</span>
        </span>
      {/if}
    {/if}
    <span class="more">
      <PopoverMenu items={moreItems(row, card)} />
    </span>
  </span>
{/snippet}

{#snippet rowMeta(row: HighlightLibraryRow)}
  <span class="row-meta">
    <span class="time">{formatRelativeTime(row.createdAt)}</span>
    {@render flags(row)}
  </span>
{/snippet}

{#snippet flags(row: HighlightLibraryRow)}
  {#if row.reading}
    <span class="flag">{readingName(row.reading)}</span>
  {/if}
  {#if REVIEW_INTENT_BADGE[row.intent]}
    <span class="flag">
      <Icon name={row.intent === 'never' ? 'circle-slash' : 'clock'} size={12} />
      {REVIEW_INTENT_BADGE[row.intent]}
    </span>
  {/if}
{/snippet}

{#snippet words(row: HighlightLibraryRow)}
  <span class="quote" class:cut={isCut(row)}><mark>{row.text}</mark></span>
{/snippet}

<!-- A passage in the wide new design: there to read, and it opens its piece at it. -->
{#snippet passage(row: HighlightLibraryRow)}
  <li class="highlight-row passage" data-passage={row.id}>
    {#if row.source.displayItem || row.source.url}
      <button
        class="passage-quote"
        data-step=""
        title="Open the article here"
        onclick={() => openSource(row.source, row.id)}
      >
        {@render words(row)}
      </button>
    {:else}
      {@render words(row)}
    {/if}
    {#if row.text.length > LONG_PASSAGE}
      <button
        class="show-more"
        aria-expanded={isOpen(row)}
        onclick={(e) => toggleRow(e.currentTarget, row)}
      >
        {isOpen(row) ? 'Show less' : 'Show more'}
      </button>
    {/if}
    {#if row.note}
      <p class="row-note">{row.note}</p>
    {/if}
    {#if row.tags.length > 0 || row.reading || row.isMargin || REVIEW_INTENT_BADGE[row.intent]}
      <div class="passage-foot">
        {@render tagChips(row)}
        {@render flags(row)}
        {#if row.isMargin}
          <span class="flag" title="Published on Margin">
            <Icon name="margin" size={12} /> On Margin
          </span>
        {/if}
      </div>
    {/if}
    <span class="quick">
      <button
        class="action-btn"
        class:on={row.pinnedAt !== undefined}
        onclick={() => togglePin(row)}
        title={row.pinnedAt !== undefined ? 'Unpin' : 'Pin to top'}
        aria-label={row.pinnedAt !== undefined ? 'Unpin' : 'Pin to top'}
      >
        <Icon name="pin" size={15} />
      </button>
      <button
        class="action-btn"
        onclick={(e) => openNoteEditor(e, row)}
        title={row.note ? 'Edit note' : 'Add a note'}
        aria-label={row.note ? 'Edit note' : 'Add a note'}
      >
        <Icon name="message-circle" size={15} />
      </button>
      <button
        class="action-btn"
        onclick={(e) => openTagEditor(e.currentTarget, row)}
        title="Tag"
        aria-label="Tag"
      >
        <Icon name="tag" size={15} />
      </button>
    </span>
    <span class="more"><PopoverMenu items={moreItems(row, false, true)} label="More" /></span>
  </li>
{/snippet}

{#snippet review()}
  {#if highlightReviewStore.hasHighlights}
    <a class="review-link" href="/highlights/review">
      <Icon name="quote" size={15} />
      <span>Look back</span>
    </a>
  {/if}
{/snippet}

{#snippet sides()}
  <div class="sides"><ShelfSwitch side="highlights" /></div>
{/snippet}

<div class="highlights-page" class:lies-on-ground={newDesign.on}>
  {#if newDesign.on}
    <div class="title-row">
      <!-- The Shelf's other side. On a phone Look back is with the chips. -->
      {#if mobileStore.isMobile}
        <PageTitle title="Shelf">{@render sides()}</PageTitle>
      {:else}
        <PageTitle title="Shelf" menu={sides}>
          {#if rows.length > 0}
            <label class="find">
              <Icon name="search" size={15} />
              <input
                bind:value={filter.query}
                onkeydown={onSearchKeydown}
                type="search"
                placeholder="Highlights and notes"
                aria-label="Search highlights"
              />
            </label>
            <PopoverMenu items={sortItems} label="Sort: {sortLabel}">
              {#snippet trigger()}
                <span class="sort-trigger">{sortLabel}<Icon name="chevron-down" size={14} /></span>
              {/snippet}
            </PopoverMenu>
          {/if}
          {@render review()}
        </PageTitle>
      {/if}
    </div>
  {:else}
    <header class="highlights-header" use:shellToolbar>
      <div class="header-inner">
        <NavigationDropdown currentTitle="Highlights" />
        {@render review()}
      </div>
    </header>
  {/if}

  <!-- Sync with Margin, and what it's doing, where its highlights are. In the wide new
       design it's at the end of the filters. -->
  {#if !newDesign.active}
    <MarginSyncControl variant="bar" returnUrl="/highlights" />
  {/if}

  {#if rows.length === 0}
    <div class="empty-wrap">
      <EmptyState
        title="No highlights yet"
        description="Highlight a passage while reading — double-click a paragraph or select text — and it'll collect here."
        icon="🖍️"
      />
    </div>
  {:else}
    <div class="library" class:wide={newDesign.active}>
      {#if !newDesign.active}
        <!-- The rail: search, then the questions you ask of your highlights. -->
        <aside class="rail" aria-label="Filter highlights">
          <label class="search-field">
            <Icon name="search" size={15} />
            <input
              bind:value={filter.query}
              onkeydown={onSearchKeydown}
              type="search"
              placeholder="Search highlights"
              aria-label="Search highlights"
            />
          </label>

          <nav class="rail-section" aria-label="Views">
            {#each visibleViews as view (view.id)}
              <button
                class="rail-item"
                class:active={filter.view === view.id}
                aria-current={filter.view === view.id ? 'true' : undefined}
                onclick={() => setView(view.id)}
              >
                <Icon name={view.icon} size={15} />
                <span class="rail-label">{view.label}</span>
                <span class="rail-count">{facets.views[view.id]}</span>
              </button>
            {/each}
          </nav>

          {#if facets.tags.length > 0}
            <div class="rail-section">
              <h2 class="rail-heading">Tags</h2>
              {#each facets.tags as { tag, count } (tag)}
                <button
                  class="rail-item"
                  class:active={filter.tag?.toLowerCase() === tag.toLowerCase()}
                  aria-pressed={filter.tag?.toLowerCase() === tag.toLowerCase()}
                  onclick={() => toggleTagFilter(tag)}
                >
                  <span class="hash">#</span>
                  <span class="rail-label">{tag}</span>
                  <span class="rail-count">{count}</span>
                </button>
              {/each}
            </div>
          {/if}

          <div class="rail-section">
            <h2 class="rail-heading">Sources</h2>
            {#each railSources as { source, count } (source.itemKey)}
              <button
                class="rail-item source-item"
                class:active={filter.sourceKey === source.itemKey}
                aria-pressed={filter.sourceKey === source.itemKey}
                onclick={() => toggleSourceFilter(source.itemKey)}
                title={source.title}
              >
                <span class="rail-label">{source.title}</span>
                <span class="rail-count">{count}</span>
              </button>
            {/each}
            {#if facets.sources.length > SOURCES_COLLAPSED}
              <button class="rail-more" onclick={() => (showAllSources = !showAllSources)}>
                {showAllSources ? 'Show fewer' : `Show all ${facets.sources.length}`}
              </button>
            {/if}
          </div>
        </aside>
      {/if}

      <section class="results" aria-label="Highlights">
        <!-- With no rail, the same controls are a search field and a row of chips. In the
             wide new design the field is beside the page's name. -->
        <div class="compact-controls">
          <!-- The new design has Search in reach on every phone page. What a wider
               window looked for stays until it's cleared. -->
          {#if !newDesign.on || (filter.query && !newDesign.active)}
            <label class="search-field">
              <Icon name="search" size={15} />
              <input
                bind:value={filter.query}
                onkeydown={onSearchKeydown}
                type="search"
                placeholder="Search highlights"
                aria-label="Search highlights"
              />
            </label>
          {/if}
          <div class="chip-row" role="group" aria-label="Filter highlights">
            {#if newDesign.active && activeSource}
              <button
                class="chip active"
                onclick={() => (filter.sourceKey = null)}
                title="Clear source filter"
                aria-label={`Clear source filter: ${activeSource.title}`}
              >
                <span class="active-filter-label">{activeSource.title}</span>
                <Icon name="x" size={12} />
              </button>
            {/if}
            {#if newDesign.on && !newDesign.active && highlightReviewStore.hasHighlights}
              <a class="chip" href="/highlights/review">
                <Icon name="quote" size={13} />
                Look back
              </a>
            {/if}
            {#each visibleViews.filter((v) => v.id !== 'all') as view (view.id)}
              <button
                class="chip"
                class:active={filter.view === view.id}
                aria-pressed={filter.view === view.id}
                onclick={() => setView(filter.view === view.id ? 'all' : view.id)}
              >
                <Icon name={view.icon} size={13} />
                {view.label}
              </button>
            {/each}
            {#each chipTags as { tag } (tag)}
              <button
                class="chip"
                class:active={filter.tag?.toLowerCase() === tag.toLowerCase()}
                aria-pressed={filter.tag?.toLowerCase() === tag.toLowerCase()}
                onclick={() => toggleTagFilter(tag)}
                ><span class="active-filter-label">#{tag}</span></button
              >
            {/each}
            {#if newDesign.active && facets.tags.length > TAGS_COLLAPSED}
              <button
                class="chip"
                aria-expanded={showAllTags}
                onclick={() => (showAllTags = !showAllTags)}
              >
                {showAllTags ? 'Fewer tags' : `All ${facets.tags.length} tags`}
              </button>
            {/if}
          </div>
          {#if newDesign.active}
            <MarginSyncControl variant="inline" returnUrl="/highlights" />
          {/if}
        </div>

        {#if newDesign.active}
          <p class="sr-only" role="status">
            {matches.length}
            {matches.length === 1 ? 'highlight' : 'highlights'}
          </p>
        {:else}
          <div class="results-bar">
            <span class="result-count">
              {matches.length}
              {matches.length === 1 ? 'highlight' : 'highlights'}
            </span>
            {#if activeSource}
              <button
                class="active-filter"
                onclick={() => (filter.sourceKey = null)}
                title="Clear source filter"
                aria-label={`Clear source filter: ${activeSource.title}`}
              >
                <span class="active-filter-label">{activeSource.title}</span>
                <Icon name="x" size={12} />
              </button>
            {/if}
            {#if filter.tag}
              <button
                class="active-filter"
                onclick={() => (filter.tag = null)}
                title="Clear tag filter"
                aria-label={`Clear tag filter: ${filter.tag}`}
              >
                <span class="active-filter-label">#{filter.tag}</span>
                <Icon name="x" size={12} />
              </button>
            {/if}
            {#if isFiltered}
              <button class="clear-btn" onclick={clearFilters}>Clear</button>
            {/if}
            <div class="list-controls">
              {#if listed.length > 0}
                <button class="expand-all" onclick={toggleAll}>
                  {everyOpen ? 'Collapse all' : 'Expand all'}
                </button>
              {/if}
              <label class="sort">
                <span class="sr-only">Sort</span>
                <select bind:value={sort}>
                  {#each SORTS as option (option.id)}
                    <option value={option.id}>{option.label}</option>
                  {/each}
                </select>
              </label>
            </div>
          </div>
        {/if}

        {#if matches.length === 0}
          <div class="no-matches">
            <p>No highlights match.</p>
            <button class="clear-btn" onclick={clearFilters}>Clear filters</button>
          </div>
        {/if}

        {#if pinned.length > 0}
          <div class="pinned">
            <h2 class="section-heading"><Icon name="pin" size={13} /> Pinned</h2>
            <ul class="pinned-grid">
              {#each pinned as row (row.id)}
                <li class="pinned-card" data-pinned-card={row.id}>
                  <button
                    class="pinned-quote"
                    data-step={newDesign.active ? '' : undefined}
                    onclick={() => openSource(row.source, newDesign.active ? row.id : undefined)}
                  >
                    <mark>{row.text}</mark>
                  </button>
                  {#if row.note}
                    <p class="pinned-note">{row.note}</p>
                  {/if}
                  {#if row.tags.length > 0}
                    <div class="tags">{@render tagChips(row)}</div>
                  {/if}
                  <div class="pinned-footer">
                    <button class="source-link" onclick={() => openSource(row.source)}>
                      {piece.opening === row.source.itemKey ? 'Opening…' : row.source.title}
                    </button>
                    {@render rowActions(row, true)}
                  </div>
                </li>
              {/each}
            </ul>
          </div>
          {#if listed.length > 0}
            <h2 class="section-heading">All highlights</h2>
          {/if}
        {/if}

        <div class="highlight-list packed" use:packCards={22}>
          {#each groups as { source, rows: sourceRows } (source.itemKey)}
            {@const count = countBySource.get(source.itemKey)}
            {@const pinnedCount = pinnedBySource.get(source.itemKey)}
            <article class="source-card">
              <header class="source-header">
                <h3 class="source-title">
                  <button onclick={() => openSource(source)} title="Open article">
                    {source.title}
                  </button>
                </h3>
                <p class="source-info">
                  {#if piece.opening === source.itemKey}
                    <span>Opening…</span>
                    <span class="dot">·</span>
                  {:else if source.domain && source.domain !== source.title}
                    <span class="domain">{source.domain}</span>
                    <span class="dot">·</span>
                  {/if}
                  <span class="source-count">
                    {count}
                    {count === 1 ? 'highlight' : 'highlights'}
                  </span>
                  {#if newDesign.active}
                    <span class="dot">·</span>
                    <span class="time">{formatRelativeTime(lastBySource.get(source.itemKey)!)}</span
                    >
                  {:else if pinnedCount}
                    <span class="dot">·</span>
                    <span class="source-count">{pinnedCount} pinned</span>
                  {/if}
                </p>
              </header>
              <ul class="source-rows">
                {#each sourceRows as row (row.id)}
                  {#if newDesign.active}
                    {@render passage(row)}
                  {:else}
                    {@const open = isOpen(row)}
                    <li class="highlight-row" class:open>
                      <button
                        class="quote-btn"
                        aria-expanded={open}
                        onclick={(e) => toggleRow(e.currentTarget, row)}
                      >
                        <span class="quote"><mark>{row.text}</mark></span>
                        {#if row.note && !open && !newDesign.on}
                          <span class="has-note" title="Has a note">
                            <Icon name="message-circle" size={14} />
                            <span class="sr-only">Has a note</span>
                          </span>
                        {/if}
                        <span class="chevron"><Icon name="chevron-down" size={16} /></span>
                      </button>
                      {#if row.note && newDesign.on}
                        <p class="row-note beside">{row.note}</p>
                      {/if}
                      {#if open}
                        <div class="row-details">
                          {#if row.note && !newDesign.on}
                            <p class="row-note">{row.note}</p>
                          {/if}
                          <div class="row-footer">
                            {@render rowMeta(row)}
                            {#if row.tags.length > 0}
                              <span class="tags">{@render tagChips(row)}</span>
                            {/if}
                            {@render rowActions(row)}
                          </div>
                        </div>
                      {/if}
                    </li>
                  {/if}
                {/each}
              </ul>
            </article>
          {/each}
        </div>

        <InfiniteScrollSentinel
          {hasMore}
          isLoading={false}
          onLoadMore={() => (loadedCount += PAGE_SIZE)}
        />
      </section>
    </div>
  {/if}

  {#if mobileStore.isMobile && !readerItem}
    <MobileBottomBar
      controlsVisible={scrollDirection.controlsVisible}
      currentTitle="Highlights"
      onScrollToTop={scrollToTop}
      onOpenFeedSwitcher={() => {
        perfBegin(PERF_SHEET_OPEN);
        feedSwitcherOpen = true;
      }}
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
        currentTitle="Highlights"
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
  <ReaderPages {reader} {headedTo}>
    {#snippet children(item)}
      <SavedReader readerItem={item} onClose={() => reader.closeItem(item)} />
    {/snippet}
  </ReaderPages>
{/if}

{#if noteEditor}
  <HighlightPopover
    mode="view"
    initialView="note"
    anchorRect={noteEditor.anchorRect}
    existingNote={noteEditor.row.note ?? ''}
    onSaveNote={handleSaveNote}
    onClose={() => (noteEditor = null)}
  />
{/if}

{#if tagEditor && tagEditorRow}
  <HighlightTagPicker
    anchor={tagEditor.anchor}
    tags={tagEditorRow.tags}
    vocabulary={tagVocabulary}
    onChange={handleTagsChange}
    onClose={() => (tagEditor = null)}
  />
{/if}

<RemoveHighlightModal
  open={Boolean(removePrompt)}
  onMargin={Boolean(removePrompt?.isMargin)}
  onRemove={confirmRemove}
  onclose={() => (removePrompt = null)}
/>

<style>
  .highlights-page {
    width: 100%;
  }

  /* Moved into the shell's toolbar strip (see FeedPageHeader): it rides on the
     ground colour above the content card, which supplies the separation the
     scroll-aware divider used to. */
  .highlights-header {
    background: transparent;
  }

  /* Full card width: title on the card's left edge, Review on its right — see
     FeedPageHeader. The pill's own border is its visual edge, so unlike the
     borderless icon buttons there it needs no negative margin to sit flush. */
  .header-inner {
    min-height: var(--shell-bar-height);
    padding: 0.25rem var(--shell-bar-inset);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }

  /* Quiet entry into the review deck — a link, not a call to action. */
  .review-link {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 36px;
    padding: 0.25rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    /* On two lines it would push the switch beside the page's name down. */
    white-space: nowrap;
    text-decoration: none;
    transition:
      color 0.15s ease,
      border-color 0.15s ease;
  }

  .review-link:hover {
    color: var(--color-primary);
    border-color: var(--color-primary);
  }

  /* Where the Shelf's own page has its name (.shelf-body), so the switch stays put
     when you flip. */
  .title-row {
    max-width: 1240px;
    margin: 0 auto;
    padding-top: 0.5rem;
  }

  .sides {
    display: flex;
    flex: none;
    margin-left: 0.75rem;
  }

  .empty-wrap {
    max-width: 800px;
    margin: 0 auto;
    padding: 0.5rem;
  }

  /* --- Two columns: the rail of filters, then the results ------------------ */

  .library {
    display: grid;
    grid-template-columns: 14rem minmax(0, 1fr);
    gap: 2rem;
    max-width: 1080px;
    margin: 0 auto;
    padding: 1rem 1.5rem 3rem;
  }

  .rail {
    position: sticky;
    top: 1rem;
    align-self: start;
    max-height: calc(100vh - var(--places-bar-height) - var(--shell-bar-height, 3rem) - 2rem);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .search-field {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    height: 2.25rem;
    padding: 0 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 0.5rem;
    color: var(--color-text-secondary);
    background: var(--color-bg);
    transition: border-color 0.15s;
  }

  .search-field:focus-within {
    border-color: var(--color-primary);
  }

  .search-field input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: none;
    background: transparent;
    color: var(--color-text);
    font-size: var(--text-sm);
    outline: none;
  }

  .rail-section {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .rail-heading {
    margin: 0 0 0.25rem;
    padding: 0 0.625rem;
    font-size: var(--text-2xs);
    font-weight: var(--weight-semibold);
    text-transform: uppercase;
    letter-spacing: var(--tracking-wide);
    color: var(--color-text-secondary);
  }

  .rail-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    min-height: 2rem;
    padding: 0 0.625rem;
    border: none;
    border-radius: 0.5rem;
    background: none;
    color: var(--color-text);
    font-size: var(--text-sm);
    text-align: left;
    cursor: pointer;
    transition: background-color 0.15s;
  }

  .rail-item :global(svg) {
    flex-shrink: 0;
    color: var(--color-text-secondary);
  }

  .rail-item:hover {
    background: var(--color-bg-secondary);
  }

  .rail-item.active {
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    color: var(--color-primary);
  }

  .rail-item.active :global(svg),
  .rail-item.active .hash {
    color: var(--color-primary);
  }

  .rail-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rail-count {
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
    font-variant-numeric: tabular-nums;
  }

  .hash {
    width: 15px;
    text-align: center;
    color: var(--color-text-secondary);
  }

  .rail-more {
    align-self: flex-start;
    margin-top: 0.125rem;
    padding: 0.25rem 0.625rem;
    border: none;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    cursor: pointer;
  }

  .rail-more:hover {
    color: var(--color-primary);
  }

  /* --- Results ----------------------------------------------------------------- */

  .compact-controls {
    display: none;
  }

  .results-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem;
    min-height: 2.25rem;
    margin-bottom: 0.75rem;
  }

  .result-count {
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    font-variant-numeric: tabular-nums;
  }

  .active-filter {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    max-width: 16rem;
    padding: 0.125rem 0.5rem;
    border: none;
    border-radius: 999px;
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    color: var(--color-primary);
    font-size: var(--text-xs);
    cursor: pointer;
  }

  .active-filter-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .clear-btn {
    padding: 0.125rem 0.375rem;
    border: none;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .clear-btn:hover {
    color: var(--color-primary);
  }

  .expand-all {
    height: 2rem;
    padding: 0 0.5rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    cursor: pointer;
  }

  .expand-all:hover {
    color: var(--color-primary);
  }

  .list-controls {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    margin-left: auto;
  }

  .sort select {
    height: 2rem;
    padding: 0 0.5rem;
    border: 1px solid var(--color-border);
    border-radius: 0.5rem;
    background: var(--color-bg);
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    cursor: pointer;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .no-matches {
    padding: 3rem 1rem;
    text-align: center;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .no-matches p {
    margin: 0 0 0.5rem;
  }

  .section-heading {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    margin: 0 0 0.5rem;
    font-size: var(--text-2xs);
    font-weight: var(--weight-semibold);
    text-transform: uppercase;
    letter-spacing: var(--tracking-wide);
    color: var(--color-text-secondary);
  }

  /* --- Pinned shelf: the few that matter, as cards ------------------------------- */

  .pinned {
    margin-bottom: 1.75rem;
  }

  .pinned-grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
    gap: 0.75rem;
  }

  .pinned-card {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.875rem 1rem 0.625rem;
    border: 1px solid var(--color-border);
    border-radius: 0.5rem;
    background: var(--color-bg);
  }

  .pinned-quote {
    display: -webkit-box;
    -webkit-line-clamp: 5;
    line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
    padding: 0 0 0 0.75rem;
    border: none;
    border-left: 3px solid color-mix(in srgb, #f5c518 70%, transparent);
    background: none;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
    line-height: var(--leading-relaxed, 1.6);
    text-align: left;
    cursor: pointer;
  }

  .pinned-note {
    margin: 0;
    padding-left: 0.75rem;
    font-size: var(--text-sm);
    line-height: var(--leading-relaxed, 1.6);
    color: var(--color-text-secondary);
    white-space: pre-wrap;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .pinned-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    margin-top: auto;
    padding-left: 0.75rem;
  }

  .pinned-footer .source-link {
    flex: 1;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  /* Tags and the footer sink to the card's foot together, so cards in a row
     line their sources up whatever the passage length. */
  .pinned-card .tags {
    margin-top: auto;
    padding-left: 0.75rem;
  }

  .pinned-card .tags + .pinned-footer {
    margin-top: 0;
  }

  /* --- The list: a card per source, a line per highlight ------------------------- */

  .highlight-list {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  /* On the ground, as many columns of cards as fit, and a passage starts with a
     few lines rather than one. */
  :global(html.new-design) .library {
    max-width: 1240px;
    padding-inline: 1rem;
  }

  :global(html.new-design) .source-card,
  :global(html.new-design) .pinned-card {
    border-color: transparent;
    border-radius: 14px;
    box-shadow: var(--shadow-ground);
  }

  :global(html.new-design) .source-header {
    border-bottom-color: transparent;
    border-radius: 14px;
    background: var(--color-bg);
  }

  /* A highlight looks as it does in its text: marked, in the reading font. A very long
     one is cut until it's opened. */
  :global(html.new-design) :is(.quote, .pinned-quote) {
    display: -webkit-box;
    -webkit-line-clamp: 9;
    line-clamp: 9;
    -webkit-box-orient: vertical;
    padding-left: 0;
    border-left: none;
    font-family: var(--article-font);
    white-space: normal;
    overflow-wrap: anywhere;
  }

  :global(html.new-design) .pinned-quote {
    -webkit-line-clamp: 5;
    line-clamp: 5;
  }

  :global(html.new-design) .highlight-row.open .quote {
    display: block;
  }

  mark {
    background: none;
    color: inherit;
  }

  :global(html.new-design) mark {
    padding: 0.1em 0;
    background: color-mix(in srgb, #f5c518 32%, transparent);
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
  }

  :global(html.new-design) .quote-btn {
    align-items: flex-start;
    padding-top: 0.75rem;
  }

  :global(html.new-design) .chevron {
    margin-top: 0.25rem;
  }

  :global(html.new-design) .row-details {
    padding-left: 1rem;
  }

  :global(html.new-design) :is(.pinned-note, .pinned-footer, .pinned-card .tags) {
    padding-left: 0;
  }

  .row-note.beside {
    margin: 0;
    padding: 0 2.75rem 0.75rem 1rem;
  }

  /* --- The wide new design: no rail, and passages whole --------------------------- */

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
    height: 2.25rem;
    padding: 0;
    border: none;
    outline: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
  }

  .find input::placeholder {
    color: var(--ground-dim);
    opacity: 1;
  }

  .title-row :global(.popover-menu > button) {
    padding: 0;
    border: none;
    border-radius: 8px;
    background: none;
    font: inherit;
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

  .library.wide {
    display: block;
    padding-top: 0;
  }

  .wide .compact-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 0.5rem 1.5rem;
    margin-bottom: 1.5rem;
  }

  /* The first chip's words stand under the page's name. */
  .wide .chip-row {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    min-width: 50%;
    gap: 0.25rem;
    margin-left: -0.75rem;
  }

  .wide .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    max-width: 20rem;
    height: 2rem;
    padding: 0 0.75rem;
    border: none;
    border-radius: 999px;
    background: none;
    color: var(--ground-dim);
    font-size: var(--text-sm);
    white-space: nowrap;
  }

  .wide .chip:hover {
    background: color-mix(in srgb, var(--ground-dim) 12%, transparent);
    color: var(--color-text);
  }

  .wide .chip.active {
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    color: var(--color-primary);
  }

  /* The columns under it. */
  .wide .pinned-grid {
    grid-template-columns: repeat(auto-fill, minmax(22rem, 1fr));
    gap: 1rem;
  }

  .wide .section-heading {
    font-size: var(--text-sm);
    text-transform: none;
    letter-spacing: normal;
  }

  .wide .source-header {
    position: static;
    padding-block: 0.875rem 0.25rem;
  }

  .wide .source-rows {
    padding-bottom: 0.5rem;
  }

  .passage {
    position: relative;
    padding: 0.625rem 2.75rem 0.625rem 1rem;
  }

  .wide .passage + .passage {
    border-top: none;
  }

  .passage-quote {
    display: block;
    width: 100%;
    padding: 0;
    border: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    text-align: left;
  }

  .wide .passage .quote {
    display: block;
  }

  .wide .passage .quote.cut {
    display: -webkit-box;
    -webkit-line-clamp: 9;
    line-clamp: 9;
  }

  .passage-quote:focus-visible,
  .pinned-quote:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 4px;
    border-radius: 4px;
  }

  .passage-quote:hover mark {
    background: color-mix(in srgb, #f5c518 48%, transparent);
  }

  .show-more {
    padding: 0.25rem 0;
    border: none;
    background: none;
    color: var(--color-primary);
    font-size: var(--text-sm);
  }

  .passage .row-note {
    margin: 0.375rem 0 0;
  }

  .passage-foot {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.5rem;
    margin-top: 0.375rem;
    /* Tags stay out from under the buttons that come up. */
    padding-right: 5rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .passage-foot .tag-chip {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .passage > .more {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
  }

  /* The quickest three come up under the pointer, clear of the menu, which has them too. */
  .quick {
    position: absolute;
    right: 2.75rem;
    bottom: -0.75rem;
    z-index: 2;
    display: flex;
    padding: 2px;
    border-radius: 10px;
    background: var(--ground-float);
    box-shadow:
      0 0 0 1px var(--color-border),
      0 4px 16px rgba(15, 31, 46, 0.18);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.12s;
  }

  .passage:hover .quick,
  .quick:has(:focus-visible) {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: none) {
    .quick {
      display: none;
    }
  }

  .source-card {
    border: 1px solid var(--color-border);
    border-radius: 0.5rem;
    background: var(--color-bg);
  }

  /* Stays put while its highlights scroll, so a long card never loses its title. */
  .source-header {
    position: sticky;
    /* The shell's scroller is padded; stick to its edge, not inside the padding. */
    top: -0.5rem;
    z-index: 1;
    padding: 0.625rem 1rem;
    border-bottom: 1px solid var(--color-border);
    border-radius: calc(0.5rem - 1px) calc(0.5rem - 1px) 0 0;
    background: var(--color-bg-secondary);
  }

  .source-title {
    margin: 0;
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    line-height: 1.35;
  }

  .source-title button {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    padding: 0;
    border: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .source-title button:hover {
    color: var(--color-primary);
  }

  .source-info {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    margin: 0.125rem 0 0;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .source-count {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .source-rows {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .highlight-row + .highlight-row {
    border-top: 1px solid var(--color-border);
  }

  /* Focus and closing a passage scroll to these: land clear of the card's header. */
  .highlight-row button {
    scroll-margin-top: calc(6rem + var(--safe-area-top));
  }

  .quote-btn {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    min-height: 2.75rem;
    padding: 0.5rem 0.75rem 0.5rem 1rem;
    border: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .quote-btn:hover .chevron {
    color: var(--color-text);
  }

  .quote {
    flex: 1;
    min-width: 0;
    padding-left: 0.75rem;
    border-left: 3px solid color-mix(in srgb, #f5c518 70%, transparent);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-md);
    line-height: var(--leading-relaxed, 1.6);
  }

  .highlight-row.open .quote-btn {
    align-items: flex-start;
    padding-top: 0.75rem;
  }

  .highlight-row.open .quote {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .has-note,
  .chevron {
    display: flex;
    flex-shrink: 0;
    color: var(--color-text-secondary);
  }

  .highlight-row.open .chevron {
    margin-top: 0.25rem;
    transform: rotate(180deg);
  }

  /* Lined up with the passage, past its gold rule. */
  .row-details {
    padding: 0 0.75rem 0.5rem calc(1.75rem + 3px);
  }

  .row-note {
    margin: 0 0 0.25rem;
    font-size: var(--text-sm);
    line-height: var(--leading-relaxed, 1.6);
    color: var(--color-text-secondary);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .row-footer {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.25rem 0.75rem;
  }

  .row-footer .row-actions {
    margin-left: auto;
  }

  .row-meta {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-width: 0;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .source-link {
    min-width: 0;
    max-width: 22rem;
    padding: 0;
    border: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    font-weight: var(--weight-medium);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
  }

  .source-link:hover {
    color: var(--color-primary);
  }

  .domain {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot {
    opacity: 0.6;
  }

  .time {
    white-space: nowrap;
  }

  .flag {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    white-space: nowrap;
  }

  .tags {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .tag-chip {
    padding: 0 0.375rem;
    border: none;
    border-radius: 999px;
    background: var(--color-bg-secondary);
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    line-height: 1.6;
    cursor: pointer;
  }

  .tag-chip:hover,
  .tag-chip.active {
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    color: var(--color-primary);
  }

  /* Always shown on an open highlight: hiding them until hover made pinning and
     publishing hard to find. */
  .row-actions {
    display: flex;
    align-items: center;
    gap: 0.125rem;
    flex-shrink: 0;
  }

  .action-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
    transition:
      background-color 0.15s,
      color 0.15s;
  }

  .action-btn:hover {
    background: var(--color-bg-secondary);
    color: var(--color-text);
  }

  .action-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .action-btn.published {
    cursor: default;
    opacity: 0.45;
  }

  .action-btn.published:hover {
    background: none;
  }

  .action-btn.on {
    color: var(--color-primary);
  }

  .action-btn.on :global(svg path) {
    fill: currentColor;
  }

  /* --- Below the rail breakpoint: chips instead of a rail ----------------------- */

  @media (--shell-mobile) {
    .highlights-header {
      display: none;
    }

    .highlights-page {
      padding-top: 0.5rem;
      padding-bottom: calc(var(--bottom-bar-height) + var(--safe-area-bottom) + 1rem);
    }

    :global(html.new-design) .highlights-page {
      padding-top: 0;
    }

    .title-row {
      padding: 0;
    }

    .sides {
      flex: 1 0 100%;
      margin: 0;
    }

    /* The page itself scrolls here, up under the status bar. */
    .source-header {
      top: var(--safe-area-top);
    }

    .library {
      display: block;
      padding: 0.25rem 1rem 2rem;
    }

    .rail {
      display: none;
    }

    .compact-controls {
      display: flex;
      flex-direction: column;
      gap: 0.625rem;
      margin-bottom: 0.75rem;
    }

    .chip-row {
      display: flex;
      gap: 0.375rem;
      overflow-x: auto;
      scrollbar-width: none;
      margin: 0 -1rem;
      padding: 0 1rem;
    }

    .chip-row::-webkit-scrollbar {
      display: none;
    }

    .chip {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      flex-shrink: 0;
      height: 2rem;
      padding: 0 0.75rem;
      border: 1px solid var(--color-border);
      border-radius: 999px;
      background: var(--color-bg);
      color: var(--color-text-secondary);
      font-size: var(--text-sm);
      white-space: nowrap;
      text-decoration: none;
      cursor: pointer;
    }

    .chip.active {
      border-color: var(--color-primary);
      background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
      color: var(--color-primary);
    }

    /* A plain stack: a horizontal scroller would clip each card's ⋯ menu. */
    .pinned-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  /* iOS Safari zooms into any focused field under 16px (see e2e/ios-zoom). */
  @media (hover: none) and (pointer: coarse) {
    .find input,
    .search-field input,
    .sort select {
      font-size: 16px;
    }
  }

  @media (prefers-color-scheme: dark) {
    .action-btn:hover {
      background: rgba(255, 255, 255, 0.08);
    }
  }
</style>
