<script lang="ts">
  import { isArchiveFeedSource } from '$lib/utils/newsletters';
  import { appScrollTo, appScrollBy, appScrollTop, appViewportRect } from '$lib/utils/appScroll';
  import { tick, untrack } from 'svelte';
  import ArticleCard from '$lib/components/ArticleCard.svelte';
  import SavedReader from '$lib/components/feed/SavedReader.svelte';
  import InfiniteScrollSentinel from '$lib/components/common/InfiniteScrollSentinel.svelte';
  import {
    feedViewStore,
    isSavedRowArchived,
    setSavedRowArchived,
    type FeedDisplayItem,
    type RiverItem,
  } from '$lib/stores/feedView.svelte';
  import { feedArchiveStore } from '$lib/stores/feedArchive.svelte';
  import { MAX_ARTICLES_PER_FEED } from '$lib/services/articleMerge';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { linkblogStore } from '$lib/stores/linkblog.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
  import { toggleSavedItemSave } from '$lib/utils/readerSave';
  import { toggleSavedLink } from '$lib/utils/saveLink';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { followLinksStore } from '$lib/stores/followLinks.svelte';
  import { searchChannelsStore } from '$lib/stores/searchChannels.svelte';
  import { matchSharers } from '$lib/utils/searchChannels';
  import { savedItemArticle } from '$lib/utils/savesChannel';
  import { followLinkArticle, markFollowLinkRead, openFollowLink } from '$lib/utils/followLinks';
  import type { Article, FollowLink, SocialDocument } from '$lib/types';
  import { feedPath } from '$lib/utils/viewNav';
  import { getDocumentEffectiveUrl } from '$lib/utils/linkPost';
  import { countWork } from '$lib/utils/workCounters';
  import { feedsVisitStore } from '$lib/stores/feedsVisit.svelte';
  import { IDLE_MS, isFeedsHome, lastVisitLineIndex, riverItemTime } from '$lib/utils/lastVisit';
  import { page } from '$app/state';
  import { formatRelativeTime } from '$lib/utils/date';

  // An article card's read state. Each card re-evaluates it only when its own
  // label changes (itemLabels tracks per key), so the dev-build count is how the
  // responsiveness spec checks that one mark-read touches one card, not all.
  function cardIsRead(guid: string): boolean {
    countWork('cardLabels');
    return itemLabelsStore.isRead(guid);
  }

  interface Props {
    onToggleSave: (article: Article) => void;
    onUnshare: (guid: string) => void;
    onReaderChange?: (open: boolean) => void;
  }

  let { onToggleSave, onUnshare, onReaderChange }: Props = $props();

  // Resolve the atproto.documents subscription a document belongs to, so its
  // publication label can link and filter like an RSS feed title. Mirrors the
  // author + publication scoping in feedView.svelte.ts's document filter.
  function findDocumentSubscription(doc: SocialDocument) {
    const subs = subscriptionsStore.documentSubsByAuthorDid.get(doc.authorDid);
    if (!subs || subs.length === 0) return undefined;
    // Prefer a publication-scoped sub whose publication URI matches the doc's site
    const scoped = subs.find((s) => s.feedUrl?.startsWith('at://') && s.feedUrl === doc.siteUri);
    if (scoped) return scoped;
    // Fall back to any author-level sub
    return subs[0];
  }

  // "Group by site" folded the rest of this row's source: where its own view is.
  function moreFrom(item: RiverItem): { count: number; href: string; name: string } | null {
    const count = feedViewStore.moreFromSource(item.key);
    if (count === 0) return null;
    const sub =
      item.type === 'article'
        ? subscriptionsStore.byId.get(item.item.subscriptionId)
        : item.type === 'document'
          ? findDocumentSubscription(item.item)
          : undefined;
    if (!sub?.id) return null;
    return { count, href: feedPath(sub.id), name: sub.customTitle || sub.title };
  }

  // New since your last visit: with unread counts off, Feeds marks where the
  // reader left off with a line instead of a number (utils/lastVisit.ts). Only in
  // Feeds itself, newest first, where "above the line" means "since then". Feeds
  // is told by the URL: the store's filters outlive this list, and the page
  // applies a new URL's after this mounts.
  let onFeeds = $derived(isFeedsHome(page.url));
  let visitLine = $derived.by((): number | null => {
    if (preferences.showUnreadCounts || !onFeeds || !feedViewStore.isEverythingView) return null;
    if (feedViewStore.currentSortOrder !== 'newest') return null;
    const marker = feedsVisitStore.marker;
    if (marker === null) return null;
    return lastVisitLineIndex(feedViewStore.currentItems.map(riverItemTime), marker);
  });
  let visitLabel = $derived.by(() => {
    const marker = feedsVisitStore.marker;
    return marker === null ? '' : `Last visit · ${formatRelativeTime(marker)}`;
  });

  // Looking at Feeds is the visit: on arrival, whenever it comes back into view,
  // and every minute while someone is using it (a window left open overnight
  // isn't being looked at), so coming back after a while draws the line where
  // this visit ended. The first touch is made before the list first paints, so
  // the line doesn't jump into place.
  // Only while counts are off: with them on, there's no line or dot to keep up.
  let tracking = $derived(onFeeds && !preferences.showUnreadCounts);
  if (isFeedsHome(page.url) && !preferences.showUnreadCounts) feedsVisitStore.arrive();
  let lastInput = Date.now();
  $effect(() => {
    if (!tracking) return;
    const visible = () => document.visibilityState === 'visible';
    const touch = () => untrack(() => feedsVisitStore.touch());
    const onInput = () => {
      const idle = Date.now() - lastInput >= IDLE_MS;
      lastInput = Date.now();
      // Back at an idle window: another device may have looked meanwhile, and
      // this is a look, so hear about it and count it now, not at the next tick.
      if (idle && visible()) void feedsVisitStore.pull().then(touch);
    };
    const tickActive = () => {
      if (visible() && Date.now() - lastInput < IDLE_MS) touch();
    };
    const onVisibility = () => {
      if (visible()) {
        lastInput = Date.now();
        // Another device may have looked meanwhile: hear about it first.
        void feedsVisitStore.pull().then(touch);
      } else {
        endVisit();
      }
    };
    // The end of a visit: counted as a look only if someone was using it.
    const endVisit = () =>
      untrack(() =>
        Date.now() - lastInput < IDLE_MS
          ? feedsVisitStore.touch(Date.now(), true)
          : feedsVisitStore.flush()
      );
    lastInput = Date.now();
    // Arriving from a channel or a source, where this list stayed mounted.
    untrack(() => feedsVisitStore.arrive());
    const timer = setInterval(tickActive, 60_000);
    const inputs = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
    // Capture: the list scrolls in its own element, and scroll doesn't bubble.
    for (const type of inputs)
      window.addEventListener(type, onInput, { passive: true, capture: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      // Leaving Feeds is the end of the visit.
      if (visible()) endVisit();
      clearInterval(timer);
      for (const type of inputs) window.removeEventListener(type, onInput, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });

  // The fullscreen reader as a navigation stack (shared with the saved list), so
  // a curated Collection piece opens on top of the edition and Back returns to it.
  const reader = useReaderStack({ onReaderChange: (open) => onReaderChange?.(open) });
  let readerItem = $derived(reader.readerItem);
  const openReader = reader.openReader;
  const closeReader = reader.closeReader;
  const openCollectionPiece = reader.openCollectionPiece;

  export function openSelectedReader() {
    reader.openSelectedReader();
  }

  // Element refs for scroll observation
  let articleElements = $state<HTMLElement[]>([]);
  let anchorSuppressed = $state(false);
  let anchorTransitionCount = 0;

  async function beginAnchorTransition() {
    anchorTransitionCount += 1;
    anchorSuppressed = true;
    // Apply overflow-anchor before changing the list's layout so native scroll
    // anchoring cannot race or double-correct our explicit compensation.
    await tick();
  }

  async function endAnchorTransition() {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    anchorTransitionCount -= 1;
    if (anchorTransitionCount === 0) anchorSuppressed = false;
  }

  async function preservingCardTop(index: number, mutate: () => void) {
    const el = articleElements[index];
    const before = el?.getBoundingClientRect().top;
    await beginAnchorTransition();
    try {
      mutate();
      await tick();
      const after = el?.getBoundingClientRect().top;
      if (before !== undefined && after !== undefined && Math.abs(after - before) > 1) {
        // An absolute post-layout scroll avoids racing Chrome mobile's URL-bar resize.
        appScrollTo({ top: appScrollTop() + (after - before), behavior: 'instant' });
      }
    } finally {
      await endAnchorTransition();
    }
  }

  async function collapseAndReanchor(index: number, collapse: () => void) {
    // Against the pane's top edge, not the window's: on desktop the scroll
    // viewport starts below the toolbar strip and the card border, so a card
    // that has scrolled off the visible top still reports a small positive
    // `top`. Measuring against 0 would call it "still in view", skip the
    // re-anchor, and strand the reader far down the feed — the exact thing the
    // re-anchor exists to prevent.
    const viewportTop = appViewportRect().top;
    const wasAboveViewport =
      (articleElements[index]?.getBoundingClientRect().top ?? viewportTop) < viewportTop;
    await beginAnchorTransition();
    try {
      collapse();
      await tick();
      if (wasAboveViewport) {
        articleElements[index]?.scrollIntoView({ block: 'start' });
      }
    } finally {
      await endAnchorTransition();
    }
  }

  function scrollToCenter(index?: number) {
    const targetIndex = index ?? feedViewStore.selectedIndex;
    const el = articleElements[targetIndex];
    if (!el) return;

    // A quarter of the way down the *scroll viewport*, which on desktop is the
    // framed content card — inset from the window by the toolbar strip.
    const rect = el.getBoundingClientRect();
    const viewport = appViewportRect();
    const offset = rect.top - (viewport.top + viewport.height / 4);

    appScrollBy({ top: offset, behavior: 'instant' });
  }

  async function handleExpand(index: number) {
    const key = feedViewStore.currentItems[index]?.key ?? null;
    if (key !== null && feedViewStore.expandedKey === key) {
      // Collapsing a long body removes a lot of height; if the card's top had
      // scrolled above the viewport, that vanished height would strand you far
      // down the feed. Re-anchor the now-collapsed card to the top so you land
      // back on what you were reading. Only when it had scrolled off the top —
      // a card still in view stays put.
      //
      // Measure BEFORE collapsing, then use scrollIntoView (not a relative
      // scrollBy) so the browser computes the final position atomically: on
      // mobile a relative scroll races the body shrink and the URL-bar resize
      // and can overshoot all the way to the page top. scroll-margin-top on the
      // wrapper keeps it clear of the (desktop) fixed header.
      await collapseAndReanchor(index, () => feedViewStore.collapse());
    } else {
      // Selecting this card can collapse a taller card above it. Preserve the
      // tapped card's viewport position across both state changes.
      await preservingCardTop(index, () => {
        feedViewStore.select(index);
        feedViewStore.expand(index);
      });
    }
  }

  async function handleSelect(index: number) {
    const key = feedViewStore.currentItems[index]?.key ?? null;
    if (key !== null && feedViewStore.selectedKey === key) {
      await collapseAndReanchor(index, () => feedViewStore.deselect());
    } else {
      await preservingCardTop(index, () => feedViewStore.select(index));
    }
  }

  function handleToggleRead(article: Article) {
    if (itemLabelsStore.isRead(article.guid)) {
      itemLabelsStore.markAsUnread(article.guid);
    } else {
      // Track item to keep it visible in unread filter for this session
      feedViewStore.trackSeenThisSession({
        type: 'article',
        item: article,
        key: article.guid,
      });
      const sub = subscriptionsStore.subscriptions.find((s) => s.id === article.subscriptionId);
      itemLabelsStore.markAsRead(sub?.rkey || '', article.guid, article.url, article.title);
    }
  }

  function handleToggleDocumentRead(doc: SocialDocument) {
    if (itemLabelsStore.isSocialRead(doc.recordUri)) {
      itemLabelsStore.markSocialAsUnread(doc.recordUri);
    } else {
      // Track item to keep it visible in unread filter for this session
      feedViewStore.trackSeenThisSession({
        type: 'document',
        item: doc,
        key: doc.recordUri,
      });
      itemLabelsStore.markSocialAsRead(
        'document',
        doc.recordUri,
        doc.authorDid,
        doc.canonicalUrl || '',
        doc.title
      );
    }
  }

  function handleToggleFollowLinkRead(link: FollowLink, key: string) {
    if (itemLabelsStore.isRead(key)) {
      itemLabelsStore.markAsUnread(key);
    } else {
      feedViewStore.trackSeenThisSession({ type: 'link', item: link, key });
      markFollowLinkRead(link);
    }
  }

  function handleReaderSave() {
    if (!readerItem) return;
    if (readerItem.type === 'article') {
      onToggleSave(readerItem.item);
    } else if (readerItem.type === 'saved') {
      // An article opened from its `?read=` URL (reload, Forward, a link) comes
      // back as the save it already is, not as the feed article — see readerSave.
      void toggleSavedItemSave(readerItem.item);
    } else if (readerItem.type === 'document') {
      const doc = readerItem.item;
      itemLabelsStore.toggleSave(
        doc.recordUri,
        'document',
        doc.canonicalUrl || doc.path || '',
        doc.title,
        {
          type: 'document',
          recordUri: doc.recordUri,
          url: doc.canonicalUrl || doc.path || '',
          title: doc.title,
          description: doc.description,
          publishedAt: doc.publishedAt,
        }
      );
    }
  }

  export function getArticleElements(): HTMLElement[] {
    return articleElements;
  }

  // --- Archive ("Show older") ----------------------------------------------
  //
  // Only offered in a single-RSS-feed view: the archive read is per-feed, and in
  // a combined view "older" has no single meaning. The items render below the
  // list and outside the indexed `#each`, so keyboard navigation and
  // scroll-to-mark-read still operate on the reading list only — this is a
  // deliberate look into the archive, not more of the feed.
  let archiveSub = $derived.by(() => {
    const filter = feedViewStore.feedFilter;
    if (!filter || feedViewStore.isSavedView) return undefined;
    const sub = subscriptionsStore.subscriptions.find((s) => s.id === Number(filter));
    if (!sub?.feedUrl) return undefined;
    if (!isArchiveFeedSource(sub.sourceType)) return undefined;
    return sub;
  });

  // Switching feeds (or leaving the single-feed view) drops whatever was loaded.
  $effect(() => {
    const id = archiveSub?.id ?? null;
    if (feedArchiveStore.subscriptionId !== id) feedArchiveStore.reset(id);
  });

  // The affordance only makes sense once the local window is actually full —
  // below that there is nothing the cap has trimmed, so there is nothing older
  // to show that the list isn't already showing.
  let archiveOffered = $derived.by(() => {
    if (!archiveSub || feedViewStore.hasMore) return false;
    return feedViewStore.filteredArticles.length >= MAX_ARTICLES_PER_FEED;
  });

  export { scrollToCenter };
</script>

{#if readerItem}
  <SavedReader {readerItem} onClose={closeReader} onToggleSave={handleReaderSave} />
{/if}

<div
  class="article-list"
  class:anchor-suppressed={anchorSuppressed}
  class:hidden-behind-reader={readerItem !== null}
>
  {#each feedViewStore.currentItems as displayItem, index (displayItem.key)}
    <!-- A saved search's match carries the passage it matched on, and who shared it. -->
    {@const match = feedViewStore.isSearchChannel
      ? searchChannelsStore.matchFor(
          displayItem.type === 'saved' ? displayItem.item.rkey : displayItem.key
        )
      : undefined}
    {@const more = moreFrom(displayItem)}
    {#if index === visitLine}
      <div class="visit-line" role="separator" aria-label={visitLabel}>
        <span>{visitLabel}</span>
      </div>
    {/if}
    <div class="article-item-anchor" bind:this={articleElements[index]}>
      {#if displayItem.type === 'article'}
        {@const article = displayItem.item}
        {@const sub = subscriptionsStore.byId.get(article.subscriptionId)}
        <ArticleCard
          {article}
          siteUrl={sub?.siteUrl || sub?.feedUrl}
          feedTitle={sub?.customTitle || sub?.title}
          feedId={sub?.id}
          isRead={cardIsRead(article.guid)}
          isSaved={itemLabelsStore.isSaved(article.guid)}
          isShared={linkblogStore.isShared(article.url)}
          shareNote={linkblogStore.getNote(article.url)}
          followSharers={followLinksStore.forUrl(article.url)?.sharers ??
            (match ? matchSharers(match) : undefined)}
          matchSnippet={match?.snippet}
          selected={preferences.expandAllItems || feedViewStore.selectedKey === displayItem.key}
          expanded={feedViewStore.expandedKey === displayItem.key}
          highlighted={feedViewStore.selectedKey === displayItem.key}
          onToggleSave={() => onToggleSave(article)}
          onToggleRead={() => handleToggleRead(article)}
          onUnshare={() => onUnshare(article.url)}
          onSelect={() => handleSelect(index)}
          onExpand={() => handleExpand(index)}
          onOpenFullscreen={() => openReader(displayItem)}
        />
      {:else if displayItem.type === 'document'}
        {@const doc = displayItem.item}
        {@const docSub = findDocumentSubscription(doc)}
        {@const docUrl = getDocumentEffectiveUrl(doc)}
        <ArticleCard
          document={doc}
          feedId={docSub?.id}
          isRead={itemLabelsStore.isSocialRead(doc.recordUri)}
          isSaved={itemLabelsStore.isSaved(doc.recordUri)}
          followSharers={followLinksStore.forUrl(docUrl)?.sharers ??
            (match ? matchSharers(match) : undefined)}
          matchSnippet={match?.snippet}
          selected={preferences.expandAllItems || feedViewStore.selectedKey === displayItem.key}
          expanded={feedViewStore.expandedKey === displayItem.key}
          highlighted={feedViewStore.selectedKey === displayItem.key}
          onToggleSave={() =>
            itemLabelsStore.toggleSave(doc.recordUri, 'document', docUrl, doc.title, {
              type: 'document',
              recordUri: doc.recordUri,
              url: docUrl,
              title: doc.title,
              description: doc.description,
              publishedAt: doc.publishedAt,
            })}
          onToggleRead={() => handleToggleDocumentRead(doc)}
          onSelect={() => handleSelect(index)}
          onExpand={() => handleExpand(index)}
          onOpenFullscreen={() => openReader(displayItem)}
          onOpenCollectionPiece={openCollectionPiece}
        />
      {:else if displayItem.type === 'link'}
        {@const link = displayItem.item}
        {@const linkArticle = followLinkArticle(link)}
        <ArticleCard
          article={linkArticle}
          feedTitle={link.site}
          followLink={link}
          followSharers={link.sharers}
          matchSnippet={match?.snippet}
          isRead={itemLabelsStore.isRead(displayItem.key)}
          isSaved={savesStore.isSaved(link.url)}
          isShared={linkblogStore.isShared(link.url)}
          shareNote={linkblogStore.getNote(link.url)}
          selected={preferences.expandAllItems || feedViewStore.selectedKey === displayItem.key}
          expanded={feedViewStore.expandedKey === displayItem.key}
          highlighted={feedViewStore.selectedKey === displayItem.key}
          onToggleSave={() =>
            void toggleSavedLink(link.url, link.title ? linkArticle.title : undefined)}
          onToggleRead={() => handleToggleFollowLinkRead(link, displayItem.key)}
          onUnshare={() => onUnshare(link.url)}
          onSelect={() => handleSelect(index)}
          onExpand={() => handleExpand(index)}
          onOpenFullscreen={() => void openFollowLink(link, reader)}
        />
      {:else if displayItem.type === 'saved'}
        <!-- A save the channel takes in from the Library: the same card as the
             river's, so List / Expand mean the same thing for every row. It's
             read once archived, as in the Queue. -->
        {@const save = displayItem.item}
        <ArticleCard
          article={savedItemArticle(save, displayItem.key)}
          {save}
          isRead={isSavedRowArchived(displayItem)}
          isSaved={true}
          isShared={linkblogStore.isShared(save.url)}
          shareNote={linkblogStore.getNote(save.url)}
          followSharers={followLinksStore.forUrl(save.url)?.sharers ??
            (match ? matchSharers(match) : undefined)}
          matchSnippet={match?.snippet}
          selected={preferences.expandAllItems || feedViewStore.selectedKey === displayItem.key}
          expanded={feedViewStore.expandedKey === displayItem.key}
          highlighted={feedViewStore.selectedKey === displayItem.key}
          onToggleSave={() => void savesStore.remove(save.rkey)}
          onToggleRead={() => {
            const archived = isSavedRowArchived(displayItem);
            // Archiving reads it, so it stays put until the view changes.
            if (!archived) feedViewStore.trackSeenThisSession(displayItem);
            void setSavedRowArchived(displayItem, !archived);
          }}
          onUnshare={() => onUnshare(save.url)}
          onSelect={() => handleSelect(index)}
          onExpand={() => handleExpand(index)}
          onOpenFullscreen={() => openReader(displayItem)}
        />
      {/if}
      {#if more}
        <a class="more-from-site" href={more.href}>
          {more.count} more from {more.name}
        </a>
      {/if}
    </div>
  {/each}

  <InfiniteScrollSentinel
    hasMore={feedViewStore.hasMore}
    isLoading={feedViewStore.isLoadingMore}
    onLoadMore={() => feedViewStore.loadMore()}
  />

  {#if archiveOffered && archiveSub}
    {#each feedArchiveStore.items as article (article.guid)}
      <div class="article-item-anchor">
        <ArticleCard
          {article}
          siteUrl={archiveSub.siteUrl || archiveSub.feedUrl}
          feedTitle={archiveSub.customTitle || archiveSub.title}
          feedId={archiveSub.id}
          isRead={cardIsRead(article.guid)}
          isSaved={itemLabelsStore.isSaved(article.guid)}
          isShared={linkblogStore.isShared(article.url)}
          shareNote={linkblogStore.getNote(article.url)}
          onToggleSave={() => onToggleSave(article)}
          onToggleRead={() => handleToggleRead(article)}
          onUnshare={() => onUnshare(article.url)}
          onOpenFullscreen={() => openReader({ type: 'article', item: article, key: article.guid })}
        />
      </div>
    {/each}

    <div class="archive-footer">
      {#if feedArchiveStore.error}
        <p class="archive-note">{feedArchiveStore.error}</p>
      {:else}
        <p class="archive-note">
          Showing the newest {MAX_ARTICLES_PER_FEED} — older items stay in your archive.
        </p>
      {/if}
      {#if !feedArchiveStore.exhausted}
        <button
          class="btn btn-secondary"
          disabled={feedArchiveStore.loading}
          onclick={() => feedArchiveStore.loadMore(archiveSub)}
        >
          {feedArchiveStore.loading ? 'Loading…' : 'Show older'}
        </button>
      {/if}
    </div>
  {/if}

  {#if preferences.scrollToMarkAsRead && !feedViewStore.hasMore && feedViewStore.currentItems.length > 0}
    <div class="scroll-mark-overscroll"></div>
  {/if}
</div>

<style>
  .article-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .article-list.anchor-suppressed {
    overflow-anchor: none;
  }

  /* When a collapse re-anchors a card to the top (see handleExpand), leave a
     little air above it. The control bar no longer overlaps the list — it sits
     on the shell's ground above the content card — so this is breathing room
     now, not clearance. */
  .article-item-anchor {
    scroll-margin-top: 0.5rem;
  }

  /* Group by site: a quiet line under the source's newest post. */
  .more-from-site {
    display: block;
    padding: 0.25rem 1rem 0.375rem;
    font-size: 0.8125rem;
    color: var(--color-text-secondary);
    text-decoration: none;
  }

  .more-from-site:hover {
    color: var(--color-primary);
    text-decoration: underline;
  }

  /* New since your last visit: a hairline with a quiet label where the reader
     left off. Everything above it arrived since. */
  .visit-line {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem 1rem;
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
  }

  .visit-line::before,
  .visit-line::after {
    content: '';
    flex: 1;
    border-top: 1px solid var(--color-border);
  }

  .hidden-behind-reader {
    visibility: hidden;
    position: fixed;
    pointer-events: none;
  }

  .scroll-mark-overscroll {
    height: 100vh;
    pointer-events: none;
  }

  /* Quiet by construction: one line of explanation and one button, at the end
     of the list where someone has already run out of reading. No banner. */
  .archive-footer {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    padding: 1.5rem 0;
  }

  .archive-note {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    text-align: center;
  }
</style>
