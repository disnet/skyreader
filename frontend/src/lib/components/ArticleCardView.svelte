<script lang="ts">
  import { formatReadTime } from '$lib/utils/readTime';
  // PURE presentational article card. Renders entirely from props — no stores,
  // no services, no fetching $effects. All data resolution and interaction logic
  // lives in the container (ArticleCard.svelte). See articleCardView.types.ts.
  import Icon from './Icon.svelte';
  import { PUBLIC_APP_HINTS } from '$lib/constants/publicApps';
  import AtmospherePanel from '$lib/components/feed/AtmospherePanel.svelte';
  import ConnectToPrevious from '$lib/components/feed/ConnectToPrevious.svelte';
  import CollectionReader from '$lib/components/feed/CollectionReader.svelte';
  import { bskyEmbed } from '$lib/actions/bsky-embed';
  import { mathRender } from '$lib/actions/math-render';
  import { imageLightbox } from '$lib/actions/image-lightbox';
  import { videoTranscript } from '$lib/actions/video-transcript';
  import { overlapShadow } from '$lib/actions/overlap-shadow';
  import { appScrollElement } from '$lib/utils/appScroll';
  import type { ArticleCardViewProps } from './articleCardView.types';
  import { safeHref } from '$lib/utils/sanitize';
  import { handleFootnoteClick, noteMarkers } from '$lib/utils/footnoteNav';

  let {
    // data
    itemUrl,
    itemTitle,
    relativeDate,
    faviconUrl,
    displayFeedTitle,
    feedTitle,
    feedId,
    readTimeMinutes,
    contentLabels = [],
    labelWarning = null,
    sanitizedContent,
    hasContent,
    isDocumentMode,
    isLinkPostMode,
    linkPostNote,
    linkPostNoteHtml,
    linkPostExcerpt,
    linkPostThumb,
    authorHandle,
    authorDisplayName,
    authorAvatar,
    authorDid,
    followSharers,
    matchSnippet,
    isFollowLink = false,
    isLibrarySave = false,
    showReadDot = true,
    followLinkCard,
    keptLinkCard,
    socialContext,
    laneRow = [],
    filters = [],
    activeFilter = 'all',
    stream = { idle: true, loading: false, entries: [] },
    sembleContext,
    itemTagCount,
    itemTags = [],
    collectionPieceCount = 0,
    collection,
    // state
    isRead = false,
    isSaved = false,
    selected = false,
    expanded = false,
    isOpen,
    highlighted = false,
    isTruncated = false,
    bodyPending = false,
    canExpand = false,
    currentlyShared = false,
    canShare = false,
    canRecommend = false,
    isRecommended = false,
    currentNote,
    hasShareDraft = false,
    showActionBarIntegrations = false,
    overflowMenuOpen = false,
    showFetchOriginal = false,
    showFetchOriginalMenu = false,
    fetchingOriginal = false,
    hasFetchedOriginal = false,
    canFollowSource = false,
    hasSaveToSemble = false,
    hasSaveToMargin = false,
    hasOpenFullscreen = false,
    saveExpanded,
    shareExpanded = false,
    // bindings
    bodyEl = $bindable(),
    tagBtnRef = $bindable(),
    overflowTriggerRef = $bindable(),
    saveBtnRef = $bindable(),
    shareBtnRef = $bindable(),
    // callbacks
    onHeaderClick,
    onContentTap,
    onToggleRead,
    onToggleSave,
    onOpenSaveMenu,
    onToggleRecommend,
    onOpenUrl,
    onOpenFullscreen,
    onOpenCollectionPiece,
    onSaveCollectionPiece,
    isCollectionPieceSaved,
    onOpenLinkMenu,
    onExpandToggle,
    onTagClick,
    onOverflowClick,
    onOverflowOpenUrl,
    onFetchOriginal,
    onOverflowFetchOriginal,
    onOverflowTag,
    onOverflowSemble,
    onOverflowMargin,
    onSaveToSemble,
    onSaveToMargin,
    onFollowSource,
    onSelectFilter,
    onOpenStream,
    onNearViewport,
    onRetryStream,
    onCreateInLane,
    onComposeShare,
    onEditShare,
    onToggleShareMenu,
    onOpenAuthor,
    onSaveConnection,
    onCreateConnection,
    connectSuggestion,
    isConnectionSaved,
    onMentionClick,
    onCloseOverflow,
  }: ArticleCardViewProps = $props();

  // The external URL shown beneath a link post's quote, trimmed of its scheme and
  // any trailing slash so it reads as a clean address rather than a raw href.
  const linkDisplayUrl = $derived((itemUrl ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, ''));

  // The collapsed preview line-clamps the body, so anything below the clamp
  // (notably the footnotes list) can't be jumped to — the card has to expand
  // first. `class:truncated` is set on every selected, unexpanded body, but it
  // only *hides* anything when the body actually overflows the clamp, which is
  // what `isTruncated` measures. A short Leaflet post that fits shows its
  // footnotes on screen, so there the jump stays live (and the container's
  // content tap would do nothing anyway).
  const bodyClamped = $derived(selected && !expanded && isTruncated);

  // The content tap: keep the pure DOM guards here (let real links / media play),
  // then hand off the expand-vs-select decision to the container via onContentTap.
  function handleContentClick(e: MouseEvent) {
    // Footnote markers jump within this card's own content (scoped lookup, so
    // other cards' footnotes on the same page don't interfere) — except while
    // the preview is clamped, where the footnotes list is below the clamp: there
    // the tap is only kept from following its href and falls through to the
    // ordinary expand tap below (skipping the anchor guard, since the marker is
    // an anchor).
    const footnote = handleFootnoteClick(e, e.currentTarget as HTMLElement, {
      jump: !bodyClamped,
    });
    if (footnote === 'handled') return;
    // A @mention opens the add-feed dialog for that account (to subscribe to their
    // publications) instead of following its bsky-profile href fallback.
    const mention = (e.target as HTMLElement).closest<HTMLElement>('a[data-mention-did]');
    if (mention) {
      const did = mention.dataset.mentionDid;
      if (did) {
        e.preventDefault();
        e.stopPropagation();
        onMentionClick?.(did);
        return;
      }
    }
    if (footnote !== 'suppressed' && (e.target as HTMLElement).closest('a')) return;
    if ((e.target as HTMLElement).closest('video, audio, iframe')) return;
    // A click that ends a drag-select shouldn't expand/collapse the card — let
    // the text selection stand so it can be highlighted (matters most for short
    // articles that show inline and would otherwise collapse on the same click).
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
      e.stopPropagation();
      return;
    }
    e.stopPropagation();
    onContentTap?.();
  }

  // The Discussion lanes are toggled from a button in the action bar. They render
  // in flow inside the sticky footer (above the action row), so opening them grows
  // the pinned footer upward rather than scrolling the card. Ephemeral display
  // state, so it lives in the view.
  let atmosphereOpen = $state(false);
  // The reader chose to read past a content-label warning on this card.
  let labelRevealed = $state(false);
  let labelGated = $derived(!!labelWarning && !labelRevealed);

  // Whether the sticky action bar is currently pinned over scrolling content
  // (vs. resting at the card's natural bottom). Driven by the overlapShadow
  // action on the sentinel below the bar — presentation behavior the view owns,
  // so it stays testable from /dev/cards without the container.
  let actionBarFloating = $state(false);

  // Headline numbers for the action-bar button: total references across lanes,
  // whether any lane hit its lookup cap, and whether one of them is the user's.
  const atmosphereTotal = $derived(laneRow.reduce((sum, l) => sum + l.count, 0));
  const atmosphereCapped = $derived(laneRow.some((l) => l.capped));
  const atmosphereMine = $derived(laneRow.some((l) => l.isMine));

  // Recommend reads the same inline and in ⋯ (where it lives on a narrow card).
  const recommendTitle = $derived(
    isRecommended
      ? 'You recommended this publicly. Tap to take it back'
      : 'Recommend publicly. Anyone can see it'
  );
  const recommendLabel = $derived(isRecommended ? 'Recommended' : 'Recommend');

  // The action-bar Share button is the whole linkblog affordance on a card: not
  // yet shared it opens the composer to draft one, already shared it reopens the
  // composer on what you posted (where editing and removal live). It shows
  // whenever sharing is possible at all — the container says so, OR the item is
  // already shared — so pressing it never makes the button vanish.
  const showShare = $derived(canShare || currentlyShared);
  // Shared with commentary vs. shared bare: the button carries that distinction
  // now that the note itself no longer sits under the article.
  const hasShareNote = $derived(Boolean(currentNote?.trim()));

  // Are the Discussion lanes rendered? Gated on the toggle plus having lanes to
  // show.
  let panelOpen = $derived(atmosphereOpen && laneRow.length > 0);

  // Tell the container when this card is on its way onto the screen, so the
  // Discussion counts are fetched for the cards a reader actually reaches rather
  // than every card the list renders. One shot: once seen, always counted.
  function nearViewport(node: HTMLElement) {
    if (typeof IntersectionObserver === 'undefined') {
      onNearViewport?.();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onNearViewport?.();
          observer.disconnect();
        }
      },
      // Against the pane, not the window: above the shell breakpoint the list
      // scrolls inside a framed card, and a card scrolled out of that card's
      // overflow is clipped before a viewport-rooted rootMargin can widen
      // anything — the margin would buy no lead time at all. Null (mobile) is
      // the viewport, which is the scroller there.
      { root: appScrollElement(), rootMargin: '600px 0px' }
    );
    observer.observe(node);
    return {
      destroy() {
        observer.disconnect();
      },
    };
  }
