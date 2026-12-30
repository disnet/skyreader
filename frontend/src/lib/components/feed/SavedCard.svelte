<script lang="ts">
  import { htmlToText } from '$lib/utils/htmlToText';
  import { formatReadTime, formatTimeLeft } from '$lib/utils/readTime';
  import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import { formatRelativeDate } from '$lib/utils/date';
  import { getFaviconUrl } from '$lib/utils/favicon';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { savedCoverUrl } from '$lib/services/api';
  import { useSwipe } from '$lib/hooks/useSwipe.svelte';
  import { feedViewStore, searchHaystack } from '$lib/stores/feedView.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
  import {
    makeSnippet,
    matchesTerms,
    splitHighlights,
    type Snippet,
  } from '$lib/services/savedSearch';
  import { integrationSaveStore } from '$lib/stores/integrationSave.svelte';
  import { linkblogStore } from '$lib/stores/linkblog.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { shareComposerStore } from '$lib/stores/shareComposer.svelte';
  import { shareDraftsStore } from '$lib/stores/shareDrafts.svelte';
  import { recommendsStore, isRecommendable } from '$lib/stores/recommends.svelte';
  import { getExternalArticleLink } from '$lib/utils/linkPost';
  import type { Article } from '$lib/types';
  import type { SearchSnippetSegment } from '$lib/services/api';
  import { db } from '$lib/services/db';
  import { decodeEntities } from '$lib/utils/entities';
  import { extractSembleMetadata, extractMarginMetadata } from '$lib/utils/displayItem';
  import Icon from '$lib/components/Icon.svelte';
  import { PUBLIC_APP_HINTS } from '$lib/constants/publicApps';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import TagMenu from '$lib/components/feed/TagMenu.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { SHELF_KIND_LABEL, isInProgress, progressFraction, shelfKind } from '$lib/utils/shelf';
  import { savedItemLabelKeys } from '$lib/utils/savedPile';
  import ConnectionsBadge from '$lib/components/library/ConnectionsBadge.svelte';
  import LibraryChip from '$lib/components/library/LibraryChip.svelte';
  import WatchBadge from '$lib/components/library/WatchBadge.svelte';
  import { savedWatchesStore } from '$lib/stores/savedWatches.svelte';
  import { resurfaceStore } from '$lib/stores/resurface.svelte';
  import { resurfaceMenuLabel } from '$lib/utils/resurface';
  import SelectCheck from '$lib/components/library/SelectCheck.svelte';
  import { saveForRow } from '$lib/stores/librarySelection.svelte';
  import { savedConnectionsStore } from '$lib/stores/savedConnections.svelte';
  import { isFailedSaveBody } from '$lib/utils/saveAnywhere';
  import { savedFromLabel, savedFromLibraryHref } from '$lib/utils/savedFrom';

  let {
    displayItem,
    selected = false,
    onOpen,
    onArchive,
    onRemove,
    onHover,
    tile = false,
    matchSnippet,
    selecting = false,
    checked = false,
    onToggleSelect,
  }: {
    displayItem: FeedDisplayItem;
    /** Drawn as a card: its picture, or its first words, over the title. */
    tile?: boolean;
    /** A saved search's match: the passage it matched on, matches marked. */
    matchSnippet?: SearchSnippetSegment[];
    selected?: boolean;
    onOpen?: () => void;
    onArchive?: () => void;
    onRemove?: () => void;
    onHover?: () => void;
    /** The Library's select mode: a tap toggles the row (when it's a save) instead of opening it. */
    selecting?: boolean;
    checked?: boolean;
    onToggleSelect?: () => void;
  } = $props();

  function activate() {
    if (selecting) onToggleSelect?.();
    else onOpen?.();
  }

  // The article this save came out of; the Library, filtered to that article,
  // is a click away. Not on the filtered Library itself, where it's every row.
  let savedFrom = $derived(
    displayItem.type === 'saved' && displayItem.item.savedFromUrl && !feedViewStore.savedFromFilter
      ? {
          href: savedFromLibraryHref(displayItem.item.savedFromUrl),
          label: savedFromLabel(displayItem.item),
        }
      : null
  );

  function documentCover(doc: { authorDid: string; coverImageCid?: string }): string | null {
    return doc.coverImageCid
      ? `https://cdn.bsky.app/img/feed_fullsize/plain/${doc.authorDid}/${doc.coverImageCid}@jpeg`
      : null;
  }

  // Normalize data across item types
  let itemKey = $derived(displayItem.key);
  let itemType = $derived(displayItem.type);

  let title = $derived.by(() => {
    if (displayItem.type === 'article')
      return decodeEntities(displayItem.item.title) || displayItem.item.url;
    if (displayItem.type === 'document')
      return decodeEntities(displayItem.item.title) || displayItem.item.recordUri;
    if (displayItem.type === 'saved')
      return decodeEntities(displayItem.item.title) || displayItem.item.url;
    return '';
  });

  let url = $derived.by(() => {
    if (displayItem.type === 'article') return displayItem.item.url;
    if (displayItem.type === 'document')
      return displayItem.item.canonicalUrl || displayItem.item.path || '';
    if (displayItem.type === 'saved') return displayItem.item.url;
    return '';
  });

  let publishedAt = $derived.by(() => {
    if (displayItem.type === 'article') return displayItem.item.publishedAt;
    if (displayItem.type === 'document') return displayItem.item.publishedAt;
    if (displayItem.type === 'saved') return displayItem.item.savedAt;
    return '';
  });

  // Feed info (for articles only)
  let sub = $derived(
    displayItem.type === 'article'
      ? subscriptionsStore.byId.get(displayItem.item.subscriptionId)
      : undefined
  );
  let feedTitle = $derived.by(() => {
    if (displayItem.type === 'article') return sub?.customTitle || sub?.title || '';
    // Documents (standard.site): show publication hostname like a normal feed item
    if (displayItem.type === 'document') {
      const docUrl = displayItem.item.canonicalUrl || displayItem.item.siteUri;
      if (docUrl) {
        try {
          return new URL(docUrl).hostname.replace(/^www\./, '');
        } catch {
          return '';
        }
      }
    }
    return '';
  });

  let faviconUrl = $derived.by(() => {
    if (displayItem.type === 'article') {
      return getFaviconUrl(sub?.siteUrl || sub?.feedUrl || displayItem.item.url);
    }
    if (displayItem.type === 'document' && displayItem.item.siteIcon) {
      return displayItem.item.siteIcon;
    }
    if (displayItem.type === 'document' && displayItem.item.canonicalUrl) {
      return getFaviconUrl(displayItem.item.canonicalUrl);
    }
    if (displayItem.type === 'saved') {
      return getFaviconUrl(displayItem.item.url);
    }
    return url ? getFaviconUrl(url) : '';
  });

  let isArchived = $derived(itemLabelsStore.isArchived(itemKey));
  let tags = $derived(itemLabelsStore.getTagsForItem(itemKey));

  // Saved "light" items carry `content: null` in memory, so when their stored
  // wordCount is missing we pull the body back from IndexedDB to count it rather
  // than falling back to the short RSS `description` (which produced a misleading
  // "1 min"). Only runs for saved items that lack a precomputed wordCount; most
  // self-heal via the store's backfill before this is ever needed.
  let lazyWordCount = $state<number | null>(null);
  // A string, so the list re-deriving (a fresh `displayItem` for the same save)
  // doesn't re-run the lookup below.
  let wordCountRkey = $derived(
    displayItem.type === 'saved' && !displayItem.item.wordCount ? displayItem.item.rkey : null
  );
  $effect(() => {
    const rkey = wordCountRkey;
    if (!rkey) {
      lazyWordCount = null;
      return;
    }
    let cancelled = false;
    (async () => {
      let body = '';
      try {
        body = (await savesStore.getContent(rkey, { fromList: true })) || '';
      } catch {
        // Best effort — leave the count unknown and hide the chip.
      }
      // A link-only save's note isn't the article: no read time to show.
      if (cancelled || isFailedSaveBody(body)) return;
      const text = body.replace(/<[^>]*>/g, '');
      const count = text.split(/\s+/).filter(Boolean).length;
      lazyWordCount = count || null;
    })();
    return () => {
      cancelled = true;
    };
  });

  // Estimate read time from word count (~200 words/min). Returns null — and the
  // chip is hidden — when there's genuinely no text to estimate from, which beats
  // showing a misleading "1 min".
  let readTimeMinutes = $derived.by((): number | null => {
    let wordCount: number | null = null;
    if (displayItem.type === 'article') {
      wordCount = displayItem.item.wordCount ?? null;
      if (wordCount == null) {
        const text = (displayItem.item.content || displayItem.item.summary || '').replace(
          /<[^>]*>/g,
          ''
        );
        wordCount = text.split(/\s+/).filter(Boolean).length || null;
      }
    } else if (displayItem.type === 'document') {
      wordCount = displayItem.item.wordCount ?? null;
      if (wordCount == null) {
        const text = (displayItem.item.textContent || displayItem.item.description || '').replace(
          /<[^>]*>/g,
          ''
        );
        wordCount = text.split(/\s+/).filter(Boolean).length || null;
      }
    } else if (displayItem.type === 'saved') {
      wordCount = displayItem.item.wordCount ?? lazyWordCount;
    }
    if (wordCount == null) return null;
    return Math.max(1, Math.round(wordCount / 200));
  });

  // The preview from the item's own metadata (RSS description / summary).
  let metaSummary = $derived.by(() => {
    let raw = '';
    if (displayItem.type === 'article') raw = displayItem.item.summary || '';
    else if (displayItem.type === 'document')
      raw = displayItem.item.description || displayItem.item.textContent || '';
    else if (displayItem.type === 'saved') raw = displayItem.item.description || '';
    return htmlToText(raw);
  });

  // Lazy fallback: some feeds ship items with no description at all, which left
  // the card blank even when the full body exists. Derive a preview from the
  // body (kept out of memory) — preferring the saved copy's stored full text,
  // then the feed body in IndexedDB. Only runs when there's no metadata summary.
  let lazyBodyExcerpt = $state('');
  $effect(() => {
    // Don't clear eagerly here: this effect re-runs whenever `displayItem` gets
    // a fresh object reference (e.g. hovering a saved item marks it read, which
    // re-derives the list). Synchronously blanking the excerpt and then async-
    // reloading it caused a visible flash. Keep the prior value and only swap in
    // the reloaded text once it resolves — for the same item it's identical.
    if (metaSummary || displayItem.type === 'document') {
      lazyBodyExcerpt = '';
      return;
    }

    // Capture identity up-front, while the union is still narrowed.
    let savedRkey: string | undefined;
    let articleRef: { id?: number; guid: string; subscriptionId: number } | undefined;
    if (displayItem.type === 'saved') {
      savedRkey = displayItem.item.rkey;
    } else {
      const a = displayItem.item;
      savedRkey = a.guid ? savesStore.getByGuid(a.guid)?.rkey : undefined;
      articleRef = { id: a.id, guid: a.guid, subscriptionId: a.subscriptionId };
    }

    let cancelled = false;
    (async () => {
      let body = '';
      try {
        // Prefer the saved copy's stored full text.
        if (savedRkey) body = (await savesStore.getContent(savedRkey, { fromList: true })) || '';
        // Else the feed body in IndexedDB (in-memory article is "light").
        if (!body && articleRef) {
          let row = articleRef.id != null ? await db.articles.get(articleRef.id) : undefined;
          if (!row && articleRef.guid) {
            row = await db.articles
              .where('guid')
              .equals(articleRef.guid)
              .filter((a) => a.subscriptionId === articleRef!.subscriptionId)
              .first();
          }
          body = row?.content || '';
        }
      } catch {
        // Best effort — leave the excerpt empty.
      }
      if (!cancelled) lazyBodyExcerpt = htmlToText(body);
    })();
    return () => {
      cancelled = true;
    };
  });

  let summaryText = $derived.by(() => {
    const text = metaSummary || lazyBodyExcerpt;
    return text.length > 200 ? text.slice(0, 200) + '...' : text;
  });

  let picture = $derived.by((): string | null => {
    if (!tile) return null;
    if (displayItem.type === 'saved') return savedCoverUrl(displayItem.item);
    if (displayItem.type === 'article') return displayItem.item.imageUrl ?? null;
    return documentCover(displayItem.item);
  });
  let brokenPicture = $state<string | null>(null);

  // --- Search presentation ---------------------------------------------------
  // Why an item matched decides what the card shows: a metadata hit highlights
  // the title in place, a body-only hit swaps the preview line for a snippet
  // around the hit. Every `<mark>` below comes from this template, never from
  // the data — extracted bodies are untrusted, so nothing here is `{@html}`.
  let searchTerms = $derived(savedSearchStore.terms);

  let titleParts = $derived(
    searchTerms.length > 0 ? splitHighlights(title, searchTerms) : [{ text: title, mark: false }]
  );

  // Literally the haystack the saved-items pipeline filters on — shared rather
  // than rebuilt, so "matched by metadata" can't mean one thing to the filter
  // and another to the caption explaining the match.
  let metadataMatched = $derived.by(() => {
    if (searchTerms.length === 0) return true;
    return matchesTerms(searchHaystack(displayItem), searchTerms);
  });

  // A body-only hit: pull the stored full text back (same sources the excerpt
  // fallback uses) and cut a window around the first term.
  let searchSnippet = $state<Snippet | null>(null);
  let bodyMatchOnly = $derived(searchTerms.length > 0 && !metadataMatched);

  $effect(() => {
    const terms = searchTerms;
    if (!bodyMatchOnly) {
      searchSnippet = null;
      return;
    }

    let savedRkey: string | undefined;
    let articleRef: { id?: number; guid: string; subscriptionId: number } | undefined;
    if (displayItem.type === 'saved') {
      savedRkey = displayItem.item.rkey;
    } else if (displayItem.type === 'article') {
      const a = displayItem.item;
      savedRkey = a.guid ? savesStore.getByGuid(a.guid)?.rkey : undefined;
      articleRef = { id: a.id, guid: a.guid, subscriptionId: a.subscriptionId };
    } else {
      savedRkey = savesStore.getByGuid(displayItem.item.recordUri)?.rkey;
    }

    let cancelled = false;
    (async () => {
      let body = '';
      try {
        if (savedRkey) body = (await savesStore.getContent(savedRkey, { fromList: true })) || '';
        if (!body && articleRef) {
          let row = articleRef.id != null ? await db.articles.get(articleRef.id) : undefined;
          if (!row && articleRef.guid) {
            row = await db.articles
              .where('guid')
              .equals(articleRef.guid)
              .filter((a) => a.subscriptionId === articleRef!.subscriptionId)
              .first();
          }
          body = row?.content || '';
        }
      } catch {
        // Best effort — fall back to the plain "matches article text" caption.
      }
      if (cancelled) return;
      searchSnippet = body ? makeSnippet(htmlToText(body), terms, tile ? 20 : undefined) : null;
    })();
    return () => {
      cancelled = true;
    };
  });

  // What the save is, in the Shelf's words: a book or a PDF says so (and
  // wears the Shelf's icon for it); anything else is read by where it's from.
  let kind = $derived(displayItem.type === 'saved' ? shelfKind(displayItem.item) : 'article');
  let kindLabel = $derived(kind === 'article' ? '' : SHELF_KIND_LABEL[kind]);

  // Where it's from: the feed or publication, else the saved page's site.
  let source = $derived.by(() => {
    if (displayItem.type === 'saved') return displayItem.item.domain || '';
    return feedTitle;
  });

  let author = $derived.by(() => {
    if (displayItem.type === 'article' || displayItem.type === 'saved') {
      return displayItem.item.author || '';
    }
    return '';
  });

  let popoverOpen = $state(false);

  // By touch, as in the iPhone app: left is Done, right files it.
  const swipe = useSwipe(() =>
    selecting || popoverOpen || tagMenuOpen
      ? {}
      : {
          left: onArchive,
          right: auth.user && shelfSave ? () => shelfStore.openPicker(shelfSave) : undefined,
        }
  );

  let tagMenuOpenLocal = $state(false);
  let tagMenuAnchorRef = $state<HTMLElement | null>(null);
  let tagMenuOpen = $derived(tagMenuOpenLocal || feedViewStore.tagMenuItemKey === itemKey);

  let labelItemType = $derived.by((): 'article' | 'document' | 'saved' => displayItem.type);

  // Sharing to your linkblog, keyed on the item's URL — the same path the feed
  // card and reader use. Discussion counts stay a reader-only concern; the saved
  // list keeps just the share toggle, so the row stays quiet.
  let isShared = $derived(Boolean(url) && linkblogStore.isShared(url));
  let canShare = $derived(Boolean(auth.user) && Boolean(url) && !preferences.linkblogDisabled);

  // The article record to share, built from whichever item type this card shows.
  // A document carries its recordUri as repostUri so a reshare credits the original.
  function buildShareTarget(): { article: Article; repostUri?: string } | null {
    if (!url) return null;
    if (displayItem.type === 'article') return { article: displayItem.item };
    if (displayItem.type === 'saved') {
      const s = displayItem.item;
      return {
        article: {
          subscriptionId: 0,
          guid: s.url,
          url: s.url,
          title: s.title ?? s.url,
          author: s.author ?? undefined,
          summary: s.description ?? undefined,
          imageUrl: s.image ?? undefined,
          publishedAt: s.publishedAt ?? s.savedAt,
          fetchedAt: Date.now(),
        },
      };
    }
    const d = displayItem.item;
    const image = documentCover(d) ?? undefined;
    return {
      article: {
        subscriptionId: 0,
        guid: url,
        url,
        title: d.title || url,
        summary: d.description ?? undefined,
        imageUrl: image,
        publishedAt: d.publishedAt,
        fetchedAt: Date.now(),
      },
      repostUri: d.recordUri,
    };
  }

  let hasShareDraft = $derived(Boolean(url) && shareDraftsStore.hasDraft(url));

  // Sharing from the saved list opens the composer drawer (drafting, quotes,
  // the works — instant is one Post away). Removal stays here as the toggle's
  // shared-state action.
  function toggleShare() {
    if (isShared) {
      void linkblogStore.unshare(url);
      return;
    }
    const t = buildShareTarget();
    if (!t) return;
    shareComposerStore.open({
      article: t.article,
      repostUri: t.repostUri,
      itemKey,
      mode: 'create',
    });
  }

  // Recommend: the one-tap public "worth reading". For a link post it's the
  // external article; a standard.site document (not a link post) also carries
  // its record, so the recommend reaches its author.
  let linkPostUrl = $derived(
    displayItem.type === 'document' ? getExternalArticleLink(displayItem.item) : undefined
  );
  let recommendUrl = $derived(linkPostUrl ?? url);
  let canRecommend = $derived(Boolean(auth.user) && isRecommendable(recommendUrl));
  let isRecommended = $derived(recommendsStore.isRecommended(recommendUrl));
  function toggleRecommend() {
    if (!isRecommendable(recommendUrl)) return;
    void recommendsStore.toggle({
      url: recommendUrl,
      title,
      documentUri:
        displayItem.type === 'document' &&
        !linkPostUrl &&
        displayItem.item.recordUri.includes('/site.standard.document/')
          ? displayItem.item.recordUri
          : undefined,
    });
  }

  // The save behind this row, for the Shelf actions (a feed article or document
  // row is saved under its guid / record uri or its url).
  let shelfSave = $derived(saveForRow(displayItem));
  // How far in, once it's started and until it's read through: the rule behind
  // Continue reading, so a row and that lane agree.
  let progress = $derived.by((): number | null => {
    const keys = shelfSave ? [...savedItemLabelKeys(shelfSave), itemKey] : [itemKey];
    const fraction = progressFraction(itemLabelsStore.getReadActivity(keys)?.progress);
    return isInProgress(fraction) ? fraction : null;
  });
  let newConnections = $derived(shelfSave ? savedConnectionsStore.unseen(shelfSave.rkey) : 0);
  let watchUpdates = $derived(shelfSave ? savedWatchesStore.unseen(shelfSave.rkey) : 0);
  let watching = $derived(shelfSave ? savedWatchesStore.isWatched(shelfSave.rkey) : false);
  let comesBack = $derived(shelfSave ? resurfaceStore.get(shelfSave) : null);

  let popoverMenuItems = $derived.by(() => {
    const items: {
      label: string;
      hint?: string;
      icon?: string;
      variant?: 'default' | 'danger';
      active?: boolean;
      onclick: () => void;
      section?: string;
    }[] = [
      // Done takes it out of the Queue, and only that: it's on the Shelf either way.
      {
        label: isArchived ? 'Put back in the Queue' : 'Done',
        icon: isArchived ? 'inbox-up' : 'check',
        onclick: () => {
          onArchive?.();
        },
      },
    ];
    if (shelfSave) {
      const save = shelfSave;
      if (auth.user) {
        items.push({
          label: 'Add to collection',
          icon: 'folder-plus',
          onclick: () => shelfStore.openPicker(save),
        });
      }
      if (auth.user && save.url) {
        items.push({
          label: watching ? 'Stop watching' : 'Watch for updates',
          icon: 'bell',
          active: watching,
          onclick: () => void savedWatchesStore.setWatching([save.rkey], !watching),
        });
      }
      items.push({
        label: resurfaceMenuLabel(comesBack, Date.now()),
        icon: 'clock',
        active: Boolean(comesBack),
        onclick: () => resurfaceStore.openFor(save),
      });
    }
    items.push({
      label: 'Tag',
      icon: 'tag',
      onclick: () => {
        tagMenuOpenLocal = true;
      },
    });
    if (canShare) {
      items.push({
        label: isShared
          ? 'Remove from linkblog'
          : hasShareDraft
            ? 'Resume share draft'
            : 'Share to your linkblog',
        icon: 'share',
        active: isShared,
        onclick: () => {
          void toggleShare();
        },
      });
    }
    if (canRecommend) {
      items.push({
        label: isRecommended ? 'Take back recommend' : 'Recommend publicly',
        icon: 'thumbs-up',
        active: isRecommended,
        onclick: toggleRecommend,
      });
    }
    if (auth.user) {
      items.push({
        label: 'Save to Semble',
        hint: PUBLIC_APP_HINTS.semble,
        icon: 'semble',
        onclick: () =>
          integrationSaveStore.openPicker('semble', extractSembleMetadata(displayItem)),
      });
      items.push({
        label: 'Save to Margin',
        hint: PUBLIC_APP_HINTS.margin,
        icon: 'margin',
        onclick: () =>
          integrationSaveStore.openPicker('margin', extractMarginMetadata(displayItem)),
      });
    }
    if (displayItem.type === 'saved') {
      const rkey = displayItem.item.rkey;
      items.push({
        label: 'Edit details',
        icon: 'edit',
        onclick: () => savesStore.openEditor(rkey),
      });
    }
    if (onRemove) {
      items.push({
        label: 'Delete',
        icon: 'trash',
        variant: 'danger',
        onclick: () => {
          onRemove();
        },
      });
    }
    return items;
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
<article
  data-lies={itemKey}
  class="bookmark-card"
  class:tile
  class:selected
  class:checked={selecting && checked}
  class:unselectable={selecting && !shelfSave}
  class:menu-open={popoverOpen}
  role="button"
  tabindex="0"
  aria-pressed={selecting && shelfSave ? checked : undefined}
  onmouseenter={() => onHover?.()}
  onkeydown={(e) => {
    if (e.key === 'Enter') activate();
  }}
  use:swipe.row
>
  {#if swipe.offset !== 0}
    <span
      class="swipe"
      class:left={swipe.offset < 0}
      class:ready={swipe.ready}
      style:width="{Math.abs(swipe.offset)}px"
    >
      <Icon name={swipe.offset > 0 ? 'folder-plus' : isArchived ? 'inbox-up' : 'check'} size={18} />
      {swipe.offset > 0 ? 'Collection' : isArchived ? 'Back in Queue' : 'Done'}
    </span>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="swipe-track"
    class:snapping={swipe.settling}
    style:transform={swipe.offset ? `translateX(${swipe.offset}px)` : undefined}
  >
    <div class="bookmark-inner">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="bookmark-content"
        onclick={() => {
          if (popoverOpen) {
            popoverOpen = false;
            return;
          }
          activate();
        }}
      >
        {#if tile}
          <div class="top" aria-hidden="true">
            {#if picture && picture !== brokenPicture}
              <img src={picture} alt="" loading="lazy" onerror={() => (brokenPicture = picture)} />
            {:else}
              <p>{summaryText}</p>
            {/if}
          </div>
        {/if}
        <span class="row-icon" class:choosing={selecting} aria-hidden="true">
          {#if selecting && shelfSave}
            <SelectCheck {checked} />
          {:else if kindLabel}
            <Icon name="book-open" size={16} />
          {:else if faviconUrl}
            <img src={faviconUrl} alt="" class="favicon" />
          {:else}
            <Icon name={itemType === 'document' ? 'standard-site' : 'file-text'} size={16} />
          {/if}
        </span>
        <div class="row-text">
          <h3 class="bookmark-title">
            {#each titleParts as part}{#if part.mark}<mark>{part.text}</mark
                >{:else}{part.text}{/if}{/each}
          </h3>
          {#if matchSnippet?.length}
            <p class="bookmark-summary">
              {#each matchSnippet as seg, i (i)}{#if seg.match}<mark>{seg.text}</mark
                  >{:else}{seg.text}{/if}{/each}
            </p>
          {:else if bodyMatchOnly && searchSnippet}
            <p class="bookmark-summary">
              {searchSnippet.truncatedStart ? '…' : ''}{searchSnippet.before}<mark
                >{searchSnippet.match}</mark
              >{searchSnippet.after}{searchSnippet.truncatedEnd ? '…' : ''}
            </p>
          {:else if bodyMatchOnly}
            <p class="bookmark-summary match-caption">Matches article text</p>
          {:else if summaryText && !tile}
            <p class="bookmark-summary">{summaryText}</p>
          {/if}
          <div class="bookmark-meta">
            <span class="meta-main">
              {#if faviconUrl && tile}<img src={faviconUrl} alt="" class="favicon meta-icon" />{/if}
              {#if kindLabel}<span class="meta-kind">{kindLabel}</span>{/if}
              {#if source}<span class="meta-source">{source}</span>{/if}
              {#if author && author !== source && !(tile && source)}<span class="meta-author"
                  >{author}</span
                >{/if}
              {#if progress !== null}
                <span class="meta-progress">
                  <span class="spine" aria-hidden="true">
                    <span class="spine-fill" style="width: {Math.round(progress * 100)}%"></span>
                  </span>
                  {readTimeMinutes
                    ? formatTimeLeft(readTimeMinutes, progress)
                    : `${Math.round(progress * 100)}% read`}
                </span>
              {:else if readTimeMinutes}
                <span class="meta-read-time">
                  <Icon name="clock" size={12} />
                  {formatReadTime(readTimeMinutes)}
                </span>
              {/if}
            </span>
            <span class="meta-date">{formatRelativeDate(publishedAt)}</span>
            {#if savedFrom && !selecting}
              <a
                class="meta-from"
                href={savedFrom.href}
                title="Everything you saved from this article"
                onclick={(e) => e.stopPropagation()}
                onkeydown={(e) => e.stopPropagation()}>From {savedFrom.label}</a
              >
            {/if}
            {#if newConnections > 0}
              <ConnectionsBadge count={newConnections} />
            {/if}
            {#if watchUpdates > 0}
              <WatchBadge count={watchUpdates} />
            {/if}
            {#if comesBack}
              <span class="comes-back">
                <LibraryChip label={resurfaceMenuLabel(comesBack, Date.now())} />
              </span>
            {/if}
            {#each tags as tag}
              <span class="tag-chip">{tag}</span>
            {/each}
          </div>
        </div>
      </div>

      <div class="card-actions" bind:this={tagMenuAnchorRef}>
        {#if !selecting}
          <PopoverMenu items={popoverMenuItems} bind:open={popoverOpen} />
        {/if}
      </div>
    </div>
  </div>

  {#if progress !== null && tile}
    <span class="foot-line" aria-hidden="true" style:--read={progress}></span>
  {/if}

  {#if tagMenuOpen}
    <TagMenu
      {itemKey}
      itemType={labelItemType}
      anchorEl={tagMenuAnchorRef}
      onClose={() => {
        tagMenuOpenLocal = false;
        feedViewStore.closeTagMenu();
      }}
    />
  {/if}
</article>

<style>
  .bookmark-card {
    position: relative;
    cursor: pointer;
    border-radius: 8px;
    overflow: hidden;
    transition: background-color 0.15s;
  }

  /* The card's width whatever's in it: sized to its content, one long unbreakable
     title (a bare URL) would take the ⋯ trigger, and its menu, off the screen. */
  .swipe-track {
    display: flex;
  }

  .swipe-track.snapping {
    transition: transform 0.2s ease-out;
  }

  .bookmark-inner {
    position: relative;
    padding: 0.75rem 1rem;
    flex: 0 0 100%;
    min-width: 0;
  }

  /* What letting go would do, in the room the swipe opens. */
  .swipe {
    position: absolute;
    inset: 0 auto 0 0;
    display: flex;
    align-items: center;
    gap: 0.375rem;
    box-sizing: border-box;
    padding: 0 1rem;
    overflow: hidden;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    white-space: nowrap;
  }

  .swipe.left {
    inset: 0 0 0 auto;
    flex-direction: row-reverse;
  }

  .swipe.ready {
    color: var(--color-primary);
    font-weight: var(--weight-medium);
  }

  .bookmark-card.menu-open {
    z-index: 10;
    overflow: visible;
  }

  .bookmark-card.selected {
    background-color: var(--color-bg-hover, rgba(0, 0, 0, 0.03));
  }

  .bookmark-card.checked {
    background-color: var(--color-sidebar-active);
  }

  /* A row with no save behind it can't go in a collection. */
  .bookmark-card.unselectable {
    opacity: 0.5;
    cursor: default;
  }

  /* The Shelf list row's anatomy (shelf/ShelfItem.svelte): an icon beside the
     title, the text in one column next to it. */
  .row-icon {
    display: inline-flex;
    flex-shrink: 0;
    margin-top: 0.1875rem;
    color: var(--color-text-secondary);
  }

  .row-text {
    flex: 1;
    min-width: 0;
  }

  .favicon {
    width: 16px;
    height: 16px;
    border-radius: 3px;
  }

  .bookmark-content {
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    flex: 1;
    min-width: 0;
  }

  .bookmark-title {
    font-size: var(--text-lg);
    font-weight: var(--weight-medium);
    color: var(--color-text);
    margin: 0;
    padding-right: 2rem;
    line-height: var(--leading-snug);
    /* A URL standing in for a title has no break points. */
    overflow-wrap: anywhere;
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  .bookmark-summary {
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    margin: 0.25rem 0 0;
    line-height: var(--leading-normal);
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  /* Search hits: a quiet tint, not a highlighter — the text stays the product. */
  .bookmark-title mark,
  .bookmark-summary mark {
    background: rgba(0, 102, 204, 0.12);
    color: inherit;
    border-radius: 3px;
    padding: 0 0.1em;
  }

  .match-caption {
    font-style: italic;
    opacity: 0.8;
  }

  .bookmark-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 0.75rem;
    row-gap: 0.125rem;
    margin-top: 0.25rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .meta-main {
    display: contents;
  }

  .meta-kind,
  .meta-source {
    font-weight: var(--weight-medium);
  }

  .meta-from {
    max-width: 18rem;
    overflow: hidden;
    color: inherit;
    text-decoration: underline;
    text-decoration-color: var(--color-border);
    text-overflow: ellipsis;
    text-underline-offset: 2px;
    white-space: nowrap;
  }

  .meta-from:hover {
    color: var(--color-primary);
    text-decoration-color: currentColor;
  }

  .meta-read-time {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
  }

  /* Partway through: Home's spine, small enough to sit in the line. */
  .meta-progress {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
  }

  .spine {
    width: 2rem;
    height: 3px;
    border-radius: 999px;
    background: var(--color-border);
    overflow: hidden;
  }

  .spine-fill {
    display: block;
    height: 100%;
    background: var(--color-primary);
  }

  .tag-chip {
    display: inline-flex;
    align-items: center;
    padding: 0.0625rem 0.375rem;
    font-size: var(--text-2xs);
    font-weight: var(--weight-medium);
    background: rgba(0, 102, 204, 0.08);
    color: var(--color-primary);
    border-radius: 999px;
  }

  .card-actions {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  /* --- A card on the ground: the picture, or the first words, then the title --- */
  .tile {
    height: 17rem;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  .bookmark-card.tile.selected {
    background: var(--color-bg);
    outline: 2px solid color-mix(in srgb, var(--color-primary) 55%, transparent);
  }

  .bookmark-card.tile.checked {
    outline: 2px solid var(--color-primary);
  }

  .tile .swipe-track,
  .tile .bookmark-inner,
  .tile .bookmark-content {
    height: 100%;
  }

  .tile .bookmark-inner {
    padding: 0;
  }

  .tile .bookmark-content {
    flex-direction: column;
    gap: 0;
  }

  .top {
    flex: 1;
    align-self: stretch;
    min-height: 0;
    overflow: hidden;
    /* The card stops clipping while its menu is open. */
    border-radius: 14px 14px 0 0;
    mask-image: linear-gradient(#000 60%, transparent);
  }

  .top img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .top p {
    margin: 0;
    padding: 1rem 2.5rem 0 1rem;
    font-family: var(--article-font);
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    overflow-wrap: anywhere;
  }

  .tile .row-text {
    flex: none;
    width: 100%;
    box-sizing: border-box;
    padding: 0.5rem 1rem 0.875rem;
  }

  .tile .bookmark-title {
    padding-right: 0;
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }

  .tile .bookmark-meta {
    column-gap: 0.5rem;
    max-height: 2.75rem;
    overflow: hidden;
  }

  .tile .row-icon {
    display: none;
  }

  /* A line of its own, so a long one doesn't push the rest off the card. */
  .tile .meta-source {
    flex: 0 0 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .comes-back {
    display: inline-flex;
  }

  /* A phone's cards only. */
  .meta-icon,
  .foot-line {
    display: none;
  }

  .tile .meta-from {
    flex: 0 0 100%;
    max-width: 100%;
  }

  /* The day it comes back shows too, on a line more. */
  .tile .bookmark-meta:has(.meta-from, .comes-back) {
    max-height: 6.875rem;
  }

  /* Where the menu was. */
  .tile .row-icon.choosing {
    position: absolute;
    top: 0.75rem;
    right: 0.75rem;
    display: inline-flex;
  }

  /* A phone's are a row each, as in the iPhone app: the title over where it's from and
     how long it takes, the picture beside them, and how far through along the foot. */
  @media (--shell-mobile) {
    .tile {
      height: auto;
    }

    .tile .bookmark-content {
      flex-direction: row-reverse;
      gap: 0.875rem;
      padding: 0.875rem 1rem;
      box-sizing: border-box;
    }

    .top {
      flex: none;
      align-self: flex-start;
      width: 76px;
      height: 76px;
      border-radius: 14px;
      mask-image: none;
    }

    .top:has(p) {
      display: none;
    }

    .tile .row-text {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 0.625rem;
      padding: 0;
    }

    .tile .bookmark-title {
      font-size: var(--text-lg);
    }

    .tile .bookmark-summary {
      margin-top: -0.375rem;
    }

    /* The card grows with it, so all of it shows. The ⋯ stands at its end. */
    .tile .bookmark-meta,
    .tile .bookmark-meta:has(.meta-from, .comes-back) {
      max-height: none;
      margin-top: 0;
      padding-right: 2rem;
      min-height: 1.5rem;
      font-size: var(--text-sm);
    }

    .meta-icon {
      display: block;
      width: 18px;
      height: 18px;
      border-radius: 4px;
    }

    .tile .meta-source {
      flex: 0 1 auto;
      min-width: 0;
      font-weight: inherit;
    }

    /* One line: a long source is cut short before the time is. */
    .tile .meta-main {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-width: 0;
      max-width: 100%;
      white-space: nowrap;
    }

    .tile .meta-main > :not(.meta-source) {
      flex: none;
    }

    .tile
      :is(.meta-kind, .meta-source)
      ~ :is(.meta-source, .meta-read-time, .meta-progress)::before {
      content: '·';
      margin-right: 0.5rem;
    }

    .tile .meta-kind {
      font-weight: inherit;
    }

    /* The heading above says the day, and the foot how far. */
    .tile :is(.meta-date, .spine, .meta-read-time :global(svg)) {
      display: none;
    }

    .tile .meta-read-time,
    .tile .meta-progress {
      gap: 0;
    }

    .foot-line {
      --corner: 14px;
      display: block;
      position: absolute;
      inset: auto 0 0;
      height: 4px;
      border-radius: 0 0 14px 14px;
      background: linear-gradient(var(--color-primary) 0 0) no-repeat 0 0 /
        calc(var(--corner) + (100% - 2 * var(--corner)) * var(--read)) 100% var(--color-border);
      clip-path: inset(-20px 0 0 0 round 14px);
    }

    .tile .card-actions {
      top: auto;
      right: 0.5rem;
      bottom: 0.625rem;
    }

    /* Beside the picture. */
    .tile .bookmark-content:has(.top img) + .card-actions {
      right: calc(76px + 1.375rem);
    }
  }

  .tile .card-actions {
    border-radius: 8px;
    background: var(--color-bg);
  }

  @media (hover: hover) {
    .tile:not(:hover, :focus-within, .menu-open, .selected) .card-actions {
      opacity: 0;
    }
  }

  @media (prefers-color-scheme: dark) {
    .bookmark-card:not(:where(.tile)):hover {
      background-color: var(--color-bg-hover, rgba(255, 255, 255, 0.05));
    }

    .bookmark-card.checked {
      background-color: var(--color-sidebar-active);
    }

    /* The light tint composites to near-black over the dark background, which
       hides the one thing explaining why a result is in the list. Re-tint with
       the dark-scheme blue, the same way --color-sidebar-active flips. */
    .bookmark-title mark,
    .bookmark-summary mark {
      background: rgba(77, 166, 255, 0.22);
    }
  }
</style>
