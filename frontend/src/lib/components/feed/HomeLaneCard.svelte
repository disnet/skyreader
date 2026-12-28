<script lang="ts">
  // A single compact tile in a Home lane. Presentational: HomePage computes the
  // view-model (title, source, read-time / time-left, progress) so this stays a
  // thin, fast render reused across every lane. Restrained on purpose — a small
  // thumbnail and text, not a magazine cover — per the Reading Room design system.
  import Icon from '$lib/components/Icon.svelte';
  import { laneOpening } from '$lib/components/feed/homeLane';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';

  interface Props {
    /** The reader item it opens, for the page to grow from it (utils/pageGrow.ts). */
    pieceKey?: string;
    title: string;
    domain: string | null;
    image: string | null;
    faviconUrl: string;
    /** "6 min left" for in-progress, "8 min read" otherwise, or null when unknown. */
    metaLabel: string | null;
    /** 0–1 reading progress; renders the spine bar when present (Continue reading). */
    progress: number | null;
    /** Read marker (room lanes): quiet check by the meta line, title dimmed. */
    read?: boolean;
    /** Its first words: a phone's tile shows them when there's no picture. */
    opening?: string;
    /** The save it is, whose text says the first words when nothing else does. */
    rkey?: string;
    onOpen?: () => void;
    onHover?: () => void;
  }

  let {
    pieceKey,
    title,
    domain,
    image,
    faviconUrl,
    metaLabel,
    progress,
    read = false,
    opening,
    rkey,
    onOpen,
    onHover,
  }: Props = $props();

  // Compact density switches the tile to a text-only square (see styles below); the
  // thumbnail is dropped and the shape/size come from the .home-body density vars.
  let density = $derived(preferences.cardDensity);

  // A cover image that 404s would otherwise leave a broken-image box; fall back to
  // the favicon tile on error.
  let imageFailed = $state(false);
  let faviconFailed = $state(false);
  let showCover = $derived(Boolean(image) && !imageFailed);
  let showFavicon = $derived(Boolean(faviconUrl) && !faviconFailed);

  // The Queue's tiles do the same (SavedCard).
  let ownWords = $state<string | undefined>();
  let wantsWords = $derived(newDesign.active && !showCover && !opening);
  $effect(() => {
    if (!wantsWords || !rkey) return;
    let left = false;
    void savesStore
      .getContent(rkey, { fromList: true })
      .then((body) => {
        if (!left) ownWords = laneOpening(body, title);
      })
      .catch(() => {});
    return () => (left = true);
  });
  let words = $derived(opening ?? ownWords);

  let progressPct = $derived(
    progress == null ? null : Math.max(2, Math.min(100, Math.round(progress * 100)))
  );
</script>

<button
  class="lane-card"
  class:read
  data-density={density}
  data-lies={pieceKey}
  onclick={() => onOpen?.()}
  onmouseenter={() => onHover?.()}