</script>

{#snippet linkCard(card: {
  title: string;
  description: string | null;
  thumb: string | null;
  domain: string;
})}
  <button
    type="button"
    class="follow-link-card"
    title={itemUrl}
    onclick={(e) => {
      e.stopPropagation();
      onOpenFullscreen?.();
    }}
  >
    <span class="follow-link-card-text">
      <span class="follow-link-card-title">{card.title}</span>
      {#if card.description}
        <span class="follow-link-card-description">{card.description}</span>
      {/if}
      <span class="follow-link-card-domain">
        {#if faviconUrl}<img src={faviconUrl} alt="" class="link-post-url-favicon" />{/if}
        {card.domain}
      </span>
    </span>
    {#if card.thumb}
      <img src={card.thumb} alt="" class="follow-link-card-thumb" loading="lazy" />
    {/if}
  </button>
{/snippet}

<article
  use:nearViewport
  class="article-item"
  class:read={isRead}
  class:selected
  class:expanded
  class:open={isOpen}
  class:highlighted
>
  <div class="article-sticky-header">
    <div class="article-header-row">
      {#if showReadDot || isLibrarySave}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <span
          class="read-toggle"
          class:unread={!isRead}
          title={isLibrarySave
            ? isRead
              ? 'Move back to Inbox'
              : 'Archive'
            : isRead
              ? 'Mark unread'
              : 'Mark read'}
          onclick={(e) => {
            e.stopPropagation();
            onToggleRead?.();
          }}
          role="button"
          tabindex="-1"
        >
          <span class="read-dot"></span>
        </span>
      {/if}
      <button class="article-header" onclick={() => onHeaderClick?.()}>
        <span class="title-line">
          {#if faviconUrl}
            <img src={faviconUrl} alt="" class="favicon" />
          {/if}
          <span class="article-title">
            {#if isOpen && itemUrl}
              <a
                href={safeHref(itemUrl)}
                target="_blank"
                rel="noopener"
                class="article-title-link"
                onclick={(e) => e.stopPropagation()}>{itemTitle}</a
              >
            {:else}
              {itemTitle}
            {/if}
          </span>
        </span>
        {#if isLinkPostMode && authorDid}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <span
            class="via-pill"
            title="@{authorHandle}"
            onclick={(e) => {
              e.stopPropagation();
              onOpenAuthor?.(authorDid);
            }}
            role="button"
            tabindex="-1"
          >
            <span class="via-label">Shared by</span>
            {#if authorAvatar}
              <img src={authorAvatar} alt="" class="via-avatar" />
            {/if}
            <span class="via-name">{authorDisplayName}</span>
          </span>
        {/if}
        {#if followSharers && !isLinkPostMode}
          <span class="via-pill follows-pill" title={followSharers.title}>
            <span class="via-label">Shared by</span>
            {#if followSharers.avatars.length > 0}
              <span class="follows-avatars" aria-hidden="true">
                {#each followSharers.avatars as avatar, i (i)}
                  <img src={avatar} alt="" class="via-avatar" />
                {/each}
              </span>
            {/if}
            <span class="via-name">{followSharers.names}</span>
          </span>
        {/if}
        {#if collectionPieceCount > 0}
          <span
            class="edition-tag"
            title="A curated edition of {collectionPieceCount} {collectionPieceCount === 1
              ? 'piece'
              : 'pieces'}"
          >
            <Icon name="layers" size={12} />Edition · {collectionPieceCount}
          </span>
        {/if}
        {#if isLibrarySave}
          <span class="feed-title-label" title="Something you saved"
            ><Icon name="bookmark" size={12} />From your saves</span
          >
        {:else if displayFeedTitle && isFollowLink}
          <span class="feed-title-label" title="Shared on Bluesky"
            ><Icon name="globe" size={12} />{displayFeedTitle}</span
          >
        {:else if displayFeedTitle && !isLinkPostMode}
          {#if feedId}
            <a
              href="/feeds?feed={feedId}"
              class="feed-title-link"
              title={isDocumentMode ? 'standard.site' : 'RSS'}
              onclick={(e) => e.stopPropagation()}
              ><Icon
                name={isDocumentMode ? 'standard-site' : 'rss'}
                size={12}
              />{displayFeedTitle}</a
            >
          {:else}
            <span class="feed-title-label" title={isDocumentMode ? 'standard.site' : 'RSS'}
              ><Icon
                name={isDocumentMode ? 'standard-site' : 'rss'}
                size={12}
              />{displayFeedTitle}</span
            >
          {/if}
        {/if}
        {#if readTimeMinutes > 0}
          <span class="article-read-time"
            ><Icon name="clock" size={12} /> {formatReadTime(readTimeMinutes)}</span
          >
        {/if}
        {#each contentLabels as label (label.value)}
          <span
            class="content-label"
            class:warn={label.warn}
            title={label.name === label.value
              ? `Labeled “${label.value}” by the writer`
              : 'Labeled by the writer'}>{label.name}</span
          >
        {/each}
        <span class="article-date">{relativeDate}</span>
      </button>
    </div>
  </div>

  {#if matchSnippet?.length && !expanded}
    <p class="match-snippet">
      {#each matchSnippet as seg, i (i)}{#if seg.match}<mark>{seg.text}</mark
          >{:else}{seg.text}{/if}{/each}
    </p>
  {/if}

  {#if isOpen && labelGated}
    <div class="label-gate">
      <p>The writer labeled this post <strong>{labelWarning}</strong>.</p>
      <button
        type="button"
        class="label-gate-show"
        onclick={(e) => {
          e.stopPropagation();
          labelRevealed = true;
        }}>Show post</button
      >
    </div>
  {:else if isOpen}
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="article-content" onclick={handleContentClick}>
      {#if isLinkPostMode}
        <!-- A link post: the author's note as prose, then the linked article as a
             quoted snippet of its own context, then the address. Tapping the URL
             opens the in-app reader (fetched on demand). -->
        {#if linkPostNoteHtml}
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          <div class="link-post-note">{@html linkPostNoteHtml}</div>
        {/if}
        {#if linkPostExcerpt}
          <blockquote class="link-post-quote">{linkPostExcerpt}</blockquote>
        {/if}
        <button
          class="link-post-url"
          title={itemUrl}
          onclick={(e) => {
            e.stopPropagation();
            onOpenLinkMenu?.(e.currentTarget.getBoundingClientRect());
          }}
        >
          {#if faviconUrl}<img src={faviconUrl} alt="" class="link-post-url-favicon" />{/if}
          <span class="link-post-url-text">{linkDisplayUrl}</span>
          <Icon name="external-link" size={13} />
        </button>
      {:else if collection}
        <!-- A curated edition: render its pieces as embedded cards (the same
             CollectionReader the fullscreen reader uses), so the river and the
             reader show the edition identically. -->
        <div class="article-body-wrapper" class:has-fade={selected && !expanded && isTruncated}>
          <!-- .collection-host (not .article-body): the prose globals (p/ol/li/
               blockquote margins) would otherwise bleed into the edition's card
               layout. Keeps the clamp behavior for the collapsed preview.
               `inert` while clamped: the line-clamp visually hides the lower
               pieces' Save/Open buttons but leaves them tab-focusable + clickable,
               so the collapsed preview reads as a pure teaser (expand to act). -->
          <div
            bind:this={bodyEl}
            class="collection-host"
            class:truncated={selected && !expanded}
            inert={selected && !expanded}
          >
            <CollectionReader
              {collection}
              onOpenPiece={onOpenCollectionPiece}
              onSavePiece={onSaveCollectionPiece}
              isPieceSaved={isCollectionPieceSaved}
            />
          </div>
        </div>
      {:else if followLinkCard}
        <!-- A follows link, drawn as what was posted: the sharer's words, then
             the link card. There's no article text until the page is fetched
             (opening the card, or the button below), and the card says so
             better than an empty or one-line body would. -->
        {#if followLinkCard.said}
          <blockquote class="link-post-quote follow-said">{followLinkCard.said.text}</blockquote>
          <p class="follow-said-by">{followLinkCard.said.name}, on Bluesky</p>
        {/if}
        {@render linkCard(followLinkCard)}
      {:else if hasContent}
        <div class="article-body-wrapper" class:has-fade={selected && !expanded && isTruncated}>
          <div
            bind:this={bodyEl}
            class="article-body"
            class:truncated={selected && !expanded}
            class:body-pending={bodyPending}
            use:bskyEmbed
            use:mathRender
            use:videoTranscript={{ follow: true }}
            use:imageLightbox={{ enabled: selected && !bodyClamped }}
            use:noteMarkers
          >
            {@html sanitizedContent}
          </div>
        </div>
      {/if}
      {#if keptLinkCard && !collection}
        <!-- A liked or bookmarked post: its words above, the article it linked
             here, so the row reads as a way into that article. -->
        <div class="kept-link-card">{@render linkCard(keptLinkCard)}</div>
      {/if}
      <!-- When the feed only gave us a short excerpt, offer to pull the full
           article inline. Hidden once the body is long (full-content feeds)
           or already fetched. Sits at the end of the body, not in the ⋯ menu,
           so it reads as a natural "continue reading" affordance. Hidden while
           the collapsed preview is clamped — you can't reach the body's end. -->
      {#if !isLinkPostMode && !collection && hasContent}
        {#if showFetchOriginal && !(selected && !expanded && isTruncated)}
          <button
            class="fetch-original"
            disabled={fetchingOriginal}
            onclick={(e) => {
              e.stopPropagation();
              onFetchOriginal?.();
            }}
          >
            <Icon name="file-text" size={15} />
            <span>{fetchingOriginal ? 'Fetching full article…' : 'Fetch full article'}</span>
          </button>
        {/if}
      {/if}
    </div>

    <!-- Link-post social context (Constellation): how often this post itself was
         quoted. Who ELSE linked the article is the discussion's subject, not
         this row's — it used to be repeated here from the same standard.site
         index the linkblog lane reads, so the same people appeared twice on one
         card under the same words. The panel owns them now. Adornment only. -->
    {#if isLinkPostMode && socialContext && socialContext.quoteCount > 0}
      <div class="link-post-context">
        <span class="context-stat">
          {socialContext.quoteCount}
          {socialContext.quoteCount === 1 ? 'quote' : 'quotes'}
        </span>
      </div>
    {/if}

    <!-- The action bar's container is the sticky footer: when expanded it pins to
         the bottom of the viewport while the article scrolls behind it, then
         slides flat into the card's end once you reach the bottom. The Discussion
         area (note + lanes) lives INSIDE it, above the action row, so it rides the
         same sticky band — opening it grows the band upward from the bar (no
         scroll), and while floating the whole stack reads as one footer:

           …article body
           ── drop shadow ──
           [ discussion lanes ]
           [ action row ]
    -->
    <!-- At the article's end, before the sticky footer: its own section, so
         it isn't lost among the discussion. -->
    {#if expanded && connectSuggestion}
      <div class="connect-previous-slot">
        <ConnectToPrevious suggestion={connectSuggestion} />
      </div>
    {/if}

    <div class="article-actions-container" class:floating={actionBarFloating}>
      <!-- The Discussion lanes, in flow above the action row so they ride the
           same sticky band. Shown when Discussion is toggled (panelOpen). -->
      <AtmospherePanel
        {laneRow}
        {filters}
        {activeFilter}
        {stream}
        {sembleContext}
        lanesOpen={panelOpen}
        panelId="discussion-panel"
        {itemUrl}
        showHeading={false}
        {onSelectFilter}
        onRetry={onRetryStream}
        {onCreateInLane}
        {onOpenAuthor}
        {onSaveConnection}
        {onCreateConnection}
        {isConnectionSaved}
      />
      <div class="article-actions">
        <!-- Save button. Label tracks state ("Save" → "Saved") and the bookmark
             fills green, so the confirmation persists rather than relying on a
             subtle color shift the user might miss. Where the container can
             toggle it (`onOpenSaveMenu`), Save splits in two: the button
             toggles the save, and the arrow beside it, shown whenever there's a
             save to file (`saveExpanded` defined), opens the reader's Save panel
             (the Shelf, collections, and Remove), saving first if need be. The
             toggle stays put while the arrow comes and goes, so focus does too.
             Otherwise `saveExpanded` alone makes the one button open it. -->
        {#if onOpenSaveMenu}
          <div class="save-split save-lead">
            <button
              class="action-btn save-toggle"
              class:saved={isSaved}
              aria-label="Save"
              aria-pressed={isSaved}
              title={isSaved ? 'Saved. Tap to remove from your saves' : 'Save to your Queue'}
              onclick={(e) => {
                e.stopPropagation();
                onToggleSave?.();
              }}
            >
              <span class="action-icon"><Icon name="bookmark" size={16} /></span><span
                class="action-label">{isSaved ? 'Saved' : 'Save'}</span
              >
            </button>
            {#if saveExpanded !== undefined}
              <button
                class="action-btn save-menu-btn"
                class:saved={isSaved}
                aria-label={isSaved ? 'Shelf and collections' : 'Save to the Shelf or a collection'}
                title={isSaved ? 'Shelf and collections' : 'Save to the Shelf or a collection'}
                aria-haspopup="dialog"
                aria-expanded={saveExpanded}
                onclick={(e) => {
                  e.stopPropagation();
                  onOpenSaveMenu();
                }}
                bind:this={saveBtnRef}
              >
                <span class="action-caret" aria-hidden="true"
                  ><Icon name="chevron-down" size={12} /></span
                >
              </button>
            {/if}
          </div>
        {:else}
          <button
            class="action-btn save-lead"
            class:saved={isSaved}
            title={saveExpanded !== undefined
              ? isSaved
                ? 'Saved to your Queue'
                : 'Save to your Queue'
              : isSaved
                ? 'Saved to read later. Tap to remove'
                : 'Save to read later'}
            aria-haspopup={saveExpanded !== undefined ? 'dialog' : undefined}
            aria-expanded={saveExpanded}
            onclick={(e) => {
              e.stopPropagation();
              onToggleSave?.();
            }}
            bind:this={saveBtnRef}
          >
            <span class="action-icon"><Icon name="bookmark" size={16} /></span><span
              class="action-label">{isSaved ? 'Saved' : 'Save'}</span
            >{#if saveExpanded !== undefined}<span class="action-caret" aria-hidden="true"
                ><Icon name="chevron-down" size={12} /></span
              >{/if}
          </button>
        {/if}
        <!-- Recommend: the one-tap, public "worth reading". No composer, no note —
             that's what Share is for. The title says it's public, since the
             record lives in the reader's repo where anyone can see it. On a
             narrow card it moves into ⋯, which keeps the row to Save and a few
             full-size icons. -->
        {#if canRecommend}
          <button
            class="action-btn recommend-btn"
            class:saved={isRecommended}
            aria-pressed={isRecommended}
            title={recommendTitle}
            onclick={(e) => {
              e.stopPropagation();
              onToggleRecommend?.();
            }}
          >
            <span class="action-icon"><Icon name="thumbs-up" size={16} /></span><span
              class="action-label">{recommendLabel}</span
            >
          </button>
        {/if}
        <!-- Share. Not yet shared it reads "Share" (a saved draft turns the label
             into "Draft"); already shared it reads "Shared" and carries a dot
             when there's commentary behind it. Where the container offers a
             menu (onToggleShareMenu), it opens the reader's Share menu: your
             linkblog, Bluesky, the discussion page. Otherwise it goes straight
             to the composer. -->
        {#if showShare}
          <button
            class="action-btn share-btn"
            class:saved={currentlyShared}
            title={onToggleShareMenu
              ? 'Share'
              : currentlyShared
                ? hasShareNote
                  ? 'Shared with a note. Tap to edit'
                  : 'Shared without a note. Tap to add one'
                : hasShareDraft
                  ? 'Resume your share draft'
                  : 'Write a share for your linkblog'}
            aria-haspopup={onToggleShareMenu ? 'menu' : undefined}
            aria-expanded={onToggleShareMenu ? shareExpanded : undefined}
            onclick={(e) => {
              e.stopPropagation();
              if (onToggleShareMenu) onToggleShareMenu();
              else if (currentlyShared) onEditShare?.();
              else onComposeShare?.();
            }}
            bind:this={shareBtnRef}
          >
            <span class="action-icon"
              ><Icon name="share" size={16} />{#if currentlyShared && hasShareNote}<span
                  class="note-dot"
                  aria-hidden="true"
                ></span>{/if}</span
            ><span class="action-label"
              >{currentlyShared ? 'Shared' : hasShareDraft ? 'Draft' : 'Share'}</span
            >{#if onToggleShareMenu}<span class="action-caret" aria-hidden="true"
                ><Icon name="chevron-down" size={12} /></span
              >{/if}
          </button>
        {/if}
        <!-- Discussion: the social hub. The total reference count rides the
             button, which reads active while open and tints when one of those
             references is yours. -->
        {#if laneRow.length > 0}
          <button
            class="action-btn atmosphere-btn"
            aria-label={atmosphereTotal > 0
              ? `Discussion ${atmosphereTotal}${atmosphereCapped ? '+' : ''}`
              : 'Discussion'}
            class:active={atmosphereOpen}
            class:has-mentions={atmosphereTotal > 0}
            aria-expanded={atmosphereOpen}
            aria-controls="discussion-panel"
            title={atmosphereTotal > 0
              ? `${atmosphereTotal}${atmosphereCapped ? '+' : ''} across the Atmosphere`
              : 'Add to the discussion'}
            onclick={(e) => {
              e.stopPropagation();
              atmosphereOpen = !atmosphereOpen;
              // Opening is the request to resolve who wrote about this — the
              // counts are always-on, the people are not.
              if (atmosphereOpen) onOpenStream?.();
            }}
          >
            <span class="action-icon"><Icon name="activity" size={16} /></span><span
              class="action-label">Discussion</span
            >{#if atmosphereTotal > 0}<span class="atmosphere-count" class:mine={atmosphereMine}
                >{atmosphereTotal}{atmosphereCapped ? '+' : ''}</span
              >{/if}
          </button>
        {/if}
        {#if hasOpenFullscreen && (hasContent || collectionPieceCount > 0 || isFollowLink)}
          <button
            class="action-btn"
            aria-label={collectionPieceCount > 0 ? 'Open edition' : 'Reader'}
            onclick={(e) => {
              e.stopPropagation();
              onOpenFullscreen?.();
            }}
          >
            <span class="action-icon"><Icon name="maximize" size={16} /></span><span
              class="action-label">{collectionPieceCount > 0 ? 'Open edition' : 'Reader'}</span
            >
          </button>
        {/if}
        <!-- Inline open — visible when there's space, hidden when narrow.
             Read & Tag live in the overflow menu instead (always). An emailed
             newsletter with no web copy has no URL, so nothing to open. -->
        {#if itemUrl}
          <button
            class="action-btn collapsible"
            onclick={(e) => {
              e.stopPropagation();
              onOpenUrl?.();
            }}
          >
            <span class="action-icon"><Icon name="external-link" size={16} /></span><span
              class="action-label">Open</span
            >
          </button>
        {/if}
        {#if showActionBarIntegrations && hasSaveToSemble}
          <button
            class="action-btn collapsible-always"
            onclick={(e) => {
              e.stopPropagation();
              onSaveToSemble?.();
            }}
          >
            <span class="action-icon"><Icon name="semble" size={16} /></span><span
              class="action-label">Semble</span
            >
          </button>
        {/if}
        {#if showActionBarIntegrations && hasSaveToMargin}
          <button
            class="action-btn collapsible-always"
            onclick={(e) => {
              e.stopPropagation();
              onSaveToMargin?.();
            }}
          >
            <span class="action-icon"><Icon name="margin" size={16} /></span><span
              class="action-label">Margin</span
            >
          </button>
        {/if}
        <!-- Overflow menu: always present — it's the permanent home for Read &
             Tag, plus Open-in-browser (narrow only), integrations, and follow. -->
        <div class="overflow-menu-wrapper">
          <button
            class="action-btn overflow-trigger"
            aria-label="More actions"
            class:tagged={itemTagCount > 0}
            onclick={(e) => {
              e.stopPropagation();
              onOverflowClick?.();
            }}
            bind:this={overflowTriggerRef}
          >
            <span class="action-icon"><Icon name="more-horizontal" size={16} /></span>
          </button>
          {#if overflowMenuOpen}
            <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
            <div class="overflow-backdrop" onclick={() => onCloseOverflow?.()}></div>
            <div class="overflow-menu">
              <button
                class="overflow-menu-item"
                class:tagged={itemTagCount > 0}
                onclick={(e) => {
                  e.stopPropagation();
                  onOverflowTag?.();
                }}
              >
                <Icon name="tag" size={16} />
                <span
                  >Tag{#if itemTagCount > 0}
                    ({itemTagCount}){/if}</span
                >
              </button>
              {#if canRecommend}
                <button
                  class="overflow-menu-item narrow-only"
                  class:on={isRecommended}
                  aria-pressed={isRecommended}
                  title={recommendTitle}
                  onclick={(e) => {
                    // The menu stays open, so the item turning green is the
                    // confirmation the row no longer shows on a narrow card.
                    e.stopPropagation();
                    onToggleRecommend?.();
                  }}
                >
                  <Icon name="thumbs-up" size={16} />
                  <span>{recommendLabel}</span>
                </button>
              {/if}
              {#if itemUrl}
                <button
                  class="overflow-menu-item narrow-only"
                  onclick={(e) => {
                    e.stopPropagation();
                    onOverflowOpenUrl?.();
                  }}
                >
                  <Icon name="external-link" size={16} />
                  <span>Open in browser</span>
                </button>
              {/if}
              {#if showFetchOriginalMenu}
                <!-- Long-body / full-content articles get the fetch action here
                     rather than the prominent end-of-body nudge reserved for
                     short excerpts. Lets the reader force a clean re-extraction. -->
                <button
                  class="overflow-menu-item"
                  disabled={fetchingOriginal}
                  onclick={(e) => {
                    e.stopPropagation();
                    onOverflowFetchOriginal?.();
                  }}
                >
                  <Icon name="file-text" size={16} />
                  <span>{fetchingOriginal ? 'Fetching full article…' : 'Fetch full article'}</span>
                </button>
              {/if}
              {#if showActionBarIntegrations && hasSaveToSemble}
                <button
                  class="overflow-menu-item"
                  onclick={(e) => {
                    e.stopPropagation();
                    onOverflowSemble?.();
                  }}
                >
                  <Icon name="semble" size={16} />
                  <span class="overflow-text"
                    >Save to Semble<small>{PUBLIC_APP_HINTS.semble}</small></span
                  >
                </button>
              {/if}
              {#if showActionBarIntegrations && hasSaveToMargin}
                <button
                  class="overflow-menu-item"
                  onclick={(e) => {
                    e.stopPropagation();
                    onOverflowMargin?.();
                  }}
                >
                  <Icon name="margin" size={16} />
                  <span class="overflow-text"
                    >Save to Margin<small>{PUBLIC_APP_HINTS.margin}</small></span
                  >
                </button>
              {/if}
              {#if canFollowSource}
                <button
                  class="overflow-menu-item"
                  onclick={(e) => {
                    e.stopPropagation();
                    onFollowSource?.();
                  }}
                >
                  <Icon name="plus" size={16} />
                  <span>Add source</span>
                </button>
              {/if}
            </div>
          {/if}
        </div>
        {#if expanded}
          <button
            class="action-btn show-less-btn"
            aria-label="Less"
            onclick={(e) => {
              e.stopPropagation();
              onExpandToggle?.();
            }}
            ><span class="action-icon"><Icon name="chevron-up" size={16} /></span><span
              class="action-label">Less</span
            ></button
          >
        {:else}
          <button
            class="action-btn show-more-btn"
            aria-label="More"
            class:disabled={!canExpand}
            onclick={canExpand
              ? (e) => {
                  e.stopPropagation();
                  onExpandToggle?.();
                }
              : undefined}
            ><span class="action-icon"><Icon name="chevron-down" size={16} /></span><span
              class="action-label">More</span
            ></button
          >
        {/if}
      </div>
    </div>
    {#if expanded}<div
        class="action-bar-sentinel"
        use:overlapShadow={{
          onChange: (v) => {
            actionBarFloating = v;
          },
          root: appScrollElement,
        }}
      ></div>{/if}

    {#if itemTagCount > 0}
      <div class="tag-chips">
        {#each itemTags as tag}
          <span class="tag-chip">{tag}</span>
        {/each}
      </div>
    {/if}
  {/if}
</article>

<style>
  .article-item {
    padding: 0 1rem;
    /* The card is its own query container, so its layout responds to the column
       width it's given (e.g. the /dev/cards width slider) rather than the
       viewport. "card" is named so descendant @container rules can target it
       explicitly past the nested action-bar container. */
    container: card / inline-size;
  }

  .article-item:not(.selected):not(.expanded):hover {
    background-color: var(--color-bg-hover, rgba(0, 0, 0, 0.03));
  }

  .article-item.read:not(.selected):not(.expanded) {
    opacity: 0.6;
  }

  .article-item.read:not(.selected):not(.expanded):hover {
    opacity: 0.8;
  }

  .article-item.highlighted {
    background-color: rgba(96, 165, 250, 0.05);
    border-radius: 8px;
  }

  .article-item:hover {
    background-color: rgba(128, 128, 128, 0.05);
    border-radius: 8px;
    --fade-bg: #f9f9f9;
  }

  .article-item.highlighted:hover {
    background-color: rgba(96, 165, 250, 0.08);
    --fade-bg: #f2f8ff;
  }

  .article-item.highlighted {
    --fade-bg: #f7fbff;
  }

  .article-sticky-header {
    position: relative;
  }

  /* "via @handle" byline pill — sits in the title row's metadata cluster so a
     link post reads as an article with a person attached, not a special card. */
  .via-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.3125rem;
    flex-shrink: 0;
    max-width: 11rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .via-pill:hover {
    color: var(--color-primary);
  }

  .via-avatar {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    object-fit: cover;
    flex-shrink: 0;
    background: var(--color-bg-secondary, #f0f0f0);
  }

  .via-label {
    white-space: nowrap;
  }

  /* The follows version of the byline: several people, no one to open, so it
     reads as meta rather than a control (tapping it opens the card, like the
     rest of the header). Avatars overlap into a small stack. */
  .follows-pill {
    cursor: inherit;
  }

  .follows-pill:hover {
    color: var(--color-text-secondary);
  }

  .follows-avatars {
    display: inline-flex;
    flex-shrink: 0;
  }

  .follows-avatars .via-avatar + .via-avatar {
    margin-left: -5px;
    box-shadow: 0 0 0 1.5px var(--color-bg);
  }

  .via-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* A curated edition reads as an ordinary article row — same favicon, title,
     meta, and action bar — with one quiet marker that it gathers many pieces.
     One Blue + the layers glyph (color never alone) make it the single colour
     event on the row; flat, no bespoke card. Aligns to the title's first line
     so it rides the meta cluster cleanly past the header's baseline. */
  .edition-tag {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    flex-shrink: 0;
    /* Ride the meta row's shared text baseline (like .via-pill) rather than
       centering in the taller title line box — otherwise the pill floats above
       the feed/date text beside it. The wash stays optically centered on the
       text because the padding is symmetric and the glyph matches the cap height. */
    align-self: baseline;
    padding: 0.1rem 0.45rem;
    border-radius: 999px;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    line-height: var(--leading-normal, 1.5);
    color: var(--color-primary, #0066cc);
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    white-space: nowrap;
  }

  /* Pull the layers glyph onto the text baseline so it centers with the label
     inside the pill (svgs have no baseline of their own). */
  .edition-tag :global(.icon) {
    vertical-align: -0.15em;
  }

  /* A read edition mutes with the rest of the row rather than holding its blue. */
  .article-item.read .edition-tag {
    color: var(--color-text-secondary);
    background: var(--color-bg-secondary, rgba(128, 128, 128, 0.1));
  }

  /* Link-post body: the note as prose, then the article as a tappable card. */
  /* The author's note, rendered from Markdown. Block children (paragraphs,
     lists) collapse their outer margins so the note reads as one tight block. */
  .link-post-note {
    font-family: var(--article-font);
    font-size: var(--article-font-size);
    line-height: 1.7;
    color: var(--color-text);
    margin: 0 0 1rem;
    overflow-wrap: break-word;
  }

  .link-post-note :global(> :first-child) {
    margin-top: 0;
  }

  .link-post-note :global(> :last-child) {
    margin-bottom: 0;
  }

  .link-post-note :global(p) {
    margin: 0 0 0.75rem;
  }

  .link-post-note :global(a) {
    color: var(--color-primary, #0066cc);
  }

  .link-post-note :global(ul),
  .link-post-note :global(ol) {
    margin: 0 0 0.75rem;
    padding-left: 1.5rem;
  }

  .link-post-note :global(li) {
    margin: 0.125rem 0;
  }

  /* A Markdown quote inside the note — the article's own words, seeded into the
     editable note when sharing. Matches the standalone .link-post-quote so the
     quote reads the same however it got there: quiet left rule, secondary text,
     subordinate to the commentary around it. */
  .link-post-note :global(blockquote) {
    margin: 0 0 0.75rem;
    padding: 0.125rem 0 0.125rem 1rem;
    border-left: 3px solid var(--color-border, #e5e5e5);
    color: var(--color-text-secondary);
  }

  /* The quote's own paragraphs shouldn't add trailing space inside the rule. */
  .link-post-note :global(blockquote > :last-child) {
    margin-bottom: 0;
  }

  .link-post-note :global(code) {
    font-family: var(--font-mono, monospace);
    font-size: 0.9em;
    background: var(--color-surface-2, #f3f3f3);
    padding: 0.1em 0.3em;
    border-radius: 4px;
  }

  .link-post-note :global(pre) {
    margin: 0 0 0.75rem;
    padding: 0.75rem;
    overflow-x: auto;
    background: var(--color-surface-2, #f3f3f3);
    border-radius: 6px;
  }

  .link-post-note :global(pre code) {
    background: none;
    padding: 0;
  }

  /* The linked article's own context, quoted. A quiet left rule and secondary
     text keep it subordinate to the author's note above — it's the article
     speaking, not the linkblogger. */
  .link-post-quote {
    margin: 0 0 1rem;
    padding: 0.125rem 0 0.125rem 1rem;
    border-left: 3px solid var(--color-border, #e5e5e5);
    font-family: var(--article-font);
    font-size: var(--article-font-size);
    line-height: 1.6;
    color: var(--color-text-secondary);
    overflow-wrap: break-word;
  }

  /* A follows link's sharer and their words, above the card they posted. */
  .follow-said {
    margin-bottom: 0.25rem;
  }

  .follow-said-by {
    margin: 0 0 0.75rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .kept-link-card {
    margin-top: 0.75rem;
  }

  /* The link card a follow posted, the way Bluesky draws one: a bordered box
     with the page's title, blurb and site, thumbnail beside. Flat: it sits in
     the card, it doesn't float over it. The whole box opens the reader. */
  .follow-link-card {
    display: flex;
    align-items: stretch;
    gap: 0.75rem;
    width: 100%;
    padding: 0.75rem;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md, 8px);
    font: inherit;
    text-align: left;
    color: inherit;
    cursor: pointer;
    transition: border-color 0.15s ease;
  }

  .follow-link-card:hover {
    border-color: var(--color-primary);
  }

  .follow-link-card:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .follow-link-card-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .follow-link-card-title {
    font-size: var(--text-base);
    font-weight: var(--weight-medium);
    color: var(--color-text);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .follow-link-card-description {
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .follow-link-card-domain {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .follow-link-card-thumb {
    flex-shrink: 0;
    width: 7rem;
    aspect-ratio: 16 / 10;
    height: auto;
    align-self: center;
    object-fit: cover;
    border-radius: var(--radius-sm, 4px);
    background: var(--color-bg-secondary);
  }

  @container card (max-width: 480px) {
    .follow-link-card-thumb {
      width: 5rem;
    }
  }

  /* The address, as a plain link rather than a card. One Blue, favicon for
     provenance, external-link glyph to signal it opens the article. */
  .link-post-url {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    max-width: 100%;
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    font-size: var(--text-sm);
    color: var(--color-primary, #0066cc);
    cursor: pointer;
    text-align: left;
  }

  .link-post-url:hover .link-post-url-text {
    text-decoration: underline;
  }

  .link-post-url-favicon {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
  }

  .link-post-url-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  /* The Discussion button + in-flow section. The button lives in the action bar;
     tapping reveals a flat section that sits directly above the bar as a genuine
     part of the card (1px dividers top and bottom, no shadow, no radius — flat
     per DESIGN.md). Opening it scrolls the bar to the bottom of the view so the
     article above is pushed up (see the scroll effect in the script). */
  .atmosphere-btn.has-mentions {
    color: var(--color-text);
  }

  /* The count rides the action-bar button: a quiet neutral pill at rest that
     picks up the One Blue on hover, when the panel is open, or when it's yours. */
  .atmosphere-count {
    margin-left: 0.3125rem;
    min-width: 1.125rem;
    padding: 0 0.375rem;
    border-radius: 999px;
    background: var(--color-bg-secondary, #f0f0f0);
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    font-variant-numeric: tabular-nums;
    line-height: var(--leading-normal);
    text-align: center;
    transition:
      color 0.15s ease,
      background-color 0.15s ease;
  }

  .atmosphere-btn:hover .atmosphere-count,
  .atmosphere-btn.active .atmosphere-count,
  .atmosphere-count.mine {
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    color: var(--color-primary);
  }

  .link-post-context {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    margin: 0 0 0.75rem;
    padding-top: 0.625rem;
    border-top: 1px solid var(--color-border, #e8e8e8);
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .context-stat {
    color: var(--color-text-secondary);
  }

  .article-header-row {
    display: flex;
    align-items: flex-start;
    gap: 2px;
  }

  .article-header {
    display: flex;
    /* Baseline, not flex-start: the title is --text-base while the meta
       (Shared by / feed / date) is the smaller --text-sm, so their line boxes
       differ. Aligning baselines puts all the text on one line; flex-start
       would let the smaller meta ride ~4px high. The favicon opts back out
       below (it centers on the title line instead). */
    align-items: baseline;
    gap: 6px;
    flex: 1;
    min-width: 0;
    padding: 0.5rem 0;
    background: none;
    border: none;
    cursor: pointer;
    text-align: left;
    font: inherit;
  }

  /* On desktop the wrapper is transparent: favicon + title flow directly into
     the header flex row. On mobile it becomes a full-width row so the favicon
     rides with the title and the meta wraps to a second line (see media query). */
  .title-line {
    display: contents;
  }

  .favicon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    /* Opt out of the header's baseline alignment and center the 16px favicon
       within the first line of the title instead. The title is a fixed
       --text-base at line-height 1.5, so matching those metrics here makes 1lh
       resolve to that line box — centering stays correct even when the title
       wraps to multiple lines. */
    align-self: flex-start;
    font-size: var(--text-base);
    line-height: var(--leading-normal);
    margin-top: calc((1lh - 16px) / 2);
  }

  /* The title is chrome, not reading content: it shares the header row with the
     fixed-size meta (Shared by / date / feed / read-time, all --text-sm), so it
     stays a fixed UI size rather than tracking the user's article-font choice —
     otherwise a bumped article size desyncs the title from its own meta row.
     Reading customization applies to the body (.article-body / .link-post-*). */
  .article-title {
    flex: 1;
    font-family: var(--font-sans-serif);
    font-size: var(--text-base);
    font-weight: var(--weight-regular);
    color: var(--color-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .article-item.read .article-title {
    color: var(--color-text-secondary);
  }

  .read-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    padding: 2px 10px 2px 4px;
    cursor: pointer;
    flex-shrink: 0;
    line-height: 0;
    margin-top: calc(0.5rem + 3px);
  }

  .read-dot {
    display: block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: transparent;
    border: 1.5px solid var(--color-text-secondary);
    transition:
      background 0.15s ease,
      border-color 0.15s ease;
  }

  .read-toggle:hover .read-dot {
    border-color: var(--color-primary, #0066cc);
    opacity: 0.7;
  }

  .read-toggle.unread .read-dot {
    background: #5b9bd5;
    border-color: #5b9bd5;
  }

  .read-toggle.unread:hover .read-dot {
    opacity: 0.7;
  }

  .article-title-link {
    color: var(--color-primary, #0066cc);
    text-decoration: none;
  }

  /* When a read article is open its title renders as a link (blue), which would
     otherwise override the read-mute. Keep the same muted signal as the collapsed
     row so "already read" stays legible once expanded. */
  .article-item.read .article-title-link {
    color: var(--color-text-secondary);
  }

  .article-title-link:hover {
    text-decoration: underline;
  }

  .article-item.selected .article-title,
  .article-item.expanded .article-title {
    white-space: normal;
    text-overflow: unset;
  }

  .article-date {
    flex-shrink: 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .content-label {
    flex-shrink: 0;
    font-size: var(--text-xs);
    line-height: 1.4;
    padding: 0 0.4rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    color: var(--color-text-secondary);
    white-space: nowrap;
  }

  .content-label.warn {
    color: var(--color-text);
  }

  .label-gate {
    margin: 0.5rem 0 0.75rem;
    padding: 1rem;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .label-gate p {
    margin: 0 0 0.5rem;
  }

  .label-gate-show {
    font: inherit;
    padding: 0.25rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: transparent;
    color: var(--color-primary);
    cursor: pointer;
  }

  .article-read-time {
    flex-shrink: 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .article-read-time :global(.icon) {
    vertical-align: -2px;
    margin-right: 0.15rem;
  }

  .feed-title-link :global(.icon),
  .feed-title-label :global(.icon) {
    margin-right: 0.3rem;
    vertical-align: -0.1em;
    color: var(--color-text-secondary);
  }

  .feed-title-link,
  .feed-title-label {
    flex-shrink: 0;
    max-width: 12rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    text-decoration: none;
  }

  .feed-title-link:hover {
    color: var(--color-primary);
    text-decoration: underline;
  }

  /* A saved search's match: the passage under the title, indented to it, its
     terms in search's lighter highlight yellow (a match, not a mark the reader
     made). Two lines, then it stops. */
  .match-snippet {
    margin: -0.25rem 0 0.5rem;
    /* The read toggle's 10px dot, its 14px of padding and the row's 2px gap. */
    padding-left: 26px;
    font-size: var(--text-sm);
    line-height: var(--leading-relaxed, 1.6);
    color: var(--color-text-secondary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .match-snippet mark {
    background-color: color-mix(in srgb, #f5c518 22%, transparent);
    color: var(--color-text);
    border-radius: 1px;
  }

  .article-item.read .match-snippet {
    opacity: 0.7;
  }

  .article-content {
    padding: 0;
    /* Text cursor: the body is selectable/highlightable, not a single click
       target. Expanding is done via the explicit "More" affordance. */
    cursor: text;
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }

  .article-body-wrapper {
    position: relative;
  }

  .article-body-wrapper.has-fade::after {
    content: '';
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    height: 4em;
    background: linear-gradient(to bottom, transparent, var(--fade-bg, var(--color-bg, #ffffff)));
    pointer-events: none;
  }

  @media (prefers-color-scheme: dark) {
    .article-body-wrapper.has-fade::after {
      background: linear-gradient(to bottom, transparent, var(--fade-bg, var(--color-bg, #1a1a1a)));
    }
  }

  /* Host for a curated edition's pieces. Bare on purpose — CollectionReader owns
     its own typography, and staying off .article-body avoids the prose globals
     bleeding into the card layout. Keeps the collapsed-preview clamp. */
  .collection-host {
    position: relative;
  }

  .collection-host.truncated {
    display: -webkit-box;
    -webkit-line-clamp: 8;
    line-clamp: 8;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .article-body {
    position: relative;
    font-family: var(--article-font);
    font-size: var(--article-font-size);
    line-height: 1.7;
    color: var(--color-text);
    overflow-wrap: break-word;
  }

  /* "Fetch full article" — a quiet inline affordance at the end of a short
     excerpt. Muted secondary text so it recedes; the interaction blue is
     reserved for primary actions. Deepens to full text color on hover. */
  .fetch-original {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.75rem;
    padding: 0;
    background: none;
    border: none;
    color: var(--color-text-secondary);
    font-size: var(--text-md);
    cursor: pointer;
  }

  .fetch-original:hover:not(:disabled) {
    color: var(--color-text);
  }

  .fetch-original:disabled {
    cursor: default;
    opacity: 0.7;
  }

  /* A long body is still loading from IndexedDB and the summary stands in. The
     clamped preview it becomes is 8 lines, so hold that much room: the card
     would otherwise paint short and grow under the reader a moment later. */
  .article-body.truncated.body-pending {
    min-height: calc(8 * 1.7em);
  }

  .article-body.truncated {
    display: -webkit-box;
    -webkit-line-clamp: 8;
    line-clamp: 8;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  /* line-clamp only counts lines in block flow; it can't reach text inside table
     cells. Email newsletters lay out entirely in nested tables, so the clamp
     never bites and the whole issue renders in the preview. Cap the height
     instead — about a masthead image plus a few lines, like an image-led post. */
  .article-body.truncated:has(:global(table)) {
    max-height: 24em;
  }

  .article-body :global(video) {
    max-width: 100%;
    height: auto;
    border-radius: 6px;
    margin: 0.75rem 0;
    cursor: auto;
  }

  .article-body :global(iframe) {
    display: block;
    width: 100%;
    max-width: 100%;
    aspect-ratio: 16 / 9;
    height: auto;
    border: 0;
    border-radius: 6px;
    margin: 0.75rem 0;
    cursor: auto;
  }

  .article-body :global(img),
  .article-body :global(svg) {
    max-width: 100%;
    height: auto;
    border-radius: 4px;
    margin: 0.75rem 0;
  }

  .article-body :global(a) {
    color: var(--color-primary, #0066cc);
  }

  .article-body :global(pre) {
    background: var(--color-bg-secondary, #f3f4f6);
    padding: 0.75rem;
    border-radius: 4px;
    overflow-x: auto;
    font-size: var(--text-sm);
  }

  .article-body :global(table) {
    display: block;
    max-width: 100%;
    overflow-x: auto;
  }

  /* Native MathML. Display equations get their own line and scroll rather than
     forcing the column wider; inline math just rides along with the text. */
  .article-body :global(math[display='block']) {
    display: block;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    margin: 0.75rem 0;
    padding-bottom: 0.25rem;
  }

  .article-body :global(math) {
    max-width: 100%;
  }

  .article-body :global(blockquote) {
    border-left: 3px solid var(--color-border);
    margin: 0.75rem 0;
    padding-left: 1rem;
    color: var(--color-text-secondary);
  }

  .article-body :global(p) {
    margin: 0.75rem 0;
  }

  /* Zero the leading/trailing margin of WHATEVER element starts/ends the body,
     not just <p>. The truncated (selected) body is a BFC (flow-root via
     line-clamp) so a first child's top margin is contained; the expanded body is
     plain block, where that same margin collapses out and up. If the first child
     is an <h2>/<figure>/<ul>/<blockquote> with a top margin, that mismatch makes
     the text jump on expand. Forcing the edge margins to 0 keeps the top stable.
     The read-progress highlight is injected into the body-wrapper, not the body,
     so it never displaces these first/last content children. */
  .article-body :global(> :first-child) {
    margin-top: 0;
  }

  .article-body :global(> :last-child) {
    margin-bottom: 0;
  }

  .article-body :global(ul),
  .article-body :global(ol) {
    margin: 0.75rem 0;
    padding-left: 1.5rem;
    list-style-position: outside;
  }

  .article-body :global(li ul),
  .article-body :global(li ol) {
    padding-left: 1.5rem;
  }

  .article-body :global(li) {
    margin: 0.25rem 0;
  }

  .article-body :global(mark.highlight) {
    background-color: color-mix(in srgb, #f5c518 25%, transparent);
    border-radius: 1px;
    cursor: pointer;
    transition: background-color 0.2s ease;
  }

  .article-body :global(mark.highlight:hover) {
    background-color: color-mix(in srgb, #f5c518 40%, transparent);
  }

  /* Leaflet footnote styling is shared by every surface that renders leaflet
     content, so it lives in app.css rather than here. The card's tighter
     rhythm for the trailing list is the one local override. */
  .article-body :global(section.footnotes) {
    margin-top: 1.5rem;
    padding-top: 0.75rem;
  }

  .connect-previous-slot {
    margin: 1.5rem 0 1rem;
  }

  .article-actions-container {
    display: flex;
    flex-direction: column;
    container-type: inline-size;
    padding: 0.125rem 0 0.25rem;
  }

  /* Inline style: flat row integrated into card bottom */
  .article-actions {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    gap: 0.75rem;
    padding: 0.25rem 0;
  }

  /* Mute controls for non-highlighted articles in expanded view (desktop only) */
  @media (--shell-framed) {
    .article-item.open:not(.expanded) .article-actions {
      opacity: 0.3;
    }

    .article-item.open:not(.expanded).highlighted .article-actions,
    .article-item.open:not(.expanded):hover .article-actions {
      opacity: 1;
    }
  }

  /* Expanded: the bar stays pinned to the bottom of the viewport while the card
     bottom is still below the fold. It keeps its normal full-width layout in
     every state — no pill morph.

     The footer band is painted by ::before so it can bleed edge-to-edge (past
     the card's 1rem padding) without changing the bar's box or its
     container-query width. `isolation` makes that band paint above the article
     scrolling beneath the sticky bar, but behind the controls. */
  .article-item.expanded .article-actions-container {
    /* Gap between the floating bar and the viewport bottom, so the bar reads as a
       rounded card edge that floats above the page rather than sitting flush. The
       ::after mask is extended down by the same amount to fill the gap with page
       background (mobile folds the safe-area inset into it). */
    --float-below: 0.5rem;
    /* Extra lift so the floating bar clears the fixed mobile nav and stacks above
       it. 0 on desktop and while the nav is hidden; set on mobile (see below). */
    --float-lift: 0px;
    position: sticky;
    bottom: calc(var(--float-below) + var(--float-lift));
    padding: 0.375rem 0;
    isolation: isolate;
    transition:
      transform 0.3s ease,
      opacity 0.3s ease,
      bottom 0.3s ease;
  }

  /* Transparent at rest, so the bar inherits the card's own background (incl.
     the hover / highlight tint) and reads as flat — part of the card. While it
     overlaps scrolling content ("floating") the band becomes a contrasting
     edge-to-edge footer with a top hairline + depth shadow, so the article
     clearly scrolls behind the bottom of the card. Both resolve back to flat
     once the card's end is reached. */
  .article-item.expanded .article-actions-container::before {
    content: '';
    position: absolute;
    inset: 0 -1rem;
    z-index: -1;
    background: transparent;
    box-shadow:
      0 -1px 0 rgba(0, 0, 0, 0),
      0 -8px 16px -10px rgba(0, 0, 0, 0);
    transition:
      background-color 0.2s ease,
      box-shadow 0.2s ease;
    pointer-events: none;
  }

  .article-item.expanded .article-actions-container.floating::before {
    background: var(--color-bg-secondary, #f5f5f5);
    /* Round the bottom to match the card's own 8px radius, so the floating bar
       reads as the card's bottom edge rather than a control overlaying it. The
       ::after mask below keeps scrolling content from peeking through the notch
       the rounding leaves in each corner. */
    border-radius: 0 0 8px 8px;
    box-shadow:
      0 -1px 0 var(--color-border, #e0e0e0),
      0 -8px 16px -10px rgba(0, 0, 0, 0.18);
  }

  /* Page-background fill one layer behind the footer band. Where the band's
     rounded corners cut away, this shows through — so the corner notch reveals
     the page the card sits on, not the article scrolling underneath. It lives in
     the same isolated stacking context as the band, so it still paints above the
     scrolling content. */
  .article-item.expanded .article-actions-container.floating::after {
    content: '';
    position: absolute;
    /* Extends past the band's bottom by the gap + the nav's full height, so the
       page fills everything below the bar down to (and past) the viewport edge —
       masking the article text scrolling behind the fixed nav so it can't peek
       through the nav's translucent pills. Uses the constant --bottom-bar-height
       rather than the animating --float-lift on purpose: the bar's `bottom`
       transitions over 0.3s, so a fill that retracted in lockstep would briefly
       expose text mid-animation. A constant (over-)extension always covers. */
    inset: 0 -1rem calc(-1 * (var(--float-below) + var(--bottom-bar-height))) -1rem;
    z-index: -2;
    background: var(--color-bg, #ffffff);
    pointer-events: none;
  }

  @media (prefers-color-scheme: dark) {
    .article-item.expanded .article-actions-container.floating::before {
      background: var(--color-bg-secondary, #2a2a2a);
      box-shadow:
        0 -1px 0 var(--color-border, #333),
        0 -8px 16px -10px rgba(0, 0, 0, 0.6);
    }

    .article-item.expanded .article-actions-container.floating::after {
      background: var(--color-bg, #1a1a1a);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .article-item.expanded .article-actions-container,
    .article-item.expanded .article-actions-container::before {
      transition: none;
    }
  }

  /* Sentinel element for sticky detection */
  .action-bar-sentinel {
    height: 1px;
    margin-top: -1px;
  }

  /* On mobile the floating bar reads as the card's bottom edge. It stays put
     through scrolling — it's the card's own bottom, not a control that hides on
     scroll. It lifts above the fixed MobileBottomBar (which keeps its normal spot
     flush to the viewport edge) by the nav's height, so the two stack instead of
     overlapping; `--mobile-nav-lift` drops back to 0 when the nav hides, letting
     the bar settle to the bottom. Folding the safe-area inset into the float gap
     floats the bar clear of the home indicator when the nav is gone. */
  @media (--shell-mobile) {
    .article-item.expanded .article-actions-container.floating {
      --float-below: calc(0.5rem + env(safe-area-inset-bottom, 0px));
      --float-lift: var(--mobile-nav-lift, 0px);
    }

    /* Tighter floating band on mobile, where screen space is scarce. The
       non-floating bar already reads fine; only the pinned footer needs trimming. */
    .article-item.expanded .article-actions-container.floating {
      padding: 0.125rem 0;
    }

    .article-item.expanded .article-actions-container.floating .article-actions {
      padding: 0;
    }
  }

  .action-btn {
    display: flex;
    align-items: center;
    white-space: nowrap;
    background: none;
    border: none;
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    padding: 0.25rem 0;
    cursor: pointer;
    text-decoration: none;
  }

  .action-btn:hover {
    color: var(--color-primary, #0066cc);
  }

  /* Saved/Shared is a confirmed, positive state — success green (not the warning
     amber it used to borrow), so "I've done the thing" reads at a glance. */
  .action-btn.saved {
    color: var(--color-success, #4caf50);
  }

  .action-btn.saved:hover {
    color: var(--color-success, #4caf50);
  }

  .action-btn.active {
    color: var(--color-primary, #0066cc);
  }

  /* Save and Share open menus (as in the reader): a small caret says so. */
  .action-caret {
    display: flex;
    margin-left: 0.15rem;
    opacity: 0.7;
  }

  /* A split Save: the bar's main action, so it's the one control drawn as a
     button, a bordered pill (flat, per Flat-By-Default), split by a hairline
     into the toggle and the arrow that opens the panel. Saved, the border
     and a faint wash take the success green. Both halves are padded tap
     areas of their own, not glyph-sized like the rest of the row. */
  .save-split {
    display: flex;
    align-items: stretch;
    border: 1px solid var(--color-border, #e0e0e0);
    border-radius: 999px;
  }

  .save-split:has(.saved) {
    border-color: color-mix(in srgb, var(--color-success, #4caf50) 45%, transparent);
    background: color-mix(in srgb, var(--color-success, #4caf50) 8%, transparent);
  }

  .action-btn.save-toggle {
    padding-inline: 0.75rem 0.6rem;
    border-radius: 999px 0 0 999px;
  }

  .action-btn.save-menu-btn {
    position: relative;
    justify-content: center;
    min-width: 2rem;
    padding-inline: 0.45rem 0.6rem;
    border-radius: 0 999px 999px 0;
  }

  .action-btn.save-menu-btn .action-caret {
    margin-left: 0;
  }

  /* The hairline is a line's height, not the (taller, on touch) button's. */
  .action-btn.save-menu-btn::before {
    content: '';
    position: absolute;
    top: 50%;
    inset-inline-start: 0;
    width: 1px;
    height: 1em;
    background: currentColor;
    opacity: 0.25;
    transform: translateY(-50%);
  }

  .action-btn:disabled {
    cursor: default;
    opacity: 0.7;
  }

  .action-btn.show-more-btn,
  .action-btn.show-less-btn {
    color: var(--color-primary, #0066cc);
  }

  .action-btn.tagged {
    color: var(--color-primary, #0066cc);
  }

  .tag-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    padding: 0 0 0.5rem;
  }

  .tag-chip {
    display: inline-flex;
    align-items: center;
    padding: 0.125rem 0.5rem;
    font-size: var(--text-2xs);
    font-weight: var(--weight-medium);
    background: rgba(37, 99, 235, 0.08);
    color: var(--color-primary, #2563eb);
    border-radius: 999px;
  }

  .action-btn.disabled {
    color: var(--color-text-secondary);
    opacity: 0.4;
    cursor: default;
  }

  /* Overflow menu */
  .overflow-menu-wrapper {
    position: relative;
  }

  .overflow-backdrop {
    position: fixed;
    inset: 0;
    z-index: 99;
  }

  .overflow-menu {
    position: absolute;
    bottom: calc(100% + 0.5rem);
    right: 0;
    z-index: 100;
    min-width: 10rem;
    background: var(--color-bg, #fff);
    border: 1px solid var(--color-border, #e5e7eb);
    border-radius: 8px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
    padding: 0.25rem;
    display: flex;
    flex-direction: column;
  }

  .overflow-menu-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    background: none;
    border: none;
    font: inherit;
    font-size: var(--text-md);
    color: var(--color-text);
    cursor: pointer;
    border-radius: 6px;
    white-space: nowrap;
    text-align: left;
  }

  .overflow-menu-item:hover {
    background: var(--color-bg-hover, rgba(0, 0, 0, 0.05));
  }

  .overflow-text {
    display: flex;
    flex-direction: column;
  }

  .overflow-text small {
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .overflow-menu-item.tagged {
    color: var(--color-primary, #0066cc);
  }

  .overflow-menu-item.on {
    color: var(--color-success, #4caf50);
  }

  .overflow-menu-item.on :global(.icon) {
    fill: currentColor;
  }

  @media (prefers-color-scheme: dark) {
    .overflow-menu {
      background: var(--color-bg, #1a1a1a);
      border-color: var(--color-border, #404040);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
    }

    .overflow-menu-item:hover {
      background: var(--color-bg-hover, rgba(255, 255, 255, 0.08));
    }
  }

  @media (prefers-color-scheme: dark) {
    .article-item:not(.selected):not(.expanded):hover {
      background-color: var(--color-bg-hover, rgba(255, 255, 255, 0.05));
    }

    .article-item:hover {
      --fade-bg: #1f1f1f;
    }

    .article-item.highlighted {
      --fade-bg: #1e2125;
    }

    .article-item.highlighted:hover {
      --fade-bg: #20252c;
    }
  }

  .action-icon {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .action-btn.saved .action-icon :global(.icon) {
    fill: currentColor;
  }

  /* The Share toggle borrows the saved-state yellow but stays stroke-only — the
     bookmark fills, the share icon doesn't. */
  .action-btn.share-btn.saved .action-icon :global(.icon) {
    fill: none;
  }

  /* Shared *with commentary*: a small dot on the share icon. The label already
     says "Shared" — this is the quiet second bit, that there are words behind
     it, and it survives the icon-only collapse on narrow cards. */
  .note-dot {
    position: absolute;
    top: -1px;
    right: -2px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
  }

  .action-label {
    margin-left: 0.25rem;
    font-size: var(--text-md);
  }

  /* Always-collapsed items (integrations) — hidden inline, shown in overflow */
  .action-btn.collapsible-always {
    display: none;
  }

  /* Overflow is always present — it's the permanent home for Read & Tag. */
  .overflow-menu-wrapper {
    display: block;
    position: relative;
  }

  /* Open-in-browser duplicates the inline Open button, so it only shows in the
     menu once that inline button has collapsed (narrow). */
  .overflow-menu-item.narrow-only {
    display: none;
  }

  /* Narrow: collapse the inline Open button and Recommend into the overflow
     menu (revealing its Open-in-browser and Recommend items), and drop every
     label but Save's (below) instead of overflowing the row. The labeled set,
     with Recommend and a Discussion count, is ~700px wide, so this kicks in
     at 720px: a phone card, and a narrow desktop column too. */
  @container (max-width: 720px) {
    .action-btn.collapsible,
    .action-btn.recommend-btn {
      display: none;
    }
    .overflow-menu-item.narrow-only {
      display: flex;
    }
    .action-label {
      display: none;
    }
  }

  /* Mobile: [icon] [title] on the first line, then one calm meta line below —
     source · read-time · date. That meta line keeps the same fixed home whether
     the card is collapsed or open (no jumping below the body on expand).
     Keyed off the card's own width (the `card` container) so a narrow column
     gets the mobile layout regardless of viewport. */
  @container card (max-width: 600px) {
    .read-toggle {
      margin-top: calc(0.5rem + 5px);
    }

    .article-header {
      flex-wrap: wrap;
      gap: 0.25rem 0.5rem;
      /* Center the wrapped meta items on the cross axis so the via-pill's avatar
         shares a centerline with the small meta text. The title-line keeps its
         own flex-start alignment internally. */
      align-items: center;
    }

    .title-line {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
      flex-basis: 100%;
      min-width: 0;
      order: 0;
    }

    .article-title {
      flex: 1 1 0;
      min-width: 0;
    }

    /* Collapsed rows show up to two lines of the headline rather than clipping
       to one — more of the title, still a calm scan. */
    .article-item:not(.selected):not(.expanded) .article-title {
      white-space: normal;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .edition-tag {
      order: 1;
      font-size: var(--text-xs);
    }

    .feed-title-link,
    .feed-title-label {
      order: 2;
      flex: 0 1 auto;
      min-width: 0;
      font-size: var(--text-xs);
      max-width: none;
    }

    .article-read-time {
      order: 3;
      display: inline;
      font-size: var(--text-xs);
    }

    .article-read-time::before,
    .article-date::before {
      content: '·';
      margin-right: 0.35rem;
      color: var(--color-text-secondary);
    }

    .article-date {
      order: 4;
      font-size: var(--text-xs);
    }

    /* Labels close the meta line, after the date. */
    .content-label {
      order: 5;
    }

    /* Touch: every action in the bar is a comfortable one-tap target. */
    .article-actions {
      gap: 0.5rem;
    }

    .action-btn {
      min-height: 44px;
      padding-block: 0.25rem;
    }

    /* Narrow cards: no pill. Among icons a drawn button sticks out, so
       Save goes plain: its label is what makes it the lead (see below). */
    .save-split,
    .save-split:has(.saved) {
      border: none;
      background: none;
    }
  }

  /* Narrow (phone-width) row: Save leads. It's the one labeled control, at
     the start, a toggle and an arrow that are each a full tap area; the rest
     are 44px icon buttons grouped at the end, so the row reads as the main
     action and its tools rather than seven evenly spread glyphs. Recommend
     waits in ⋯ (see above). Each control is a flat cell that shades while
     pressed, so a tap visibly lands. The end cells reach into the card's
     padding, which keeps the glyphs on the text's edges. */
  @container (max-width: 720px) {
    .article-actions {
      justify-content: flex-start;
      gap: 0;
    }

    /* 44px cells that give a little on a small phone (360px) before the
       row would overflow; Save never shrinks. */
    .action-btn,
    .overflow-menu-wrapper {
      flex: 0 1 44px;
      min-width: 34px;
    }

    .action-btn {
      justify-content: center;
      min-height: 44px;
      padding: 0 0.375rem;
      border-radius: 10px;
      -webkit-tap-highlight-color: transparent;
    }

    .action-btn.overflow-trigger {
      width: 100%;
    }

    .save-split,
    .save-lead .action-btn,
    .action-btn.save-lead,
    .action-btn.atmosphere-btn {
      flex: none;
    }

    .action-btn:active:not(.disabled) {
      background: rgba(0, 0, 0, 0.06);
    }

    @media (prefers-color-scheme: dark) {
      .action-btn:active:not(.disabled) {
        background: rgba(255, 255, 255, 0.1);
      }
    }

    /* The phone row has no pill at any width it applies to. */
    .save-split,
    .save-split:has(.saved) {
      border: none;
      background: none;
    }

    .action-icon :global(.icon) {
      width: 20px;
      height: 20px;
    }

    .action-caret {
      display: none;
    }

    .save-lead {
      margin-inline: -0.625rem auto;
    }

    .save-lead .action-label {
      display: inline;
      margin-left: 0.375rem;
      font-size: var(--text-lg);
      font-weight: var(--weight-medium);
    }

    .action-btn.save-lead:not(.saved):not(:hover),
    .action-btn.save-toggle:not(.saved):not(:hover) {
      color: var(--color-text);
    }

    .action-btn.save-toggle,
    .action-btn.save-lead {
      min-width: 44px;
      padding-inline: 0.625rem 0.375rem;
    }

    .action-btn.save-toggle {
      border-radius: 10px;
    }

    .action-btn.save-menu-btn {
      min-width: 32px;
      padding: 0;
      border-radius: 10px;
    }

    .action-btn.save-menu-btn::before {
      display: none;
    }

    .save-lead .action-caret {
      display: flex;
      margin-left: 0.25rem;
    }

    .save-lead .action-caret :global(.icon) {
      width: 14px;
      height: 14px;
    }

    .article-actions > :last-child {
      margin-inline-end: -0.75rem;
    }
  }

  /* The smallest phones (320px): Save keeps its two cells but not its word. */
  @container (max-width: 290px) {
    .save-lead .action-label {
      display: none;
    }
  }
</style>
