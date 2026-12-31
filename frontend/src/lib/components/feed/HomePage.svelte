<script lang="ts" module>
  import { formatReadTime, formatTimeLeft } from '$lib/utils/readTime';
  // Home's "From your saved" sample, kept across visits for the session.
  let sessionSample: string[] | null = null;
  // Posts opened from "New from what you follow" this session: they stay in the
  // lane (dimmed, as read) rather than vanishing under the reader.
  const openedFromFollowed = new Set<string>();
  // The sample the next cold start opens with, drawn once a session and
  // written into Home's snapshot (see utils/homeSnapshot.ts).
  let nextSample: string[] | null = null;
</script>

<script lang="ts">
  import { isSavesChannel } from '$lib/utils/savesChannel';
  import { shellToolbar } from '$lib/actions/shell-toolbar';
  import { appScrollTo } from '$lib/utils/appScroll';
  import {
    buildHighlightSourceLookups,
    domainFromUrl,
    highlightQuote,
    resolveHighlightSource,
    type HighlightSource,
  } from '$lib/utils/highlightSource';
  import type { HighlightEntry } from '$lib/utils/highlightReview';
  import { updateHighlightNoteOnMargin } from '$lib/services/marginHighlights';
  // The Home view: the default landing surface. Not a feed — a composition of
  // lanes drawn from the reader's saved pile (Continue reading / From your saved
  // / Recently saved, then one lane per room, Shelf collection and saved
  // channel), so opening the app offers something to read rather than an
  // undifferentiated river. The reader can hide and reorder sections
  // (Customize; see utils/homeLayout.ts).
  // Reuses the saved-list reader stack so a tile opens the same in-app reader as
  // everywhere else.
  import { onMount, tick, untrack } from 'svelte';
  import { browser } from '$app/environment';
  import {
    readHomeSnapshot,
    snapshotImageUrls,
    toSnapshotCard,
    writeHomeSnapshot,
    type HomeSnapshot,
    type SnapshotAction,
    type SnapshotCard,
    type SnapshotSection,
  } from '$lib/utils/homeSnapshot';
  import { keepCardImages } from '$lib/services/cardImages';
  import NavigationDropdown from '$lib/components/NavigationDropdown.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LibraryEmptyState from '$lib/components/LibraryEmptyState.svelte';
  import ReaderPages from '$lib/components/feed/ReaderPages.svelte';
  import SavedReader from '$lib/components/feed/SavedReader.svelte';
  import MobileBottomBar from '$lib/components/feed/MobileBottomBar.svelte';
  import MobileFeedSwitcher from '$lib/components/feed/MobileFeedSwitcher.svelte';
  import { perfBegin, PERF_SHEET_OPEN } from '$lib/utils/perfMarks';
  import BottomSheet from '$lib/components/common/BottomSheet.svelte';
  import NotificationList from '$lib/components/NotificationList.svelte';
  import HomeLane from '$lib/components/feed/HomeLane.svelte';
  import HomeDesk, { type DeskPiece } from '$lib/components/feed/HomeDesk.svelte';
  import NewConnections from '$lib/components/library/NewConnections.svelte';
  import WatchedUpdates from '$lib/components/library/WatchedUpdates.svelte';
  import BackAgain from '$lib/components/library/BackAgain.svelte';
  import HomeLookBack, { type Passage } from '$lib/components/feed/HomeLookBack.svelte';
  import { resurfaceStore } from '$lib/stores/resurface.svelte';
  import { dueFirst, formatAskedWhen, type ResurfaceProps } from '$lib/utils/resurface';
  import MagazineRail from '$lib/components/feed/MagazineRail.svelte';
  import HighlightReviewCard from '$lib/components/feed/HighlightReviewCard.svelte';
  import HomeCustomizeDialog from '$lib/components/feed/HomeCustomizeDialog.svelte';
  import HomeFirstRun from '$lib/components/feed/HomeFirstRun.svelte';
  import HomeWelcome from '$lib/components/feed/HomeWelcome.svelte';
  import SaveLinkPanel from '$lib/components/add/SaveLinkPanel.svelte';
  import { WELCOME_KEY, welcomeArticle } from '$lib/content/welcome';
  import HomeFollowsStart from '$lib/components/feed/HomeFollowsStart.svelte';
  import HomeFollowsAsk from '$lib/components/feed/HomeFollowsAsk.svelte';
  import HomeSiteSuggestions from '$lib/components/feed/HomeSiteSuggestions.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import type { IconName } from '$lib/components/Icon.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import {
    channelSectionId,
    collectionSectionId,
    EMPTY_HOME_LAYOUT,
    HOME_SECTION,
    mergeHomeOrder,
    moreSectionsPreview,
    orderHomeSections,
    isSectionVisible,
    setSectionVisible,
    laneSort,
    pruneHomeLayout,
    setLaneSort,
    roomSectionId,
    type HomeLayout,
    type HomeSectionOption,
  } from '$lib/utils/homeLayout';
  import { goto } from '$app/navigation';
  import { laneOpening, type LaneCardVM } from '$lib/components/feed/homeLane';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { deskEntryForSave, deskProgress, deskStore, isPutAway } from '$lib/stores/desk.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { fetchReaderDocument, resolveReaderItem } from '$lib/utils/readerLink';
  import { fetchCollectionDoc } from '$lib/utils/collectionPiece';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { savedCoverUrl } from '$lib/services/api';
  import { roomsStore } from '$lib/stores/rooms.svelte';
  import { sharedByOthers } from '$lib/components/shelf/pile';
  import { toggleSavedLink } from '$lib/utils/saveLink';
  import { followLinksStore } from '$lib/stores/followLinks.svelte';
  import {
    followLinkReadKey,
    followLinkTitle,
    openFollowLink,
    sharedByShort,
  } from '$lib/utils/followLinks';
  import { FOLLOWING_PATH } from '$lib/utils/followsChannel';
  import { roomArticleForReader, sortRoomItems } from '$lib/utils/roomArticle';
  import { magazineStore } from '$lib/stores/magazine.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { appManager } from '$lib/stores/app.svelte';
  import { highlightReviewStore } from '$lib/stores/highlightReview.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { filteredViewsStore } from '$lib/stores/filteredViews.svelte';
  import { viewTitleStore } from '$lib/stores/viewTitle.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { useHighlightPiece } from '$lib/hooks/useHighlightPiece.svelte';
  import { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
  import { useScrollDirection } from '$lib/hooks/useScrollDirection.svelte';
  import { getFaviconUrl } from '$lib/utils/favicon';
  import { formatRelativeTime } from '$lib/utils/date';
  import { decodeEntities } from '$lib/utils/entities';
  import {
    compareSavedNewestFirst,
    isSavedItemArchived,
    savedAtMs,
    savedItemLabelKeys,
  } from '$lib/utils/savedPile';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { COLLECTION_SORTS, RECENT_SORTS, sortLane, type LaneSort } from '$lib/utils/laneSort';
  import { savedConnectionsStore } from '$lib/stores/savedConnections.svelte';
  import { savedWatchesStore } from '$lib/stores/savedWatches.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { isInProgress, progressFraction, sortShelf } from '$lib/utils/shelf';
  import { finishShared, toggleDone } from '$lib/services/finish';
  import {
    collectionPath,
    FEEDS_PATH,
    SAVED_PATH,
    sharedPath,
    SHELF_PATH,
  } from '$lib/utils/viewNav';
  import { articlesStore } from '$lib/stores/articles.svelte';
  import { socialStore } from '$lib/stores/social.svelte';
  import { contentLabelVerdict } from '$lib/utils/contentLabels';
  import { pickNewFromFollows, type FollowPick } from '$lib/utils/newFromFollows';
  import { deleteSavesWithUndo } from '$lib/utils/deleteSaves';
  import {
    datePresetToMs,
    matchesReadingLength,
    type FeedDisplayItem,
  } from '$lib/stores/feedView.svelte';
  import type { FilteredView, FollowLink, RoomItem, SavedItem, SortOrder } from '$lib/types';

  const CONTINUE_CAP = 12;
  const RANDOM_CAP = 12;
  const RECENT_CAP = 12;
  const SHELF_CAP = 12;
  const CHANNEL_CAP = 12;
  const WORDS_PER_MIN = 200;

  // --- Browser-tab title ---
  $effect(() => {
    viewTitleStore.set('Home');
    return () => viewTitleStore.set('');
  });

  // --- Time-of-day masthead (client-only; computed once, as the page is set up,
  // so the first frame already has it) ---
  function mastheadFor(now: Date): { greeting: string; dateLabel: string } {
    const h = now.getHours();
    return {
      greeting:
        h < 5
          ? 'Good evening'
          : h < 12
            ? 'Good morning'
            : h < 18
              ? 'Good afternoon'
              : 'Good evening',
      dateLabel: now.toLocaleDateString(undefined, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      }),
    };
  }
  const masthead = browser ? mastheadFor(new Date()) : null;
  const greeting = masthead?.greeting ?? 'Welcome back';
  const dateLabel = masthead?.dateLabel ?? '';

  // --- Helpers ---
  function keysFor(s: SavedItem): string[] {
    return savedItemLabelKeys(s);
  }

  function displayKey(s: SavedItem): string {
    return s.uri || s.itemGuid || s.rkey;
  }

  // Fraction of the article actually scrolled through, or null if it was never
  // opened in the reader (a bare `read` label from marking-read in a feed list
  // carries no scroll progress). The Shelf's rule, so both agree.
  function readFraction(
    activity: { progress: { paragraphIndex: number; totalParagraphs: number } | null } | null
  ): number | null {
    return progressFraction(activity?.progress);
  }

  function toVM(
    s: SavedItem,
    activity: { progress: { paragraphIndex: number; totalParagraphs: number } | null } | null
  ): LaneCardVM {
    const totalMin = s.wordCount ? Math.max(1, Math.round(s.wordCount / WORDS_PER_MIN)) : null;

    let progress: number | null = null;
    let metaLabel: string | null = totalMin ? `${formatReadTime(totalMin)} read` : null;

    const fraction = readFraction(activity);
    if (fraction !== null) {
      progress = fraction;
      if (isInProgress(fraction) && totalMin) {
        metaLabel = formatTimeLeft(totalMin, fraction);
      }
    }

    const key = displayKey(s);
    const title = decodeEntities(s.title || '') || s.url;
    return {
      key,
      displayItem: { type: 'saved', item: s, key },
      title,
      domain: s.domain || domainFromUrl(s.url),
      image: savedCoverUrl(s),
      faviconUrl: s.url ? getFaviconUrl(s.url) : '',
      metaLabel,
      progress,
      opening: laneOpening(s.description, title),
    };
  }

  // --- Eligible saves (not archived) enriched with read activity ---
  interface Enriched {
    s: SavedItem;
    activity: ReturnType<typeof itemLabelsStore.getReadActivity>;
  }

  let enriched = $derived.by((): Enriched[] => {
    const out: Enriched[] = [];
    for (const s of savesStore.articles) {
      if (isSavedItemArchived(s, itemLabelsStore.isArchived)) continue;
      out.push({ s, activity: itemLabelsStore.getReadActivity(keysFor(s)) });
    }
    return out;
  });

  // The Home card reflects the user's durable current magazine (if any). Mint a
  // new one on demand and open it straight away; past issues stay reachable via
  // the rail below.
  async function generateMagazine() {
    const magazine = await magazineStore.generate();
    if (magazine) goto('/daily');
  }

  // Back again: saves the reader asked to come back to, once their day has come
  // (utils/resurface.ts). Archived saves too: archiving says "done for now",
  // and coming back is the point. `now` moves on its own, so a day that turns
  // over while Home is open brings its pieces in.
  let now = $state(Date.now());
  $effect(() => {
    const tick = () => (now = Date.now());
    const timer = setInterval(tick, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  });
  let backAgainEntries = $derived.by(() => {
    const candidates: {
      item: { save: SavedItem; resurface: ResurfaceProps };
      props: ResurfaceProps;
    }[] = [];
    for (const save of savesStore.articles) {
      const resurface = itemLabelsStore.getResurface(keysFor(save));
      if (resurface) candidates.push({ item: { save, resurface }, props: resurface });
    }
    return dueFirst(candidates, now);
  });
  // From your highlights: a few passages, and where they're from.
  let passages = $derived.by((): Passage[] => {
    const entries = newDesign.on ? highlightReviewStore.passages : [];
    if (entries.length === 0) return [];
    const lookups = buildHighlightSourceLookups(
      articlesStore.allArticles,
      socialStore.documents,
      savesStore.articles
    );
    return entries.map((entry) => {
      const source = resolveHighlightSource(
        entry.itemKey,
        entry.itemType,
        lookups,
        entry.highlight
      );
      return {
        quote: highlightQuote(entry.highlight),
        from: `${source.title} · Highlighted ${formatRelativeTime(entry.highlight.createdAt)}`,
        note: entry.highlight.note,
        live: { entry, source },
      };
    });
  });
  /** One as a snapshot's tile, and back. */
  const passageTile = ({ quote, from, note }: Passage, i: number): LaneCardVM => ({
    key: `${HOME_SECTION.highlights}:${i}`,
    title: from,
    domain: null,
    image: null,
    faviconUrl: '',
    metaLabel: note ?? null,
    progress: null,
    opening: quote.slice(0, 1000),
  });
  const paintedPassage = (tile: SnapshotCard): Passage => ({
    quote: tile.opening ?? '',
    from: tile.title,
    note: tile.metaLabel ?? undefined,
  });

  function askedWhen(key: string): string | null {
    const entry = backAgainEntries.find((e) => displayKey(e.save) === key);
    return entry ? formatAskedWhen(entry.resurface.setAt, now) : null;
  }

  function askAgain(vm: LaneCardVM) {
    if (vm.displayItem?.type === 'saved') resurfaceStore.openFor(vm.displayItem.item);
  }

  async function saveHighlightNote(entry: HighlightEntry, source: HighlightSource, note: string) {
    await itemLabelsStore.setHighlightNote(entry.itemKey, entry.highlight.id, note);
    const updated = itemLabelsStore
      .getHighlights(entry.itemKey)
      .find((h) => h.id === entry.highlight.id);
    if (updated?.marginRkey) {
      await updateHighlightNoteOnMargin(entry.itemKey, updated, source.url, source.title);
    }
  }

  let backAgainItems = $derived(backAgainEntries.map((e) => toVM(e.save, null)));

  // Continue reading: only items actually started in the reader and not yet
  // finished — newest activity first. A bare `read` label (marked-read from a
  // feed list, never opened) has no scroll progress and doesn't qualify.
  // Archived saves are left out: archiving says "done with this for now", so
  // it shouldn't keep surfacing here (the Shelf's own lane still shows it).
  let continueEnriched = $derived.by(() =>
    enriched
      .filter((e) => isInProgress(readFraction(e.activity)))
      .sort((a, b) => (b.activity!.lastActivityAt ?? 0) - (a.activity!.lastActivityAt ?? 0))
      .slice(0, CONTINUE_CAP)
  );
  // What the top of the page shows already: the Desk, in the new desktop design.
  let shownAbove = $derived(
    new Set(
      newDesign.on
        ? deskStore.entries.flatMap((e) =>
            e.progressKeys.flatMap((k) => savesStore.find(k)?.rkey ?? [])
          )
        : continueEnriched.map((e) => e.s.rkey)
    )
  );
  let continueItems = $derived(continueEnriched.map((e) => toVM(e.s, e.activity)));

  // Recently saved: the same rule the Saved list's default sort applies —
  // newest by savedAt, not whatever order the store's last load left behind
  // (the cache path reads an rkey index, and rkeys minted on another device or
  // by a backed collection don't line up with save time). Sorted here as well
  // as in the store so "View all" lands on a list that opens with these tiles.
  // The reader's own order (sortFor) only rearranges these, so the lane stays
  // what was saved lately.
  let recentItems = $derived(
    sortLane(
      [...enriched]
        .sort((a, b) => compareSavedNewestFirst(a.s, b.s))
        .slice(0, RECENT_CAP)
        .map((e) => e.s),
      laneSort(preferences.homeLayout, HOME_SECTION.recent, RECENT_SORTS)
    ).map((s) => toVM(s, null))
  );

  // From your Shelf: what's there to come back to (books, PDFs, what's in a
  // collection), in the Shelf's own default order (what was read last), less what's
  // at the top already. Done or not.
  let shelfItems = $derived.by(() => {
    const entries = savesStore.articles
      .filter((s) => !shownAbove.has(s.rkey) && shelfStore.isReference(s))
      .map((s) => {
        const activity = itemLabelsStore.getReadActivity(keysFor(s));
        return {
          save: s,
          activity,
          lastActivityAt: activity?.lastActivityAt ?? 0,
          progress: progressFraction(activity?.progress),
        };
      });
    return sortShelf(entries, 'activity')
      .slice(0, SHELF_CAP)
      .map((e) => toVM(e.save, e.activity));
  });

  // From your saved: a rotating random sample. It only re-rolls on demand
  // (Shuffle) — not on every reactive tick, and not on every visit: the sample is
  // kept for the session (`sessionSample`, module scope), so going back to Home
  // finds the lane as it was left. Drawn during render, so it paints with the
  // page rather than a frame after it. Prefers never-opened saves so the lane
  // resurfaces things from the pile.
  let shuffles = $state(0);

  function shuffled<T>(arr: T[]): T[] {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function drawSample(): string[] {
    const pool = enriched.filter((e) => !shownAbove.has(e.s.rkey));
    const fresh = pool.filter((e) => !e.activity);
    const rest = pool.filter((e) => e.activity);
    return [...shuffled(fresh), ...shuffled(rest)].slice(0, RANDOM_CAP).map((e) => e.s.rkey);
  }

  function reshuffle() {
    sessionSample = drawSample();
    shuffles++;
  }

  let randomItems = $derived.by(() => {
    void shuffles;
    const byRkey = new Map(enriched.map((e) => [e.s.rkey, e]));
    // Draw once there's a pile to draw from — and again if none of the sample is
    // left in it (all unsaved since, or the pile was empty at the first draw).
    if (enriched.length > 0 && !sessionSample?.some((rk) => byRkey.has(rk))) {
      sessionSample = drawSample();
    }
    // Not what's at the top already: a sample carried over from the
    // last session's snapshot was drawn before some of it was started.
    return (sessionSample ?? [])
      .map((rk) => byRkey.get(rk))
      .filter((e): e is Enriched => Boolean(e) && !shownAbove.has(e!.s.rkey))
      .map((e) => toVM(e.s, null));
  });

  // Saved channels: one lane per saved-mode channel, its items filtered by the
  // channel's own rules (source / date / reading length / domain) — the same
  // fields the Saved view applies — then sorted by the channel's sort order.
  // Channels whose matches are all archived (or otherwise empty) are dropped so
  // Home doesn't show hollow lanes.
  let savedChannels = $derived(filteredViewsStore.views.filter((v) => isSavesChannel(v)));

  function matchesChannel(s: SavedItem, v: FilteredView): boolean {
    if (v.savedSourceFilter && v.savedSourceFilter.length > 0) {
      if (!v.savedSourceFilter.includes(s.source ?? 'url')) return false;
    }
    if (v.savedDateFilter) {
      if (new Date(s.savedAt).getTime() < datePresetToMs(v.savedDateFilter)) return false;
    }
    if (v.savedReadingLength && v.savedReadingLength.length > 0) {
      if (!v.savedReadingLength.some((b) => matchesReadingLength(s.wordCount, b))) return false;
    }
    if (v.savedDomainFilter && v.savedDomainFilter.length > 0) {
      const domain = (s.domain || domainFromUrl(s.url) || '').toLowerCase();
      if (!domain || !v.savedDomainFilter.some((d) => d.toLowerCase() === domain)) return false;
    }
    return true;
  }

  function publishedMs(s: SavedItem): number {
    return s.publishedAt ? new Date(s.publishedAt).getTime() : 0;
  }
  function domainOf(s: SavedItem): string {
    return (s.domain || domainFromUrl(s.url) || '').toLowerCase();
  }

  function sortByOrder(items: Enriched[], order: SortOrder | undefined): Enriched[] {
    const arr = [...items];
    switch (order) {
      case 'oldest':
        return arr.sort((a, b) => savedAtMs(a.s) - savedAtMs(b.s));
      case 'longest':
        return arr.sort((a, b) => (b.s.wordCount ?? 0) - (a.s.wordCount ?? 0));
      case 'shortest':
        return arr.sort((a, b) => (a.s.wordCount ?? 0) - (b.s.wordCount ?? 0));
      case 'published-newest':
        return arr.sort((a, b) => publishedMs(b.s) - publishedMs(a.s));
      case 'published-oldest':
        return arr.sort((a, b) => publishedMs(a.s) - publishedMs(b.s));
      case 'domain-asc':
        return arr.sort((a, b) => domainOf(a.s).localeCompare(domainOf(b.s)));
      case 'domain-desc':
        return arr.sort((a, b) => domainOf(b.s).localeCompare(domainOf(a.s)));
      default:
        return arr.sort((a, b) => compareSavedNewestFirst(a.s, b.s));
    }
  }

  interface ChannelLane {
    id: string;
    view: FilteredView;
    items: LaneCardVM[];
  }

  let channelLanes = $derived.by((): ChannelLane[] =>
    savedChannels
      .map((v) => {
        const matched = sortByOrder(
          enriched.filter((e) => matchesChannel(e.s, v)),
          v.sortOrder
        ).slice(0, CHANNEL_CAP);
        return {
          id: channelSectionId(v.uuid),
          view: v,
          items: matched.map((e) => toVM(e.s, null)),
        };
      })
      .filter((lane) => lane.items.length > 0)
  );

  // Shelf collections: one lane per collection, in the Shelf's own order, its
  // members in the collection's order (what the collection page opens on) unless
  // the reader sorted the lane, which sorts the whole collection.
  // Archived members stay, as they do on the Shelf. Empty collections are
  // dropped so Home doesn't show hollow lanes (Customize still lists them).
  // No read activity, like the channel lanes: with it, every mark-read would
  // rebuild every collection's tiles.
  interface CollectionLane {
    id: string;
    collectionId: string;
    name: string;
    items: LaneCardVM[];
  }

  let collectionLanes = $derived.by((): CollectionLane[] =>
    shelfStore.collections
      .map((c) => ({
        id: collectionSectionId(c.id),
        collectionId: c.id,
        name: c.name,
        items: sortLane(
          shelfStore.itemsIn(c.id),
          laneSort(preferences.homeLayout, collectionSectionId(c.id), COLLECTION_SORTS)
        )
          .slice(0, CHANNEL_CAP)
          .map((s) => toVM(s, null)),
      }))
      .filter((lane) => lane.items.length > 0)
  );

  // Collections others share that this reader reads along with: a lane each, served from
  // roomsStore's session cache so a repeat Home mount refetches nothing. One of
  // their own is its Shelf collection's lane instead.
  onMount(() => {
    void roomsStore.load();
    // Collection membership puts a save on the Shelf, so the "From your Shelf" lane
    // and Continue reading need it even when the Shelf page was never opened.
    void shelfStore.load();
  });

  function roomReadLabel(item: RoomItem): string | null {
    // The tile's check marker already says "you read this"; the label carries
    // the others.
    if (item.readByMe) {
      return item.readCount > 1 ? `${item.readCount - 1} more read this` : null;
    }
    if (item.readCount === 1) return '1 read this';
    if (item.readCount > 1) return `${item.readCount} read this`;
    return null;
  }

  let sharedRooms = $derived(sharedByOthers(roomsStore.rooms, shelfStore.collections));
  // Done with it here, or with their own save of it.
  const roomItemDone = (item: RoomItem) => {
    const save = savesStore.getByUrl(item.url);
    return save ? shelfStore.isDone(save) : item.readByMe;
  };
  let roomLanes = $derived.by(() =>
    sharedRooms
      .map((room) => ({
        id: roomSectionId(room.subject),
        subject: room.subject,
        title: room.name ?? 'Untitled',
        byKey: new Map(room.items.map((i) => [i.urlNormalized, i])),
        // As its page has it: still to read first, oldest addition first.
        items: sortRoomItems(
          room.items.map((i) => ({ ...i, readByMe: i.readByMe || roomItemDone(i) }))
        )
          .slice(0, CHANNEL_CAP)
          .map((item): LaneCardVM => ({
            key: item.urlNormalized,
            title: decodeEntities(item.title || '') || item.url,
            domain: domainFromUrl(item.url),
            image: item.image ?? null,
            faviconUrl: getFaviconUrl(item.url),
            metaLabel: roomReadLabel(item),
            progress: null,
            read: item.readByMe,
          })),
      }))
      .filter((lane) => lane.items.length > 0)
  );

  // Open a room article in the reader without saving it: the reader's own save
  // when it has one, else an extract (as its page on the Shelf does).

  let openingRoomUrl = $state<string | null>(null);
  async function openRoomArticle(subject: string, item: RoomItem) {
    if (openingRoomUrl) return;
    openingRoomUrl = item.url;
    try {
      const opened = await roomArticleForReader(item);
      openedRoomArticle = { key: opened.key, subject, url: item.url };
      reader.openReader(opened);
    } finally {
      openingRoomUrl = null;
    }
  }

  // The room item behind the open reader, when it was opened from a room lane.
  // Done there counts in it. Remembered at open, not read off the
  // reader's key: an article already in the Library opens as the save, under
  // the save's own key, and the same save opened from a Library lane is no room read.
  let openedRoomArticle = $state<{ key: string; subject: string; url: string } | null>(null);
  $effect(() => {
    if (!reader.readerItem) openedRoomArticle = null;
  });
  function roomRefOf(open: FeedDisplayItem) {
    const opened = openedRoomArticle;
    if (open.key !== opened?.key) return null;
    const room = roomsStore.rooms.find((r) => r.subject === opened.subject);
    const item = room?.items.find((i) => i.url === opened.url);
    if (!room || !item) return null;
    const save = savesStore.getByUrl(item.url);
    return {
      subject: room.subject,
      name: room.name ?? 'Untitled',
      item,
      save,
      done: roomItemDone(item),
    };
  }

  // From your follows: the week's most-shared links from your Bluesky follows,
  // as one lane (the server ranks them). The lane shows once the reader has
  // granted the timeline permission and there is something to show; before
  // that, an empty Home asks for it (HomeFollowsStart), since it's the one
  // thing a new account can read with no setup.
  // See docs/plans/FOLLOWS_LINKS_PLAN.md.
  //
  // Asked again on coming back to the tab too: Home is the PWA's start page and
  // stays mounted for days, so a mount-only load would freeze the lane at the
  // morning's answer while the channel moved on. The store's own staleness gate
  // keeps this to one request per few minutes.
  onMount(() => {
    void followLinksStore.load();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void followLinksStore.load();
      void savedConnectionsStore.load();
      void savedWatchesStore.load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  const FOLLOW_LANE_CAP = 8;
  let followLinkByKey = $derived(
    new Map(followLinksStore.links.map((l) => [followLinkReadKey(l), l]))
  );
  // Unread before read, the server's ranking kept within each: the week's
  // most-shared links barely change hour to hour, so without this the lane
  // held the same links you'd already read while new ones waited below the cap.
  let followItems = $derived.by((): LaneCardVM[] => {
    if (followLinksStore.scopeRequired) return [];
    const links = followLinksStore.links;
    const unread = links.filter((l) => !itemLabelsStore.isRead(followLinkReadKey(l)));
    const read = links.filter((l) => itemLabelsStore.isRead(followLinkReadKey(l)));
    return [...unread, ...read].slice(0, FOLLOW_LANE_CAP).map((l) => ({
      key: followLinkReadKey(l),
      title: followLinkTitle(l),
      domain: l.site,
      image: l.thumb,
      faviconUrl: getFaviconUrl(l.url),
      metaLabel: sharedByShort(l.sharers),
      progress: null,
      read: itemLabelsStore.isRead(followLinkReadKey(l)),
    }));
  });

  // New from what you follow: one recent post per followed source, newest
  // first (utils/newFromFollows.ts). A few picks, not an inbox: no count, and a
  // post older than a week drops out whether it was read or not. The feed items
  // are already on the device (the app-wide refresh keeps them), so this asks
  // nothing of the network.
  let followedTick = $state(0);
  let followedPicks = $derived.by((): FollowPick[] => {
    void followedTick;
    return pickNewFromFollows({
      articles: articlesStore.allArticles,
      documents: socialStore.documents,
      subscriptions: subscriptionsStore.subscriptions,
      isArticleRead: (guid) => itemLabelsStore.isRead(guid),
      isDocumentRead: (uri) => itemLabelsStore.isSocialRead(uri),
      // A tile can't hold a label's warning, so a post set to Warn (or Hide)
      // stays in Feeds, where it opens behind one.
      isDocumentShown: (doc) => !contentLabelVerdict(doc.labels, preferences.contentLabels).warn,
      keep: openedFromFollowed,
      now,
    });
  });
  let followedPickByKey = $derived(new Map(followedPicks.map((p) => [p.key, p])));

  function followedVM(pick: FollowPick): LaneCardVM {
    const site = pick.sub.customTitle || pick.sub.title;
    if (pick.type === 'article') {
      const a = pick.item;
      const minutes = a.wordCount ? Math.max(1, Math.round(a.wordCount / WORDS_PER_MIN)) : null;
      return {
        key: pick.key,
        displayItem: { type: 'article', item: a, key: pick.key },
        title: decodeEntities(a.title || '') || a.url,
        domain: site || domainFromUrl(a.url),
        image: a.imageUrl ?? null,
        faviconUrl: pick.sub.customIconUrl || getFaviconUrl(a.url || pick.sub.siteUrl || ''),
        metaLabel: minutes ? `${formatReadTime(minutes)} read` : null,
        progress: null,
        read: itemLabelsStore.isRead(pick.key),
        opening: newDesign.on ? laneOpening(a.summary, a.title) : undefined,
      };
    }
    const d = pick.item;
    const url = d.canonicalUrl || pick.sub.siteUrl || '';
    const minutes = d.wordCount ? Math.max(1, Math.round(d.wordCount / WORDS_PER_MIN)) : null;
    return {
      key: pick.key,
      displayItem: { type: 'document', item: d, key: pick.key },
      title: decodeEntities(d.title || '') || site,
      domain: site || domainFromUrl(url),
      image: d.coverImageCid
        ? `https://cdn.bsky.app/img/feed_thumbnail/plain/${d.authorDid}/${d.coverImageCid}@jpeg`
        : null,
      faviconUrl: pick.sub.customIconUrl || (url ? getFaviconUrl(url) : ''),
      metaLabel: minutes ? `${formatReadTime(minutes)} read` : null,
      progress: null,
      read: itemLabelsStore.isSocialRead(pick.key),
      opening: newDesign.on ? laneOpening(d.description || d.textContent, d.title) : undefined,
    };
  }
  let followedItems = $derived(followedPicks.map(followedVM));

  // Opening a post reads it, as opening it in Feeds does. It keeps its tile
  // for the session, so the lane doesn't reshuffle under the reader.
  function openFollowedItem(vm: LaneCardVM) {
    const pick = followedPickByKey.get(vm.key);
    if (!pick) return;
    openedFromFollowed.add(pick.key);
    followedTick++;
    if (pick.type === 'article') {
      if (!itemLabelsStore.isRead(pick.key)) {
        itemLabelsStore.markAsRead(pick.sub.rkey, pick.key, pick.item.url, pick.item.title);
      }
      reader.openReader({ type: 'article', item: pick.item, key: pick.key });
    } else {
      const d = pick.item;
      if (!itemLabelsStore.isSocialRead(d.recordUri)) {
        itemLabelsStore.markSocialAsRead(
          'document',
          d.recordUri,
          d.authorDid,
          d.canonicalUrl || '',
          d.title
        );
      }
      reader.openReader({ type: 'document', item: d, key: pick.key });
    }
  }

  // The Shelf's New connections lane, over the whole Library: saves other
  // people connected something to on Semble since the reader last looked.
  let connectedSaves = $derived(savedConnectionsStore.unseenFor(savesStore.articles));
  // Updates on saves the reader watches (stores/savedWatches.svelte.ts).
  let watchedSaves = $derived(savedWatchesStore.unseenFor(savesStore.articles));
  // Unconditional: for a signed-out reader, load() is what clears the last
  // account's news.
  $effect(() => {
    void savedConnectionsStore.load();
    void savedWatchesStore.load();
  });

  // Lanes drawn from the reader's own library (saves, rooms, collections,
  // channels), as opposed to the follows lane, which a new account can have on
  // day one.
  let hasLibraryLane = $derived(
    (!newDesign.on && continueItems.length > 0) ||
      backAgainEntries.length > 0 ||
      randomItems.length > 0 ||
      recentItems.length > 0 ||
      shelfItems.length > 0 ||
      connectedSaves.length > 0 ||
      channelLanes.length > 0 ||
      roomLanes.length > 0 ||
      collectionLanes.length > 0
  );
  let hasAnyLane = $derived(hasLibraryLane || followItems.length > 0 || followedItems.length > 0);

  // Whether Home knows what this account holds yet: the cache has hydrated and
  // the backend has answered at least once on this device (a persisted last
  // refresh, or this launch's first refresh settling). Until then an empty cache
  // means "not loaded yet" (a new device, a cleared IndexedDB), not "new account".
  let libraryKnown = $derived(
    appManager.phase === 'ready' ||
      appManager.phase === 'error' ||
      (appManager.phase === 'refreshing' && appManager.lastRefreshAt !== null)
  );

  let isLoading = $derived(
    (savesStore.loading && savesStore.articles.length === 0) || (!libraryKnown && !hasAnyLane)
  );

  // What's on the Desk, for the new design (see "The Desk at the top").
  let deskEntries = $derived(
    newDesign.on ? deskStore.entries.filter((entry) => !isPutAway(entry)) : []
  );

  // First run: an account with no sources and nothing in its library. Home then
  // leads with what the reader's follows are sharing and how to bring in what
  // they already read (HomeFirstRun), in place of the lanes. Highlights count as
  // a library too, so a reader who has some keeps their review card.
  let isFirstRun = $derived(
    auth.isAuthenticated &&
      libraryKnown &&
      subscriptionsStore.subscriptions.length === 0 &&
      !hasLibraryLane &&
      deskEntries.length === 0 &&
      !highlightReviewStore.hasHighlights
  );

  /** Whether the page goes without its date and greeting, straight to the Desk. */
  let unsaid = $derived(newDesign.active && !isFirstRun);

  // A reader with a library but no timeline permission gets the follows ask in
  // the lane's own slot, so an account from before the feature meets it on Home.
  // (Without any lane, the empty state below asks with HomeFollowsStart.)
  let askForFollows = $derived(
    auth.isAuthenticated && followLinksStore.scopeRequired && hasLibraryLane
  );

  function openFollowLinkItem(link: FollowLink) {
    void openFollowLink(link, reader);
  }

  // --- Layout: which sections show, and in what order ---
  const LOOK_BACK: HomeSectionOption[] = [
    { id: HOME_SECTION.backAgain, label: 'Back again', icon: 'clock' },
    { id: HOME_SECTION.highlights, label: 'From your highlights', icon: 'highlighter' },
  ];
  // Every section Home can show right now, in its built-in order. Rooms,
  // collections and channels are listed even while empty (their lanes still
  // hide then), so the reader can place one before it has anything in it.
  // What the reader is reading and just saved leads, then what's due, then the
  // rest of what they have. Skyreader's own suggestions (magazine, follows, random picks, the
  // Shelf) and collections that aren't pinned are off until added (utils/homeLayout.ts's isSectionOnByDefault) and
  // wait under "Show more"; their place here is where they land once added.
  // The new design has its Desk (HomeDesk) for Continue reading, and looks back
  // before the lanes (HomeLookBack).
  let builtInSections = $derived.by((): HomeSectionOption[] => [
    { id: HOME_SECTION.welcome, label: 'Welcome tour', icon: 'book-open' },
    ...(newDesign.on
      ? LOOK_BACK
      : [{ id: HOME_SECTION.continue, label: 'Continue reading', icon: 'clock' as const }]),
    { id: HOME_SECTION.recent, label: 'Recently saved', icon: 'inbox' },
    { id: HOME_SECTION.followed, label: 'New from what you follow', icon: 'rss' },
    ...(newDesign.on ? [] : [LOOK_BACK[0]]),
    ...(auth.isAuthenticated
      ? [
          { id: HOME_SECTION.connections, label: 'New connections', icon: 'semble' as const },
          {
            id: HOME_SECTION.watching,
            label: "Updates on what you're watching",
            icon: 'bell' as const,
          },
        ]
      : []),
    ...(newDesign.on
      ? []
      : [
          {
            id: HOME_SECTION.highlights,
            label: 'Revisit your highlights',
            icon: 'highlighter' as const,
          },
        ]),
    { id: HOME_SECTION.magazine, label: 'Daily magazine', icon: 'newspaper' },
    ...(auth.isAuthenticated
      ? [
          {
            id: HOME_SECTION.follows,
            label: 'Shared by people you follow',
            icon: 'share-2' as const,
          },
        ]
      : []),
    { id: HOME_SECTION.random, label: 'From further down', icon: 'layers' },
    { id: HOME_SECTION.shelf, label: 'From your Shelf', icon: 'shelf' },
    ...sharedRooms.map((room): HomeSectionOption => ({
      id: roomSectionId(room.subject),
      label: room.name ?? 'Untitled',
      icon: 'users',
      kind: 'Reading along',
    })),
    ...shelfStore.collections.map((c): HomeSectionOption => ({
      id: collectionSectionId(c.id),
      label: c.name,
      icon: 'folder',
      kind: 'Collection',
    })),
    ...savedChannels.map((v): HomeSectionOption => ({
      id: channelSectionId(v.uuid),
      label: v.name,
      icon: 'filter',
      kind: 'Channel',
    })),
  ]);

  let sections = $derived.by(() => {
    const byId = new Map(builtInSections.map((o) => [o.id, o]));
    return orderHomeSections(
      builtInSections.map((o) => o.id),
      preferences.homeLayout.order
    ).map((id) => byId.get(id)!);
  });
  let pinnedCollections = $derived(
    new Set([
      // One they share and read along with counts as pinned: a room they'd started had a lane.
      ...shelfStore.collections
        .filter((c) => c.pinned || (c.link && roomsStore.find(c.link.uri)))
        .map((c) => collectionSectionId(c.id)),
      ...sharedRooms
        .filter((r) => shelfStore.placeOf(r.subject).pinned)
        .map((r) => roomSectionId(r.subject)),
    ])
  );
  // Not on Home: hidden by the reader, or off by default and not added.
  let hiddenSections = $derived(
    new Set(
      sections
        .map((o) => o.id)
        .filter((id) => !isSectionVisible(preferences.homeLayout, id, pinnedCollections))
    )
  );
  let visibleSectionIds = $derived(
    sections.map((o) => o.id).filter((id) => !hiddenSections.has(id))
  );

  let roomLaneById = $derived(new Map(roomLanes.map((lane) => [lane.id, lane])));
  let channelLaneById = $derived(new Map(channelLanes.map((lane) => [lane.id, lane])));
  let collectionLaneById = $derived(new Map(collectionLanes.map((lane) => [lane.id, lane])));

  function laneHasItems(id: string): boolean {
    switch (id) {
      case HOME_SECTION.welcome:
        return true;
      case HOME_SECTION.magazine:
        return magazineStore.magazines.length > 0 || savesStore.articles.length > 0;
      // What HighlightReviewCard itself waits for.
      case HOME_SECTION.highlights:
        if (newDesign.on) return passages.length > 0;
        return highlightReviewStore.status === 'available' && highlightReviewStore.dueCount > 0;
      case HOME_SECTION.continue:
        return continueItems.length > 0;
      case HOME_SECTION.backAgain:
        return backAgainEntries.length > 0;
      case HOME_SECTION.connections:
        return connectedSaves.length > 0;
      case HOME_SECTION.watching:
        return watchedSaves.length > 0;
      case HOME_SECTION.follows:
        return askForFollows || followItems.length > 0;
      case HOME_SECTION.random:
        return randomItems.length > 0;
      case HOME_SECTION.recent:
        return recentItems.length > 0;
      case HOME_SECTION.followed:
        return followedItems.length > 0;
      case HOME_SECTION.shelf:
        return shelfItems.length > 0;
      default:
        return roomLaneById.has(id) || collectionLaneById.has(id) || channelLaneById.has(id);
    }
  }
  // The passages and what's back stand side by side when nothing on Home is between them.
  let lookBackFirst = $derived(
    visibleSectionIds.find((id) => LOOK_BACK.some((section) => section.id === id))
  );
  let lookBackTogether = $derived.by(() => {
    const showing = visibleSectionIds.filter(laneHasItems);
    const [a, b] = LOOK_BACK.map((section) => showing.indexOf(section.id));
    return a >= 0 && b >= 0 && Math.abs(a - b) === 1;
  });

  // "Show more": what isn't on Home but has something to show, in Home's order,
  // each previewed with a way to add it. A section the reader hid lands here
  // too, so a dismissed welcome tour can be found again.
  let moreSections = $derived(
    sections.filter((o) => hiddenSections.has(o.id) && laneHasItems(o.id))
  );
  let showMore = $state(false);
  // Opened a few lanes at a time: each is a row of cards, so a reader with
  // dozens of collections would otherwise get all of them at once.
  const MORE_BATCH = 6;
  let moreShown = $state(MORE_BATCH);
  let moreVisible = $derived(moreSections.slice(0, moreShown));
  let moreLeft = $derived(moreSections.length - moreVisible.length);

  // Focus moves to the first lane opened: the button pressed may be gone (the
  // last batch), and the new lanes are what the reader asked to see.
  async function showNextMore() {
    const first = moreShown;
    moreShown += MORE_BATCH;
    await tick();
    document.querySelectorAll<HTMLElement>('#home-more-sections .more-add')[first]?.focus();
  }

  let customizeOpen = $state(false);

  // Every layout write also forgets deleted channels and collections (see
  // pruneHomeLayout). Against all channels, not just saved ones: one switched to
  // river mode and back keeps its place.
  function saveLayout(layout: HomeLayout) {
    preferences.setHomeLayout(
      pruneHomeLayout(
        layout,
        new Set(filteredViewsStore.views.map((v) => v.uuid)),
        new Set(shelfStore.collections.map((c) => c.id))
      )
    );
  }

  /** HomeLane's `sort`, for the lanes that can be put in another order. */
  function sortFor(id: string) {
    const options =
      id === HOME_SECTION.recent
        ? RECENT_SORTS
        : id.startsWith('collection:')
          ? COLLECTION_SORTS
          : null;
    if (!options) return undefined;
    return {
      options,
      value: laneSort(preferences.homeLayout, id, options),
      onChange: (sort: LaneSort) => {
        saveLayout(setLaneSort(preferences.homeLayout, id, sort));
        // What's painted from last time is in the old order.
        snapshotReleased = true;
      },
    };
  }

  function reorderSections(order: string[]) {
    saveLayout({
      ...preferences.homeLayout,
      order: mergeHomeOrder(preferences.homeLayout.order, order),
    });
  }

  function toggleSection(id: string) {
    saveLayout(
      setSectionVisible(preferences.homeLayout, id, hiddenSections.has(id), pinnedCollections)
    );
  }

  function openWelcome() {
    reader.openReader({ type: 'article', item: welcomeArticle(), key: WELCOME_KEY });
  }

  // --- Reader stack (shared with the saved list) ---
  const reader = useReaderStack();
  const highlightPiece = useHighlightPiece(reader);
  let readerItem = $derived(reader.readerItem);

  // A post from the lane open in the reader: a feed post, not a save, so the
  // reader offers no Archive or Remove for it.
  const isFollowedPick = (open: FeedDisplayItem) =>
    open.type !== 'saved' && followedPickByKey.has(open.key);

  function handleArchive(item: FeedDisplayItem) {
    toggleDone(item);
    reader.closeItem(item);
  }

  function handleRemove(item: FeedDisplayItem) {
    if (item.type === 'saved') void deleteSavesWithUndo([item.item.rkey]);
    reader.closeItem(item);
  }

  function openLaneItem(vm: LaneCardVM) {
    if (vm.displayItem) reader.openReader(vm.displayItem);
  }

  // --- The Desk at the top (the new desktop design) ---
  // Archived in the reader that just closed: off the Desk itself, or the next
  // cold start shows it until the labels are in.
  $effect(() => {
    if (newDesign.on && cacheHydrated && !readerItem) untrack(() => deskStore.tidy(''));
  });
  /** The paragraph a piece was left at; null when that was a page of an original PDF. */
  function placeIn(keys: string[]): number | null {
    const paragraph = itemLabelsStore.getLatestReadProgress(keys);
    const newest = itemLabelsStore.getReadActivity(keys)?.progress;
    if (newest && newest.totalParagraphs !== paragraph?.totalParagraphs) return null;
    return paragraph?.paragraphIndex ?? 0;
  }

  function itemByKey(key: string): FeedDisplayItem | null {
    return (
      resolveReaderItem(key, {
        saves: savesStore.articles,
        getArticle: (guid) => articlesStore.getByGuid(guid),
        documents: socialStore.documents,
      }) ??
      deskStore.itemFor(key) ??
      null
    );
  }

  let deskPieces = $derived.by((): DeskPiece[] => {
    // The pages are drawn once the rest of Home is, and not behind an open
    // reader, where every paragraph read moves the place.
    const settled = cacheHydrated && !showSnapshot && !isLoading && !readerItem;
    return deskEntries.map((entry): DeskPiece => {
      const save = entry.progressKeys.map((k) => savesStore.find(k)).find(Boolean);
      const progress = deskProgress(entry);
      const vm = save && toVM(save, itemLabelsStore.getReadActivity(entry.progressKeys));
      return {
        ...entry,
        image: vm?.image ?? null,
        meta: vm?.metaLabel ?? (progress === null ? null : `${Math.round(progress * 100)}% read`),
        place: placeIn(entry.progressKeys),
        progress,
        item: settled ? itemByKey(entry.key) : null,
      };
    });
  });

  // The piece asked for, while the stores that hold it (or the network) are asked.
  let openingDeskKey = $state<string | null>(null);
  $effect(() => {
    const key = openingDeskKey;
    if (!key || !cacheHydrated) return;
    untrack(() => void openDeskKey(key));
  });
  /** The Desk's empty place: a save picked takes it, and opens. */
  function pickForDesk(save: SavedItem) {
    const entry = deskStore.entryForSave(save) ?? deskEntryForSave(save);
    if (!deskStore.holds(entry)) deskStore.place(entry, deskStore.entries.length);
    openingDeskKey = entry.key;
  }
  let homeDesk = $state<ReturnType<typeof HomeDesk>>();
  /** A link pasted on the page itself, with nothing open, goes to Find. */
  function pasteLink(e: ClipboardEvent) {
    if (!newDesign.on || !auth.isAuthenticated || isFirstRun || readerItem) return;
    const at = e.target as HTMLElement | null;
    if (at?.closest?.('input, textarea, select, [contenteditable], [role="dialog"]')) return;
    if (document.querySelector('[role="dialog"]')) return;
    const text = e.clipboardData?.getData('text/plain').trim() ?? '';
    if (!/^https?:\/\/\S+$/i.test(text)) return;
    e.preventDefault();
    if (homeDesk) homeDesk.find(text);
    else sidebarStore.openAddModal('start', text);
  }
  async function openDeskKey(key: string) {
    const item = itemByKey(key) ?? (await fetchReaderDocument(key, fetchCollectionDoc));
    if (openingDeskKey !== key) return;
    openingDeskKey = null;
    if (readerItem) return;
    if (item) reader.openReader(item);
    else toastStore.update(toastStore.add('Article unavailable'), 'error');
  }

  // Warm the saved item's body on hover so the click→reader open is instant
  // (every Home tile is a saved item; the body lives in IndexedDB, see savesStore).
  function handlePrefetch(vm: LaneCardVM) {
    if (vm.displayItem?.type === 'saved') void savesStore.prefetchContent(vm.displayItem.item.rkey);
  }

  // --- Cold-start snapshot ---
  // On a cold start Home's stores are still reading IndexedDB (rooms and follows,
  // the network) when the page first paints, which used to mean skeleton lanes
  // and then a pop as the cards came in. So Home paints what it showed last time
  // (utils/homeSnapshot.ts) and swaps to the live lanes once every store the
  // snapshot draws on has what it will show, or after SNAPSHOT_HOLD_MS whatever
  // happens. Only while the app is still hydrating: a later visit's stores are
  // already warm, and the live lanes are there on the first frame.
  const SNAPSHOT_HOLD_MS = 4000;
  const ofThisDesign = (kept: HomeSnapshot | null) =>
    kept && !!kept.newDesign === newDesign.on ? kept : null;
  const snapshotOwner = auth.user?.did ?? null;
  const snapshot: HomeSnapshot | null =
    browser && snapshotOwner && (appManager.phase === 'idle' || appManager.phase === 'hydrating')
      ? ofThisDesign(readHomeSnapshot(snapshotOwner))
      : null;
  // Random picks open on the tiles the snapshot painted.
  if (snapshot && sessionSample === null) sessionSample = snapshot.sample;

  // The cache read (saves, labels, channels, magazines) is done.
  let cacheHydrated = $derived(appManager.phase !== 'idle' && appManager.phase !== 'hydrating');

  // Whether the store behind a section has what it's going to show. Saves,
  // labels and channels come with the cache; rooms, collections and follows
  // load beside it (rooms and collections paint their own cache first).
  function sectionSettled(id: string): boolean {
    if (id.startsWith(roomSectionId(''))) return !roomsStore.loading || roomsStore.rooms.length > 0;
    if (id === HOME_SECTION.shelf || id.startsWith(collectionSectionId(''))) {
      return !shelfStore.loading || shelfStore.collections.length > 0;
    }
    if (id === HOME_SECTION.follows) {
      return !followLinksStore.loading || followLinksStore.links.length > 0;
    }
    return true;
  }

  let snapshotReleased = $state(false);
  let showSnapshot = $derived(snapshot !== null && !snapshotReleased);
  let snapshotSections = $derived(
    snapshot
      ? snapshot.sections.filter(
          (section) =>
            !hiddenSections.has(section.id) &&
            !(newDesign.on && section.id === HOME_SECTION.continue)
        )
      : []
  );

  $effect(() => {
    if (!snapshot || snapshotReleased || !cacheHydrated) return;
    // Only the lanes it shows: a lane hidden since it was written waits on nothing.
    if (snapshotSections.every((section) => !section.lane || sectionSettled(section.id))) {
      snapshotReleased = true;
    }
  });
  // The deadline counts from the cache read, not from mount: before it there's
  // nothing live to show but skeletons, which is what the snapshot replaces.
  $effect(() => {
    if (!snapshot || snapshotReleased || !cacheHydrated) return;
    const timer = setTimeout(() => (snapshotReleased = true), SNAPSHOT_HOLD_MS);
    return () => clearTimeout(timer);
  });

  // Shuffle on the painted lane: a draw needs the saves, so it waits for them
  // and then shows the live lane it re-rolled.
  function shuffleSnapshot() {
    if (!cacheHydrated) return;
    snapshotReleased = true;
    reshuffle();
  }

  // A tile tapped while the snapshot is up opens once its live lane is there.
  let pendingOpen = $state<{ sectionId: string; key: string } | null>(null);
  function openSnapshotItem(sectionId: string, vm: LaneCardVM) {
    pendingOpen = { sectionId, key: vm.key };
    // This tile's lane is ready: don't keep the reader waiting on the others.
    if (cacheHydrated && sectionSettled(sectionId)) snapshotReleased = true;
  }

  function liveLaneItems(id: string): LaneCardVM[] {
    switch (id) {
      case HOME_SECTION.continue:
        return continueItems;
      case HOME_SECTION.backAgain:
        return backAgainItems;
      case HOME_SECTION.random:
        return randomItems;
      case HOME_SECTION.recent:
        return recentItems;
      case HOME_SECTION.followed:
        return followedItems;
      case HOME_SECTION.shelf:
        return shelfItems;
      default:
        return collectionLaneById.get(id)?.items ?? channelLaneById.get(id)?.items ?? [];
    }
  }

  function openLiveItem(sectionId: string, key: string) {
    if (sectionId === HOME_SECTION.follows) {
      const link = followLinkByKey.get(key);
      if (link) void openFollowLink(link, reader);
      return;
    }
    if (sectionId === HOME_SECTION.followed) {
      const vm = followedItems.find((v) => v.key === key);
      if (vm) openFollowedItem(vm);
      return;
    }
    const room = roomLaneById.get(sectionId);
    if (room) {
      const item = room.byKey.get(key);
      if (item) void openRoomArticle(room.subject, item);
      return;
    }
    const vm = liveLaneItems(sectionId).find((v) => v.key === key);
    if (vm) openLaneItem(vm);
  }

  $effect(() => {
    const pending = pendingOpen;
    if (!pending || showSnapshot) return;
    // Released on the deadline with this lane still loading: wait for it.
    if (!cacheHydrated || !sectionSettled(pending.sectionId)) return;
    pendingOpen = null;
    untrack(() => openLiveItem(pending.sectionId, pending.key));
  });

  // Random picks for the next cold start: a fresh draw, as a new session has
  // always had, but drawn now so the snapshot can paint it.
  function nextSampleItems(): LaneCardVM[] {
    const byRkey = new Map(enriched.map((e) => [e.s.rkey, e]));
    if (!nextSample?.some((rk) => byRkey.has(rk))) nextSample = drawSample();
    return nextSample
      .map((rk) => byRkey.get(rk))
      .filter((e): e is Enriched => Boolean(e) && !shownAbove.has(e!.s.rkey))
      .map((e) => toVM(e.s, null));
  }

  function snapshotLane(
    id: string,
    title: string,
    icon: IconName,
    items: LaneCardVM[],
    action?: SnapshotAction
  ): SnapshotSection | null {
    if (items.length === 0) return null;
    return { id, lane: { title, icon, action, items: items.map(toSnapshotCard) } };
  }

  // Keep in step with homeSection below: the snapshot is that, as data.
  function snapshotSectionFor(id: string): SnapshotSection | null {
    switch (id) {
      case HOME_SECTION.highlights:
        if (!newDesign.on) return { id };
        return snapshotLane(id, 'From your highlights', 'highlighter', passages.map(passageTile));
      case HOME_SECTION.welcome:
      case HOME_SECTION.magazine:
      case HOME_SECTION.connections:
      case HOME_SECTION.watching:
        return { id };
      // Painted as plain tiles, so a due piece holds its place on a cold start
      // rather than pushing the painted lanes down when the saves land.
      case HOME_SECTION.backAgain:
        return snapshotLane(id, 'Back again', 'clock', backAgainItems);
      case HOME_SECTION.continue:
        return snapshotLane(id, 'Continue reading', 'clock', continueItems);
      case HOME_SECTION.follows:
        if (askForFollows) return { id };
        return snapshotLane(id, 'Shared by people you follow', 'share-2', followItems, {
          kind: 'link',
          label: 'See all',
          href: FOLLOWING_PATH,
        });
      case HOME_SECTION.random:
        return snapshotLane(id, 'From further down', 'layers', nextSampleItems(), {
          kind: 'shuffle',
        });
      case HOME_SECTION.recent:
        return snapshotLane(id, 'Recently saved', 'inbox', recentItems, {
          kind: 'link',
          label: 'See all',
          href: SAVED_PATH,
        });
      case HOME_SECTION.followed:
        return snapshotLane(id, 'New from what you follow', 'rss', followedItems, {
          kind: 'link',
          label: 'Open Feeds',
          href: FEEDS_PATH,
        });
      case HOME_SECTION.shelf:
        return snapshotLane(id, 'From your Shelf', 'shelf', shelfItems, {
          kind: 'link',
          label: 'Open Shelf',
          href: SHELF_PATH,
        });
    }
    const room = roomLaneById.get(id);
    if (room) {
      return snapshotLane(id, room.title, 'users', room.items, {
        kind: 'link',
        label: 'See all',
        href: sharedPath(room.subject),
      });
    }
    const collection = collectionLaneById.get(id);
    if (collection) {
      return snapshotLane(id, collection.name, 'folder', collection.items, {
        kind: 'link',
        label: 'See all',
        href: collectionPath(collection.collectionId),
      });
    }
    const channel = channelLaneById.get(id);
    if (channel) {
      return snapshotLane(id, channel.view.name, 'filter', channel.items, {
        kind: 'link',
        label: 'See all',
        href: `/saved?view=${channel.view.uuid}`,
      });
    }
    return null;
  }

  // Write the snapshot whenever the live lanes settle on something new. Not
  // while anything is still loading: a lane missing only because its store
  // hasn't answered yet would be missing from the next cold start too.
  let currentOwner = $derived(auth.user?.did ?? null);
  let liveSettled = $derived(
    cacheHydrated && !roomsStore.loading && !shelfStore.loading && !followLinksStore.loading
  );
  //
  // The effect only notes that something changed (the lanes it reads are
  // computed for the page anyway); building and serializing the snapshot waits
  // for things to go quiet, so a run of mark-reads costs one write, not one each.
  let keptImages = '';
  $effect(() => {
    const owner = currentOwner;
    if (!owner || showSnapshot || isLoading || !liveSettled) return;
    void [
      visibleSectionIds,
      enriched,
      passages,
      continueItems,
      recentItems,
      shelfItems,
      followItems,
      followedItems,
      roomLanes,
      collectionLanes,
      channelLanes,
      askForFollows,
      isFirstRun,
    ];
    const timer = setTimeout(() => {
      const next: HomeSnapshot | null = isFirstRun
        ? null
        : {
            v: 1,
            savedAt: Date.now(),
            ...(newDesign.on ? { newDesign: true } : {}),
            sections: visibleSectionIds
              // One with nothing to show would stand between two that pair up.
              .filter((id) => !newDesign.on || laneHasItems(id))
              .map(snapshotSectionFor)
              .filter((section): section is SnapshotSection => section !== null),
            sample: nextSample ?? [],
          };
      writeHomeSnapshot(owner, next);
      const images = next ? snapshotImageUrls(next) : [];
      const key = images.join('\n');
      if (key !== keptImages) {
        keptImages = key;
        keepCardImages(images);
      }
    }, 1000);
    return () => clearTimeout(timer);
  });

  // --- Mobile chrome (mirrors the feed / highlights pages) ---
  const scrollDirection = useScrollDirection();
  let feedSwitcherOpen = $state(false);
  let notifSheetOpen = $state(false);

  function scrollToTop() {
    appScrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleCreateChannel(type: 'feed' | 'saved' = 'feed') {
    feedSwitcherOpen = false;
    sidebarStore.openChannelModal(null, type);
  }

  function handleEditChannel(id: number) {
    feedSwitcherOpen = false;
    sidebarStore.openChannelModal(id);
  }
</script>

{#snippet customizeButton()}
  <button type="button" class="customize-button" onclick={() => (customizeOpen = true)}>
    <Icon name="sliders" size={14} />
    Arrange Home
  </button>
{/snippet}

{#snippet homeSection(id: string)}
  {#if id === HOME_SECTION.welcome}
    <HomeWelcome
      onOpen={openWelcome}
      onDismiss={hiddenSections.has(id) ? undefined : () => toggleSection(id)}
    />
  {:else if newDesign.on && LOOK_BACK.some((section) => section.id === id)}
    {@const together = lookBackTogether && !hiddenSections.has(id)}
    {#if together ? id === lookBackFirst : laneHasItems(id)}
      <HomeLookBack
        passages={together || id === HOME_SECTION.highlights ? passages : []}
        due={together || id === HOME_SECTION.backAgain ? backAgainItems : []}
        dueFirst={lookBackFirst === HOME_SECTION.backAgain}
        {askedWhen}
        onOpenSource={(source) => void highlightPiece.open(source)}
        openingSource={highlightPiece.opening}
        onSaveNote={saveHighlightNote}
        onOpen={openLaneItem}
        onHover={handlePrefetch}
        onNotYet={askAgain}
      />
    {/if}
  {:else if id === HOME_SECTION.highlights}
    <HighlightReviewCard />
  {:else if id === HOME_SECTION.magazine}
    <MagazineRail
      issues={magazineStore.magazines}
      generating={magazineStore.generating}
      onGenerate={generateMagazine}
      onOpen={(rkey) => goto(`/daily?id=${rkey}`)}
    />
  {:else if id === HOME_SECTION.continue}
    {#if continueItems.length > 0}
      <HomeLane
        title="Continue reading"
        icon="clock"
        items={continueItems}
        onOpen={openLaneItem}
        onHover={handlePrefetch}
      />
    {/if}
  {:else if id === HOME_SECTION.backAgain}
    {#if backAgainEntries.length > 0}
      <BackAgain
        entries={backAgainEntries}
        {now}
        onOpen={(save) => {
          const key = displayKey(save);
          reader.openReader({ type: 'saved', item: save, key });
        }}
        onHover={(save) => void savesStore.prefetchContent(save.rkey)}
        onNotYet={(save) => resurfaceStore.openFor(save)}
      />
    {/if}
  {:else if id === HOME_SECTION.connections}
    {#if connectedSaves.length > 0}
      <NewConnections
        entries={connectedSaves}
        onOpen={(save) => {
          const key = displayKey(save);
          reader.openReader({ type: 'saved', item: save, key });
        }}
        onHover={(save) => void savesStore.prefetchContent(save.rkey)}
        onMarkSeen={(save) => savedConnectionsStore.markSeen(save.rkey)}
        onClearAll={() => savedConnectionsStore.markAllSeen()}
      />
    {/if}
  {:else if id === HOME_SECTION.watching}
    {#if watchedSaves.length > 0}
      <WatchedUpdates
        entries={watchedSaves}
        onOpen={(save) => {
          const key = displayKey(save);
          reader.openReader({ type: 'saved', item: save, key });
        }}
        onHover={(save) => void savesStore.prefetchContent(save.rkey)}
        onMarkSeen={(save) => savedWatchesStore.markSeen(save.rkey)}
        onClearAll={() => savedWatchesStore.markAllSeen()}
      />
    {/if}
  {:else if id === HOME_SECTION.follows}
    {#if askForFollows}
      <HomeFollowsAsk
        onDismiss={hiddenSections.has(id) ? undefined : () => toggleSection(HOME_SECTION.follows)}
      />
    {:else if followItems.length > 0}
      <HomeLane
        title="Shared by people you follow"
        icon="share-2"
        items={followItems}
        action={{ kind: 'link', label: 'See all', href: FOLLOWING_PATH }}
        onOpen={(vm) => {
          const link = followLinkByKey.get(vm.key);
          if (link) void openFollowLink(link, reader);
        }}
      />
    {/if}
  {:else if id === HOME_SECTION.random}
    {#if randomItems.length > 0}
      <HomeLane
        title="From further down"
        icon="layers"
        items={randomItems}
        action={{ kind: 'button', label: 'Shuffle', icon: 'refresh-cw', onClick: reshuffle }}
        onOpen={openLaneItem}
        onHover={handlePrefetch}
      />
    {/if}
  {:else if id === HOME_SECTION.recent}
    {#if recentItems.length > 0}
      <HomeLane
        title="Recently saved"
        icon="inbox"
        items={recentItems}
        sort={sortFor(id)}
        action={{ kind: 'link', label: 'See all', href: SAVED_PATH }}
        onOpen={openLaneItem}
        onHover={handlePrefetch}
      />
    {/if}
  {:else if id === HOME_SECTION.followed}
    {#if followedItems.length > 0}
      <HomeLane
        title="New from what you follow"
        icon="rss"
        items={followedItems}
        action={{ kind: 'link', label: 'Open Feeds', href: FEEDS_PATH }}
        onOpen={openFollowedItem}
      />
    {/if}
  {:else if id === HOME_SECTION.shelf}
    {#if shelfItems.length > 0}
      <HomeLane
        title="From your Shelf"
        icon="shelf"
        items={shelfItems}
        action={{ kind: 'link', label: 'Open Shelf', href: SHELF_PATH }}
        onOpen={openLaneItem}
        onHover={handlePrefetch}
      />
    {/if}
  {:else if roomLaneById.has(id)}
    {@const lane = roomLaneById.get(id)!}
    <HomeLane
      title={lane.title}
      icon="users"
      items={lane.items}
      action={{ kind: 'link', label: 'See all', href: sharedPath(lane.subject) }}
      onOpen={(vm) => {
        const item = lane.byKey.get(vm.key);
        if (item) void openRoomArticle(lane.subject, item);
      }}
    />
  {:else if collectionLaneById.has(id)}
    {@const lane = collectionLaneById.get(id)!}
    <HomeLane
      title={lane.name}
      icon="folder"
      items={lane.items}
      sort={sortFor(id)}
      action={{ kind: 'link', label: 'See all', href: collectionPath(lane.collectionId) }}
      onOpen={openLaneItem}
      onHover={handlePrefetch}
    />
  {:else if channelLaneById.has(id)}
    {@const lane = channelLaneById.get(id)!}
    <HomeLane
      title={lane.view.name}
      icon="filter"
      items={lane.items}
      action={{ kind: 'link', label: 'See all', href: `/saved?view=${lane.view.uuid}` }}
      onOpen={openLaneItem}
      onHover={handlePrefetch}
    />
  {/if}
{/snippet}

<svelte:window onpaste={pasteLink} />

<div class="home-page" class:lies-on-ground={newDesign.on}>
  {#if !newDesign.on}
    <header class="home-header" use:shellToolbar>
      <div class="header-inner">
        <NavigationDropdown currentTitle="Home" />
        {@render customizeButton()}
      </div>
    </header>
  {/if}

  <div class="home-body">
    <!-- With room for the Desk to say it, the page's name is only for screen readers. -->
    <div class="masthead" class:unsaid>
      <div class="masthead-text">
        {#if dateLabel && !unsaid}<p class="masthead-date">{dateLabel}</p>{/if}
        <h1 class="masthead-greeting">
          {isFirstRun ? 'Welcome to Skyreader' : unsaid ? 'Home' : greeting}
        </h1>
      </div>

      {#if !newDesign.on}
        <!-- In the phone layout the toolbar strip is gone (mobile uses the bottom bar), so
             the button rides in the masthead there instead. -->
        <div class="masthead-customize">{@render customizeButton()}</div>

        <!-- Saving stays one paste away after the first run's box is gone (in the new
             design Find takes links); + opens the Add dialog for everything else. The
             first run has its own, larger box, so not twice, and not before Home knows
             which it is (a new account's would show, then give way to the first run's). -->
        {#if auth.isAuthenticated && !isFirstRun && (libraryKnown || hasAnyLane || showSnapshot)}
          <div class="masthead-add">
            <SaveLinkPanel compact placeholder="Paste a link to save it" />
            <button
              type="button"
              class="masthead-add-more"
              onclick={() => sidebarStore.openAddModal()}
              aria-label="Add a source, import, or upload"
              title="Add a source, import, or upload"
            >
              <Icon name="plus" size={16} />
            </button>
          </div>
        {/if}
      {/if}
    </div>

    {#if deskPieces.length > 0 || (newDesign.on && !isFirstRun && (libraryKnown || savesStore.articles.length > 0 || snapshotSections.some((section) => section.lane)))}
      <HomeDesk
        bind:this={homeDesk}
        pieces={deskPieces}
        onOpen={(key) => (openingDeskKey = key)}
        onPick={pickForDesk}
      />
    {/if}

    {#if showSnapshot}
      <!-- Last visit's lanes, until the live ones are in (see the cold-start
           snapshot above). Sections that draw themselves render live. -->
      {#each snapshotSections as section (section.id)}
        {#if section.lane}
          {@const lane = section.lane}
          {#if newDesign.on && LOOK_BACK.some((o) => o.id === section.id)}
            {@const at = snapshotSections.indexOf(section)}
            {@const isBeside = (other?: SnapshotSection) =>
              LOOK_BACK.some((o) => o.id === other?.id)}
            <!-- The first of a pair draws both. -->
            {#if !isBeside(snapshotSections[at - 1])}
              {@const shown = isBeside(snapshotSections[at + 1])
                ? [section, snapshotSections[at + 1]]
                : [section]}
              {@const kept = (id: string) => shown.find((s) => s.id === id)?.lane?.items ?? []}
              <HomeLookBack
                passages={kept(HOME_SECTION.highlights).map(paintedPassage)}
                due={kept(HOME_SECTION.backAgain)}
                dueFirst={section.id === HOME_SECTION.backAgain}
                {askedWhen}
                onOpen={(vm) => openSnapshotItem(HOME_SECTION.backAgain, vm)}
              />
            {/if}
          {:else if lane.items.length > 0}
            <HomeLane
              title={lane.title}
              icon={lane.icon}
              items={lane.items}
              sort={cacheHydrated ? sortFor(section.id) : undefined}
              action={lane.action?.kind === 'shuffle'
                ? { kind: 'button', label: 'Shuffle', icon: 'refresh-cw', onClick: shuffleSnapshot }
                : lane.action}
              onOpen={(vm) => openSnapshotItem(section.id, vm)}
            />
          {/if}
        {:else}
          {@render homeSection(section.id)}
        {/if}
      {/each}
    {:else if isLoading}
      {#if !hiddenSections.has(HOME_SECTION.welcome)}
        {@render homeSection(HOME_SECTION.welcome)}
      {/if}
      {#if newDesign.on && !hiddenSections.has(HOME_SECTION.recent)}
        <HomeLane title="Recently saved" icon="inbox" items={[]} loading onOpen={() => {}} />
      {:else if !newDesign.on && !hiddenSections.has(HOME_SECTION.continue)}
        <HomeLane title="Continue reading" icon="clock" items={[]} loading onOpen={() => {}} />
      {/if}
      {#if !hiddenSections.has(HOME_SECTION.random)}
        <HomeLane title="From further down" icon="layers" items={[]} loading onOpen={() => {}} />
      {/if}
    {:else if isFirstRun}
      {#if !hiddenSections.has(HOME_SECTION.welcome)}
        {@render homeSection(HOME_SECTION.welcome)}
      {/if}
      <!-- The follows start belongs to the first run whether or not its lane is
           on Home yet; only an explicit hide drops it. -->
      <HomeFirstRun
        showFollows={!preferences.homeLayout.hidden.includes(HOME_SECTION.follows)}
        onOpenFollowLink={openFollowLinkItem}
        onAddFeed={() => sidebarStore.openAddFeedModal()}
        onAddHandle={() => sidebarStore.openAddHandleModal()}
      />
    {:else}
      <!-- In the reader's order (Customize). Empty lanes render nothing. -->
      {#each visibleSectionIds as id (id)}
        {@render homeSection(id)}
      {/each}

      <!-- After the lanes, so arriving late moves nothing above it: the sites the
           reader keeps saving from, to follow. Renders itself only when there are some. -->
      <HomeSiteSuggestions />

      {#if !hasAnyLane && deskPieces.length === 0}
        {#if subscriptionsStore.subscriptions.length === 0}
          <LibraryEmptyState
            onAddFeed={() => sidebarStore.openAddFeedModal()}
            onAddHandle={() => sidebarStore.openAddHandleModal()}
          />
        {:else}
          {#if auth.isAuthenticated && followLinksStore.scopeRequired && !preferences.homeLayout.hidden.includes(HOME_SECTION.follows)}
            <div class="follows-ask">
              <HomeFollowsStart onOpen={openFollowLinkItem} />
            </div>
          {/if}
          <EmptyState
            title="Nothing to read here yet"
            description="Save an article and it collects here: your recent reads, a few to pick back up, and a rotating handful from your pile."
            actionHref="/feeds"
            actionText="Browse your feeds"
            icon="📚"
          />
        {/if}
      {/if}

      <!-- Last, so it never sits above an empty state: what else Home could
           show, each previewed with its own way onto Home. -->
      {#if moreSections.length > 0}
        <section class="more" aria-label="More for Home">
          <button
            type="button"
            class="more-toggle"
            aria-expanded={showMore}
            aria-controls="home-more-sections"
            onclick={() => {
              showMore = !showMore;
              moreShown = MORE_BATCH;
            }}
          >
            <span class="more-title">
              {showMore ? 'Show less' : 'Show more'}
              <Icon name={showMore ? 'chevron-up' : 'chevron-down'} size={16} />
            </span>
            {#if !showMore}
              <span class="more-names">{moreSectionsPreview(moreSections.map((o) => o.label))}</span
              >
            {/if}
          </button>
          <div id="home-more-sections">
            {#if showMore}
              {#each moreVisible as section (section.id)}
                <div class="more-section">
                  {@render homeSection(section.id)}
                  <button type="button" class="more-add" onclick={() => toggleSection(section.id)}>
                    <Icon name="plus" size={14} />
                    Add {section.label} to Home
                  </button>
                </div>
              {/each}
              {#if moreLeft > 0}
                <button type="button" class="more-toggle more-next" onclick={showNextMore}>
                  <span class="more-title">
                    Show {Math.min(moreLeft, MORE_BATCH)} more
                    <Icon name="chevron-down" size={16} />
                  </span>
                  <span class="more-names"
                    >{moreSectionsPreview(
                      moreSections.slice(moreShown, moreShown + MORE_BATCH).map((o) => o.label)
                    )}</span
                  >
                </button>
              {/if}
            {/if}
          </div>
        </section>
      {/if}
    {/if}
  </div>

  <HomeCustomizeDialog
    open={customizeOpen}
    onclose={() => (customizeOpen = false)}
    {sections}
    hidden={hiddenSections}
    onReorder={reorderSections}
    onToggle={toggleSection}
    onReset={() =>
      // The tour's dismissal is the account's, not this device's layout: keep it.
      preferences.setHomeLayout(
        hiddenSections.has(HOME_SECTION.welcome)
          ? setSectionVisible(EMPTY_HOME_LAYOUT, HOME_SECTION.welcome, false)
          : EMPTY_HOME_LAYOUT
      )}
  />

  <!-- In the first run once something is put away, for the way back to it. -->
  {#if newDesign.on && (!isFirstRun || hiddenSections.size > 0)}
    <div class="foot-customize">{@render customizeButton()}</div>
  {/if}

  {#if mobileStore.isMobile && !readerItem}
    <MobileBottomBar
      controlsVisible={scrollDirection.controlsVisible}
      currentTitle="Home"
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
        currentTitle="Home"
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
      <!-- From a collection they read along with: mostly not a save of theirs, so
           Remove would act on one that doesn't exist. -->
      {@const shared = roomRefOf(item)}
      {@const finish = shared
        ? () => {
            finishShared(
              shared.item,
              shared.name,
              shared.save,
              (piece) => void roomsStore.markRead(shared.subject, piece)
            );
            reader.closeItem(item);
          }
        : undefined}
      <SavedReader
        readerItem={item}
        onClose={() => reader.closeItem(item)}
        onArchive={shared
          ? shared.save
            ? finish
            : undefined
          : isFollowedPick(item)
            ? undefined
            : () => handleArchive(item)}
        onRemove={shared || item.type !== 'saved' || !item.item.rkey
          ? undefined
          : () => handleRemove(item)}
        onMarkRead={shared && !shared.save ? finish : undefined}
        markedRead={Boolean(shared && !shared.save && shared.done)}
        onToggleSave={shared && item.type === 'saved' && !item.item.rkey
          ? () => void toggleSavedLink(shared.item.url, shared.item.title)
          : undefined}
        shared={shared
          ? {
              name: shared.name,
              readCount: shared.item.readCount,
              counts: true,
              done: shared.done || shared.item.readByMe,
            }
          : undefined}
      />
    {/snippet}
  </ReaderPages>
{/if}

<style>
  .home-page {
    width: 100%;
  }

  /* Moved into the shell's toolbar strip (see FeedPageHeader for the rationale):
     it rides on the ground colour above the content card, which supplies the
     separation a divider used to. */
  .home-header {
    background: transparent;
  }

  .lies-on-ground .masthead {
    margin-bottom: 0.25rem;
    border-bottom: 0;
  }

  .lies-on-ground .home-body {
    position: relative;
  }

  .lies-on-ground .masthead.unsaid {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  @media (--shell-mobile) {
    .home-header {
      display: none;
    }

    .home-page {
      padding-top: 0.5rem;
      padding-bottom: calc(var(--bottom-bar-height) + var(--safe-area-bottom) + 1rem);
    }
  }

  .foot-customize {
    display: flex;
    justify-content: center;
    padding: 0.5rem 0 1rem;
  }

  @media (--shell-mobile) {
    .home-page.lies-on-ground,
    .lies-on-ground .home-body {
      padding-top: 0;
    }

    .lies-on-ground .masthead {
      padding-top: 0.375rem;
      padding-right: calc(var(--places-end-width) + 0.25rem);
    }

    /* The date and greeting, a line each, are level with the buttons beside them, as a page's
       name is: both are centred 2.1875rem down (AppShell's .shell-end). */
    .lies-on-ground .masthead-text {
      display: flex;
      flex-direction: column;
      justify-content: center;
      min-height: 3.625rem;
    }

    .lies-on-ground .masthead-greeting {
      font-size: var(--phone-title);
      font-weight: var(--weight-bold);
    }
  }

  /* Full card width, title on the card's left edge and the preferences on its
     right — matching FeedPageHeader, so the bar reads as the card's own chrome
     and not as a floating column. Customize lives here rather than in the
     masthead, so the greeting is left to be a greeting. */
  .header-inner {
    min-height: var(--shell-bar-height);
    padding: 0.25rem var(--shell-bar-inset);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }

  /* Home is a browse surface, not a reading surface: the 800px band belongs to the
     feed body and the reader, where measure governs. Here the content unit is a
     horizontal lane, which is the one layout that turns width directly into value —
     more tiles seen, less scrolling. So Home fills the card instead of stranding a
     narrow column in it, capped only so the lanes stay a scannable sweep on very
     wide displays. */
  .home-body {
    max-width: 1440px;
    margin: 0 auto;
    padding: 0.5rem 0.75rem 2rem;
  }

  /* Just the greeting on the framed layout — Customize sits up in the toolbar
     strip. The hairline under the masthead separates it from the lanes. In the
     phone layout there is no strip, so the button comes back into this row, opposite
     the greeting (see .masthead-customize). */
  .masthead {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0.75rem 1rem;
    padding: 1rem 0.25rem 0.875rem;
    margin-bottom: 0.875rem;
    border-bottom: 1px solid var(--color-border);
  }

  .masthead-customize {
    display: none;
  }

  /* The paste box opposite the greeting, as wide as a URL needs and no wider. */
  .masthead-add {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    flex: 0 1 26rem;
    min-width: 0;
  }

  .masthead-add :global(.panel) {
    flex: 1;
    min-width: 0;
  }

  .masthead-add-more {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 2.25rem;
    height: 2.25rem;
    color: var(--color-text-secondary);
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    cursor: pointer;
  }

  .masthead-add-more:hover {
    color: var(--color-text);
    border-color: var(--color-text-secondary);
  }

  .masthead-add-more:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  @media (--shell-mobile) {
    /* Under the greeting, the row's full width. */
    .masthead-add {
      flex-basis: 100%;
      order: 3;
    }

    /* The bottom bar has its own +. */
    .masthead-add-more {
      display: none;
    }

    .masthead-customize {
      display: block;
      flex-shrink: 0;
      /* Sit level with the greeting's text rather than its descenders when the
         row bottom-aligns the two. */
      padding-bottom: 0.15rem;
    }
  }

  /* May shrink (the greeting wraps) so the button never pushes the row wider
     than a phone. */
  .masthead-text {
    min-width: 0;
  }

  .masthead-date {
    margin: 0 0 0.15rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .masthead-greeting {
    margin: 0;
    font-size: var(--text-2xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
    letter-spacing: var(--tracking-tight);
    color: var(--color-text);
  }

  /* One quiet button: every Home setting (where the app opens, card density,
     which sections show and their order) lives behind it, in HomeCustomizeDialog.
     Matches the daily-magazine rail's small bordered controls. */
  .customize-button {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    white-space: nowrap;
    cursor: pointer;
  }

  .customize-button:hover {
    background: var(--color-bg-secondary);
  }

  .customize-button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .follows-ask {
    max-width: 48rem;
    margin: 0.75rem 0.25rem 0;
  }

  /* Below the lanes, quiet: one line naming what else Home could show, then
     each previewed with its own way onto Home. */
  .more {
    margin: 2rem 0 1rem;
    padding-top: 1rem;
    border-top: 1px solid var(--color-border);
  }

  .more-section {
    margin-top: 1.5rem;
  }

  .more-toggle,
  .more-add {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    font: inherit;
    background: none;
    border: none;
    cursor: pointer;
  }

  .more-toggle {
    max-width: 100%;
    padding: 0.25rem;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
  }

  /* The title on one line, what's under it on the next, wrapping as it needs
     to: a phone has no room to put them side by side. */
  .more-toggle {
    flex-direction: column;
    align-items: flex-start;
    gap: 0.125rem;
    text-align: left;
  }

  .more-title {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    white-space: nowrap;
  }

  .more-names {
    font-size: var(--text-sm);
    font-weight: var(--weight-regular);
    line-height: var(--leading-normal);
  }

  .more-next {
    margin-top: 1.5rem;
  }

  .more-add {
    margin: 0.5rem 0.25rem 0;
    padding: 0.375rem 0.625rem;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-primary);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    transition: background-color 0.15s ease;
  }

  @media (hover: hover) {
    .more-toggle:hover {
      color: var(--color-text);
    }

    .more-add:hover {
      background: var(--color-bg-secondary);
    }
  }

  .more-toggle:focus-visible,
  .more-add:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 6px;
  }

  @media (prefers-reduced-motion: reduce) {
    .more-add {
      transition: none;
    }
  }
</style>