>
  <span class="thumb" class:has-cover={showCover} class:has-opening={!showCover && words}>
    {#if showCover}
      <img src={image} alt="" loading="lazy" onerror={() => (imageFailed = true)} />
    {:else if showFavicon}
      <img
        class="favicon"
        src={faviconUrl}
        alt=""
        loading="lazy"
        onerror={() => (faviconFailed = true)}
      />
    {:else}
      <Icon name="file-text" size={18} />
    {/if}
  </span>

  {#if !showCover && words}
    <span class="opening" aria-hidden="true">{words}</span>
  {/if}

  <span class="body">
    <span class="title">
      {#if read}<span class="read-check"><Icon name="check" size={14} /></span>{/if}{title}
    </span>
    <span class="meta">
      {#if domain}<span class="domain">{domain}</span>{/if}
      {#if domain && metaLabel}<span class="dot" aria-hidden="true">·</span>{/if}
      {#if metaLabel}<span class="read-time">{metaLabel}</span>{/if}
    </span>
  </span>

  {#if progressPct !== null}
    <span class="progress" aria-hidden="true">
      <span class="progress-fill" style="width: {progressPct}%"></span>
    </span>
  {/if}
</button>

<style>
  .lane-card {
    position: relative;
    display: flex;
    align-items: flex-start;
    /* Density-driven metrics inherit from .home-body[data-density]; the fallbacks
       are the "cozy" defaults so the tile still renders standalone (e.g. /dev). */
    gap: var(--lane-gap, 0.75rem);
    width: var(--lane-card-w, 16.5rem);
    /* Hold the set width so the track scrolls instead of squeezing tiles. */
    flex-shrink: 0;
    padding: var(--lane-pad-t, 0.75rem) var(--lane-pad-x, 0.875rem) var(--lane-pad-b, 0.875rem);
    background: none;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    cursor: pointer;
    text-align: left;
    font: inherit;
    color: var(--color-text);
    scroll-snap-align: start;
    transition:
      background-color 0.15s ease,
      border-color 0.15s ease;
  }

  @media (hover: hover) {
    .lane-card:hover {
      background-color: var(--color-bg-hover, rgba(0, 0, 0, 0.025));
      border-color: var(--color-text-secondary);
    }
  }

  .lane-card:focus-visible {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px rgba(0, 102, 204, 0.15);
  }

  .thumb {
    flex-shrink: 0;
    width: var(--lane-thumb, 3.25rem);
    height: var(--lane-thumb, 3.25rem);
    border-radius: 8px;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-bg-secondary, #f5f5f5);
    color: var(--color-text-secondary);
  }

  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  /* Favicon fallback sits small and centered rather than filling the tile. */
  .thumb .favicon {
    width: 22px;
    height: 22px;
    border-radius: 4px;
    object-fit: contain;
  }

  .opening {
    display: none;
  }

  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .title {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
    color: var(--color-text);
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  .meta {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
    min-width: 0;
  }

  .domain {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .dot {
    opacity: 0.55;
    flex-shrink: 0;
  }

  .read-time {
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* Read marker: a check leading the title, with the title stepped back so
     unread tiles carry the visual weight of the lane. Inline-flex inside the
     clamped title so the icon rides the first line's baseline. */
  .read-check {
    display: inline-flex;
    vertical-align: -0.125em;
    margin-right: 0.3rem;
    color: var(--color-primary);
  }

  .lane-card.read .title {
    color: var(--color-text-secondary);
  }

  /* Reading-progress spine along the bottom edge — only on Continue reading.
     Insets track the card's horizontal padding so the bar stays flush at any density. */
  .progress {
    position: absolute;
    left: var(--lane-pad-x, 0.875rem);
    right: var(--lane-pad-x, 0.875rem);
    bottom: 0.5rem;
    height: 2px;
    border-radius: 999px;
    background: var(--color-border);
    overflow: hidden;
  }

  .progress-fill {
    display: block;
    height: 100%;
    border-radius: 999px;
    background: var(--color-primary);
  }

  /* Compact density: drop the thumbnail and lay the tile out as a text-only square —
     title at the top, meta pinned to the bottom — for a denser wall of tiles. Higher
     specificity than the base + mobile rules, so it holds at every width; only the
     square's size (--lane-card-w / -w-m) changes between desktop and mobile. */
  .lane-card[data-density='compact'] {
    flex-direction: column;
    align-items: stretch;
    gap: 0;
    aspect-ratio: 1 / 1;
    padding: var(--lane-pad-t, 0.6rem) var(--lane-pad-x, 0.7rem) var(--lane-pad-b, 0.7rem);
    overflow: hidden;
  }

  .lane-card[data-density='compact'] .thumb {
    display: none;
  }

  .lane-card[data-density='compact'] .body {
    flex: 1;
    justify-content: space-between;
    padding: 0;
    gap: 0.3rem;
  }

  .lane-card[data-density='compact'] .title {
    font-size: var(--text-sm);
    -webkit-line-clamp: 4;
    line-clamp: 4;
  }

  /* Phones: a more square, compact tile — cover on top, text below — so several
     fit across the viewport instead of one wide row. */
  @media (max-width: 640px) {
    .lane-card {
      flex-direction: column;
      align-items: stretch;
      gap: 0;
      width: var(--lane-card-w-m, 9.75rem);
      padding: 0 0 0.7rem;
      overflow: hidden;
    }

    .thumb {
      width: 100%;
      height: var(--lane-thumb-h, 5.5rem);
      /* The card's own radius + overflow:hidden clips these top corners. */
      border-radius: 0;
    }

    /* A picture runs on a little way under the title, fading out before the
       words. Eased, as a straight fade shows an edge on a pale picture. */
    .thumb.has-cover {
      height: calc(var(--lane-thumb-h, 5.5rem) + 1.25rem);
      margin-bottom: -1.25rem;
      background: none;
      -webkit-mask-image: linear-gradient(
        #000 45%,
        rgba(0, 0, 0, 0.74) 60%,
        rgba(0, 0, 0, 0.26) 78%,
        rgba(0, 0, 0, 0.06) 90%,
        transparent
      );
      mask-image: linear-gradient(
        #000 45%,
        rgba(0, 0, 0, 0.74) 60%,
        rgba(0, 0, 0, 0.26) 78%,
        rgba(0, 0, 0, 0.06) 90%,
        transparent
      );
    }

    /* No picture: the piece's own first words, in the reading font. */
    .thumb.has-opening {
      display: none;
    }

    .lane-card:not([data-density='compact']) .opening {
      display: block;
      flex-shrink: 0;
      height: var(--lane-thumb-h, 5.5rem);
      padding: 0.625rem 0.625rem 0;
      overflow: hidden;
      font-family: var(--article-font);
      font-size: var(--text-sm);
      line-height: var(--leading-snug);
      overflow-wrap: anywhere;
      -webkit-mask-image: linear-gradient(#000 45%, transparent);
      mask-image: linear-gradient(#000 45%, transparent);
    }

    .thumb .favicon {
      width: 26px;
      height: 26px;
    }

    .body {
      position: relative;
      padding: 0.5rem 0.625rem 0;
      gap: 0.25rem;
    }

    .progress {
      left: 0.625rem;
      right: 0.625rem;
      bottom: 0.4rem;
    }
  }

  @media (prefers-color-scheme: dark) {
    .lane-card:hover {
      background-color: var(--color-bg-hover, rgba(255, 255, 255, 0.03));
    }
  }

  /* On the new design's ground: the Queue's tile (SavedCard). The picture, or
     the first words, fading out over the title. */
  :global(html.new-design .lies-on-ground) .lane-card {
    flex-direction: column;
    align-items: stretch;
    gap: 0;
    height: var(--lane-card-h, 17rem);
    aspect-ratio: auto;
    padding: 0;
    overflow: hidden;
    border: 0;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  :global(html.new-design .lies-on-ground) .lane-card:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  :global(html.new-design .lies-on-ground) .thumb,
  :global(html.new-design .lies-on-ground) .opening {
    display: block;
    flex: 1;
    width: auto;
    height: auto;
    min-height: 0;
    overflow: hidden;
    border-radius: 0;
    background: none;
    mask-image: linear-gradient(#000 60%, transparent);
  }

  :global(html.new-design .lies-on-ground) .thumb:not(.has-cover) {
    display: flex;
  }

  :global(html.new-design .lies-on-ground) .thumb.has-opening {
    display: none;
  }

  :global(html.new-design .lies-on-ground) .opening {
    padding: 1rem 1rem 0;
    font-family: var(--article-font);
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    overflow-wrap: anywhere;
  }

  :global(html.new-design .lies-on-ground) .body {
    flex: none;
    gap: 0.25rem;
    padding: 0.5rem 1rem 0.875rem;
  }

  :global(html.new-design .lies-on-ground) .title {
    font-size: var(--text-md);
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }

  :global(html.new-design .lies-on-ground) .meta {
    flex-wrap: wrap;
    row-gap: 0.125rem;
    font-size: var(--text-sm);
  }

  :global(html.new-design .lies-on-ground) .domain {
    flex: 0 0 100%;
  }

  :global(html.new-design .lies-on-ground) .dot {
    display: none;
  }

  :global(html.new-design .lies-on-ground) .progress {
    left: 1rem;
    right: 1rem;
    bottom: 0.375rem;
  }
</style>
