<script lang="ts">
  import KindTag from './KindTag.svelte';
  import CompactCard from './CompactCard.svelte';
  import { linkPreview, retryFailed } from '../lib/canvas/resolve.svelte';
  import { bookmarkTitle, tagLine, type BookmarkSummary } from '../lib/sources/bookmarks';
  import { relativeTime } from '../lib/time';
  import type { CardPreset } from '../lib/canvas/model';

  let { bookmark: b, preset = 'large' }: { bookmark: BookmarkSummary; preset?: CardPreset } = $props();

  // Only kipclip keeps a title with a bookmark; for the rest, the page says what it is.
  const p = $derived(b.url && !b.title ? linkPreview(b.url) : null);
  const meta = $derived(p?.state === 'ok' ? p.meta : null);
  const title = $derived(b.title ?? meta?.title ?? bookmarkTitle(b));
  const image = $derived(b.image ?? meta?.image);
  const description = $derived(b.description ?? meta?.description);
  let failedImage = $state<string | null>(null);
  const stop = (e: Event) => e.stopPropagation();
</script>

{#if preset === 'small'}
  <CompactCard thumb={image} {title} href={b.url} sub={[b.site, tagLine(b)].filter(Boolean).join(' · ') || 'Bookmark'} />
{:else}
<article class="c-card">
  {#if preset === 'large' && image && image !== failedImage}
    <img class="c-hero" src={image} alt="" draggable="false" loading="lazy" referrerpolicy="no-referrer" onerror={() => (failedImage = image)} />
  {/if}
  <KindTag kind="bookmark" aside={relativeTime(b.createdAt)}>Bookmark</KindTag>
  {#if b.url}
    <a class="c-title" href={b.url} target="_blank" rel="noreferrer" onpointerdown={stop}>{title}</a>
  {:else}
    <strong class="c-title">{title}</strong>
  {/if}
  {#if b.site}<div class="c-meta">{b.site}</div>{/if}
  {#if b.tags.length}
    <div class="tags" title={tagLine(b)}>
      {#each b.tags as t (t)}<span class="tag">#{t}</span>{/each}
    </div>
  {/if}
  {#if b.note || description}
    <div class="c-text" data-scrollable>
      {#if b.note}<p class="note">{b.note}</p>{/if}
      {#if description}<p>{description}</p>{/if}
    </div>
  {:else if p?.state === 'loading'}
    <p class="c-meta">Reading the page…</p>
  {:else if p?.state === 'error'}
    <p class="c-meta" title={p.message}>
      No preview from this site.
      <button class="c-action" onclick={() => retryFailed()} onpointerdown={stop}>Retry</button>
    </p>
  {/if}
</article>
{/if}

<style>
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 6px;
    /* Two rows, so many tags leave room for the text. */
    max-height: 40px;
    overflow: hidden;
  }
  .tag {
    font-size: 11px;
    line-height: 16px;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--hover);
  }
  p {
    margin: 0;
  }
  p + p {
    margin-top: 6px;
  }
  .note {
    color: var(--ink);
  }
</style>
