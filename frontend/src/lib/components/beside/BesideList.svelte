<script lang="ts">
  // A place beside the page being read (the new desktop design): Feeds, the
  // Queue or the Shelf (its collections or its highlights) as one narrow list. Choosing something opens
  // it in the page's place, and the page goes to the Desk.
  import { tick } from 'svelte';
  import { page } from '$app/state';
  import Icon from '$lib/components/Icon.svelte';
  import { articlesStore } from '$lib/stores/articles.svelte';
  import ShelfSwitch from '$lib/components/shelf/ShelfSwitch.svelte';
  import { besideStore, type BesidePlace } from '$lib/stores/beside.svelte';
  import { deskEntryForSave, deskProgress } from '$lib/stores/desk.svelte';
  import { feedsVisitStore } from '$lib/stores/feedsVisit.svelte';
  import {
    feedViewStore,
    isSavedRowArchived,
    type FeedDisplayItem,
    type RiverItem,
  } from '$lib/stores/feedView.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { sitesStore } from '$lib/stores/sites.svelte';
  import { socialStore } from '$lib/stores/social.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
  import { formatRelativeTime } from '$lib/utils/date';
  import { getItemTitle } from '$lib/utils/displayItem';
  import { decodeEntities } from '$lib/utils/entities';
  import { followLinkTitle, openFollowLink } from '$lib/utils/followLinks';
  import { highlightPieceForReader } from '$lib/utils/highlightPiece';
  import { buildHighlightSourceLookups, resolveHighlightSource } from '$lib/utils/highlightSource';
  import { riverItemTime } from '$lib/utils/lastVisit';
  import { markRowRead } from '$lib/utils/markRowRead';
  import { readerUrl } from '$lib/utils/readerLink';
  import { formatTimeLeft } from '$lib/utils/readTime';
  import { saveAge } from '$lib/utils/saveAge';
  import { compareSavedNewestFirst, isSavedItemArchived, savedAtMs } from '$lib/utils/savedPile';
  import { shelfByline, shelfTitle } from '$lib/utils/shelf';
  import { markPostRead, postItem } from '$lib/utils/sitePosts';
  import { groupSites, postsInRoom, visiblePosts } from '$lib/utils/sites';
  import { FEEDS_PATH, SAVED_PATH, SHELF_PATH, collectionPath } from '$lib/utils/viewNav';
  import type { SavedItem } from '$lib/types';

  interface Props {
    place: BesidePlace;
    /** px from the window's left. */
    left: number;
    width: number;
    openKey: string;
    /** All the open page's keys. */
    openKeys: ReadonlySet<string>;
    /** Open this in the page's place, at a highlight if one is named. */
    onopen: (item: FeedDisplayItem, highlight?: string) => void;
  }

  let { place, left, width, openKey, openKeys, onopen }: Props = $props();

  interface Row {
    id: string;
    /** The piece it opens, under any of its keys, to tell the one that's open. */
    keys?: string[];
    title: string;
    meta?: string;
    read?: boolean;
    /** A passage, not a title. */
    quote?: boolean;
    open: () => void;
  }
  interface Section {
    id: string;
    title: string;
    rows: Row[];
  }

  const NAMES: Record<BesidePlace, string> = {
    feeds: 'Feeds',
    queue: 'Queue',
    shelf: 'Shelf',
  };

  let now = $state(Date.now());
  $effect(() => {
    void place;
    now = Date.now();
    if (place === 'feeds') void sitesStore.load();
    if (place === 'shelf') void shelfStore.load();
  });

  let onHighlights = $derived(place === 'shelf' && besideStore.shelfSide === 'highlights');

  // Opened over Feeds as a list: that list comes along, as it's filtered there.
  let fromList = $derived(besideStore.listUnder);

  // Some rows take a moment to open. Anything opened or closed meanwhile, here
  // or not, takes their place.
  let asked = 0;
  function unlessMovedOn(): typeof onopen {
    const mine = ++asked;
    return (...piece) => {
      if (mine === asked) onopen(...piece);
    };
  }
  $effect(() => {
    void place;
    void openKey;
    return () => void asked++;
  });

  // --- Rows -------------------------------------------------------------------

  const WORDS_PER_MIN = 200;
  function saveRow(save: SavedItem): Row {
    const entry = deskEntryForSave(save);
    const minutes = save.wordCount ? Math.max(1, Math.round(save.wordCount / WORDS_PER_MIN)) : null;
    const time = minutes && formatTimeLeft(minutes, deskProgress(entry) ?? 0);
    return {
      id: save.rkey,
      keys: [entry.key, ...entry.progressKeys],
      title: shelfTitle(save),
      meta: [shelfByline(save), time].filter(Boolean).join(' · '),
      open: () => onopen({ type: 'saved', item: save, key: savedItemDisplayKey(save) }),
    };
  }

  function sourceOf(row: RiverItem): string {
    if (row.type === 'article') {
      const sub = subscriptionsStore.byId.get(row.item.subscriptionId);
      return sub?.customTitle || sub?.title || '';
    }
    if (row.type === 'document') {
      const subs = subscriptionsStore.documentSubsByAuthorDid.get(row.item.authorDid);
      const sub = subs?.find((s) => s.feedUrl === row.item.siteUri) ?? subs?.[0];
      return sub?.customTitle || sub?.title || '';
    }
    return row.type === 'link' ? 'Shared by people you follow' : (shelfByline(row.item) ?? '');
  }

  function savedKeys(url: string): string[] {
    const save = savesStore.find(url);
    return save ? deskEntryForSave(save).progressKeys : [];
  }

  function riverRow(row: RiverItem): Row {
    return {
      id: row.key,
      keys: row.type === 'link' ? [row.key, row.item.url, ...savedKeys(row.item.url)] : [row.key],
      title: row.type === 'link' ? followLinkTitle(row.item) : getItemTitle(row),
      meta: [sourceOf(row), formatRelativeTime(riverItemTime(row))].filter(Boolean).join(' · '),
      read:
        row.type === 'document'
          ? itemLabelsStore.isSocialRead(row.key)
          : row.type === 'saved'
            ? isSavedRowArchived(row)
            : itemLabelsStore.isRead(row.key),
      open: () => {
        markRowRead(row);
        if (row.type === 'link') void openFollowLink(row.item, { openReader: unlessMovedOn() });
        else onopen(row);
      },
    };
  }

  let listName = $derived.by(() => {
    const { feedFilter, categoryFilter, activeFilteredView } = feedViewStore;
    if (feedFilter) {
      const sub = subscriptionsStore.byId.get(Number(feedFilter));
      if (sub) return sub.customTitle || sub.title;
    }
    return activeFilteredView?.name ?? categoryFilter ?? 'Feeds';
  });

  function feedSections(): Section[] {
    if (fromList) {
      const rows = feedViewStore.currentItems.map(riverRow);
      return [{ id: 'list', title: feedViewStore.showOnlyUnread ? 'Unread' : 'All', rows }];
    }
    const groups = groupSites(sitesStore.sites, feedsVisitStore.marker, now);
    return groups.flatMap((group) =>
      group.sites.map((site, i) => ({
        id: site.rkey,
        title: i === 0 ? group.title : '',
        rows: visiblePosts(site)
          .slice(0, postsInRoom(site.room))
          .map((post) => ({
            id: post.id,
            keys: [post.id],
            title: decodeEntities(post.title) || post.url || 'Untitled',
            meta: [site.title, formatRelativeTime(post.publishedAt)].join(' · '),
            read: post.read || itemLabelsStore.isReadHere(post.id),
            open: async () => {
              markPostRead(site, post);
              const mine = ++asked;
              const item = await postItem(post);
              if (mine !== asked) return;
              if (item) onopen(item);
              else toastStore.update(toastStore.add(''), 'error', 'Couldn’t open that.');
            },
          })),
      }))
    );
  }

  function queueSections(): Section[] {
    const sections: Section[] = [];
    const saves = savesStore.articles
      .filter((save) => !isSavedItemArchived(save, itemLabelsStore.isArchived))
      .sort(compareSavedNewestFirst);
    for (const save of saves) {
      const age = saveAge(savedAtMs(save), now);
      if (sections.at(-1)?.title !== age) sections.push({ id: age, title: age, rows: [] });
      sections.at(-1)!.rows.push(saveRow(save));
    }
    return sections;
  }

  let collectionId = $state<string | null>(null);
  let collection = $derived(collectionId ? shelfStore.find(collectionId) : undefined);

  // Back on the row it was opened from, so the keyboard stays in the list.
  async function leaveCollection() {
    const id = collectionId;
    collectionId = null;
    await tick();
    listEl?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id ?? '')}"]`)?.focus();
  }

  function shelfSections(): Section[] {
    if (collection) {
      return [{ id: 'in', title: '', rows: shelfStore.itemsIn(collection.id).map(saveRow) }];
    }
    return [
      {
        id: 'collections',
        title: 'Collections',
        rows: shelfStore.collections.map((c) => {
          const count = shelfStore.itemsIn(c.id).length;
          return {
            id: c.id,
            title: c.name,
            meta: count === 1 ? '1 piece' : `${count} pieces`,
            open: () => {
              collectionId = c.id;
              listEl?.scrollTo(0, 0);
              // The row pressed is gone: the way back takes the focus.
              void tick().then(() => backEl?.focus());
            },
          };
        }),
      },
      { id: 'all', title: 'Everything', rows: shelfStore.items.map(saveRow) },
    ].filter((s) => s.rows.length > 0);
  }

  function highlightSections(): Section[] {
    const lookups = buildHighlightSourceLookups(
      articlesStore.allArticles,
      socialStore.documents,
      savesStore.articles,
      subscriptionsStore.subscriptions
    );
    const seen = new Set<string>();
    const sections = new Map<string, Section & { at: number }>();
    for (const { itemKey, itemType, highlight } of itemLabelsStore.allHighlights) {
      if (seen.has(highlight.id)) continue;
      seen.add(highlight.id);
      const key = itemLabelsStore.canonicalKey(itemKey);
      const source = resolveHighlightSource(key, itemType, lookups, highlight);
      const section = sections.get(key) ?? { id: key, title: source.title, rows: [], at: 0 };
      sections.set(key, section);
      section.at = Math.max(section.at, highlight.createdAt);
      section.rows.push({
        id: highlight.id,
        title: highlight.selector.exact,
        meta: highlight.note,
        quote: true,
        open: () => {
          const open = unlessMovedOn();
          if (source.displayItem) return open(source.displayItem, highlight.id);
          void highlightPieceForReader(source).then((piece) => {
            if (piece) open(piece, highlight.id);
          });
        },
      });
    }
    return [...sections.values()].sort((a, b) => b.at - a.at);
  }

  let sections = $derived(
    place === 'feeds'
      ? feedSections()
      : place === 'queue'
        ? queueSections()
        : onHighlights
          ? highlightSections()
          : shelfSections()
  );

  // --- The list itself ----------------------------------------------------------

  // Only so many are drawn until the end comes near.
  const STEP = 60;
  let drawn = $state(STEP);
  let showing = $derived([place, onHighlights, collectionId].join());
  let listEl = $state<HTMLElement>();
  let backEl = $state<HTMLElement>();
  $effect(() => {
    void showing;
    drawn = STEP;
    listEl?.scrollTo(0, 0);
  });
  $effect(() => {
    if (place !== 'shelf' || onHighlights) collectionId = null;
  });
  let total = $derived(sections.reduce((n, s) => n + s.rows.length, 0));
  let visible = $derived.by(() => {
    let room = drawn;
    return sections.flatMap((s) => {
      const rows = s.rows.slice(0, Math.max(0, room));
      room -= rows.length;
      return rows.length > 0 ? [{ ...s, rows }] : [];
    });
  });
  function onscroll() {
    if (!listEl || listEl.scrollTop + listEl.clientHeight * 2 < listEl.scrollHeight) return;
    if (drawn < total) drawn += STEP;
    else if (place === 'feeds' && fromList && feedViewStore.hasMore) {
      drawn += STEP;
      void feedViewStore.loadMore();
    }
  }

  let title = $derived(
    place === 'feeds' && fromList ? listName : (collection?.name ?? NAMES[place])
  );
  let href = $derived(
    place === 'feeds'
      ? fromList
        ? readerUrl(new URL(page.url), null)
        : FEEDS_PATH
      : place === 'queue'
        ? SAVED_PATH
        : collection
          ? collectionPath(collection.id)
          : onHighlights
            ? '/highlights'
            : SHELF_PATH
  );
  let loading = $derived(
    place === 'feeds' && !fromList
      ? !sitesStore.loaded && !sitesStore.failed
      : onHighlights
        ? itemLabelsStore.isLoading
        : place === 'shelf'
          ? shelfStore.loading
          : savesStore.loading
  );
  const EMPTY: Record<BesidePlace, string> = {
    feeds: 'Nothing new here.',
    queue: 'Nothing in your Queue.',
    shelf: 'Nothing on your Shelf yet.',
  };

  function close() {
    besideStore.close();
  }

  // The list has its own keys while the focus is in it; the reader leaves them be.
  function onkeydown(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (collectionId) void leaveCollection();
      else close();
      return;
    }
    const by = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    e.stopPropagation();
    const rows = [...(listEl?.querySelectorAll<HTMLElement>('.row') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + by))]?.focus();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
