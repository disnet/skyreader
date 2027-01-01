<script lang="ts">
  // A single compact tile in a Home lane. Presentational: HomePage computes the
  // view-model (title, source, read-time / time-left, progress) so this stays a
  // thin, fast render reused across every lane. It's the Queue's tile (SavedCard): the
  // picture, or the first words, fading out over the title.
  import Icon from '$lib/components/Icon.svelte';
  import { useOwnWords } from '$lib/hooks/useOwnWords.svelte';

  interface Props {
    /** The reader item it opens, for the page to grow from it (utils/pageGrow.ts). */
    pieceKey?: string;
    /** Its address, without one. */
    url?: string;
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
    /** Its first words, shown when there's no picture. */
    opening?: string;
    /** The save it is, whose text says the first words when nothing else does. */
    rkey?: string;
    onOpen?: () => void;
    onHover?: () => void;
  }

  let {
    pieceKey,
    url,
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

  // A cover image that 404s would otherwise leave a broken-image box; fall back to
  // the favicon tile on error.
  let imageFailed = $state(false);
  let faviconFailed = $state(false);
  let showCover = $derived(Boolean(image) && !imageFailed);
  let showFavicon = $derived(Boolean(faviconUrl) && !faviconFailed);

  // The Queue's tiles do the same (SavedCard).
  const own = useOwnWords(() => (!showCover && !opening && rkey ? { rkey, title } : null));
  let words = $derived(opening ?? own.words);

  let progressPct = $derived(
    progress == null ? null : Math.max(2, Math.min(100, Math.round(progress * 100)))
  );
</script>

<button
  class="lane-card"
  class:read
  data-lies={pieceKey}
  data-step={pieceKey ?? url ?? ''}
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
    flex-direction: column;
    align-items: stretch;
    /* The lane says the size (HomeLane), by density. */
    width: var(--lane-card-w, 14rem);
    height: var(--lane-card-h, 17rem);
    /* Hold the set width so the track scrolls instead of squeezing tiles. */
    flex-shrink: 0;
    padding: 0;
    overflow: hidden;
    border: 0;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
    cursor: pointer;
    text-align: left;
    font: inherit;
    color: var(--color-text);
    scroll-snap-align: start;
    scroll-margin-inline: 1rem;
  }

  .lane-card:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .thumb,
  .opening {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    mask-image: linear-gradient(#000 60%, transparent);
  }

  .thumb {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--color-text-secondary);
  }

  .thumb.has-cover {
    display: block;
  }

  .thumb.has-opening {
    display: none;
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
    display: block;
    padding: 1rem 1rem 0;
    font-family: var(--article-font);
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    overflow-wrap: anywhere;
  }

  .body {
    flex: none;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.5rem 1rem 0.875rem;
  }

  .title {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
    color: var(--color-text);
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.125rem 0.3rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    min-width: 0;
  }

  .domain {
    flex: 0 0 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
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

  /* Reading progress along the bottom edge, under the words. */
  .progress {
    position: absolute;
    left: 1rem;
    right: 1rem;
    bottom: 0.375rem;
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

  @media (max-width: 640px) {
    .lane-card {
      width: var(--lane-card-w-m, 9.75rem);
    }

    /* A picture runs on a little way under the title, fading out before the
       words. */
    .thumb.has-cover {
      margin-bottom: -1.25rem;
    }

    .thumb .favicon {
      width: 26px;
      height: 26px;
    }

    .body {
      position: relative;
    }
  }
</style>