<section
  class="place-list page-on-ground"
  tabindex="-1"
  aria-label={`${title}, beside your page`}
  style:left={`${left}px`}
  style:width={`${width}px`}
  {onkeydown}
>
  <header>
    {#if collection}
      <button
        type="button"
        class="icon"
        bind:this={backEl}
        aria-label="Back to the Shelf"
        title="Back to the Shelf"
        onclick={leaveCollection}
      >
        <Icon name="arrow-left" size={18} />
      </button>
    {/if}
    <h2>{title}</h2>
    <a class="icon" {href} aria-label={`Open ${title}`} title={`Leave the page for ${title}`}>
      <Icon name="maximize" size={16} />
    </a>
    <button type="button" class="icon" aria-label="Close the list" title="Close" onclick={close}>
      <Icon name="x" size={18} />
    </button>
  </header>
  {#if place === 'shelf' && !collection}
    <div class="sides">
      <ShelfSwitch side={besideStore.shelfSide} onchoose={(side) => besideStore.showShelf(side)} />
    </div>
  {/if}
  <div class="list" bind:this={listEl} {onscroll}>
    {#each visible as section (section.id)}
      {#if section.title}<h3>{section.title}</h3>{/if}
      <ul>
        {#each section.rows as row (row.id)}
          {@const isOpen = !!row.keys?.some((key) => openKeys.has(key))}
          <li>
            <button
              type="button"
              class="row"
              data-row={row.id}
              class:read={row.read}
              class:quote={row.quote}
              aria-current={isOpen ? 'true' : undefined}
              onclick={() => {
                if (!isOpen) row.open();
              }}
            >
              <span class="title">{row.title}</span>
              {#if row.meta}<span class="meta">{row.meta}</span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p>{loading ? 'Loading…' : onHighlights ? 'Nothing highlighted yet.' : EMPTY[place]}</p>
    {/each}
  </div>
</section>

<style>
  .place-list {
    outline: none;
    position: fixed;
    top: var(--ground-top);
    bottom: 16px;
    z-index: 62;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    overflow: hidden;
    border-radius: 18px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
    animation: stand 0.36s cubic-bezier(0.2, 0.8, 0.3, 1);
  }

  @keyframes stand {
    from {
      opacity: 0;
      transform: translateX(-24px);
    }
  }

  header {
    display: flex;
    align-items: center;
    gap: 0.125rem;
    padding: 0.5rem 0.5rem 0.375rem 1rem;
  }

  header button:first-child {
    margin-left: -0.625rem;
  }

  h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .icon {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .sides {
    padding: 0 1rem 0.5rem;
  }

  .list {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 0.5rem 1rem;
  }

  h3 {
    margin: 0;
    padding: 0.75rem 0.5rem 0.25rem;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    color: var(--color-text-secondary);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .row {
    display: block;
    width: 100%;
    padding: 0.5rem;
    border: 0;
    border-radius: 10px;
    background: none;
    color: var(--color-text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .title,
  .meta {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    overflow-wrap: anywhere;
  }

  .title {
    -webkit-line-clamp: 3;
    line-clamp: 3;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    line-height: 1.35;
  }

  .quote .title {
    -webkit-line-clamp: 4;
    line-clamp: 4;
    font-weight: var(--weight-regular);
  }

  .read .title {
    font-weight: var(--weight-regular);
    color: var(--color-text-secondary);
  }

  .meta {
    -webkit-line-clamp: 2;
    line-clamp: 2;
    margin-top: 0.125rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .row[aria-current] {
    background: var(--color-sidebar-active);
    cursor: default;
  }

  .row:focus-visible,
  .icon:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  @media (hover: hover) {
    .icon:hover,
    .row:not([aria-current]):hover {
      background: var(--color-bg-secondary);
    }
  }

  p {
    margin: 0;
    padding: 1rem 0.5rem;
    color: var(--color-text-secondary);
  }

  @media (prefers-reduced-motion: reduce) {
    .place-list {
      animation: none;
    }
  }
</style>
