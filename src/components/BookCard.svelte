<script lang="ts">
  import { STATUS_LABEL, starText, type BookSummary } from '../lib/sources/bookhive';

  import type { CardPreset } from '../lib/canvas/model';
  import CompactCard from './CompactCard.svelte';

  let { book, preset = 'large' }: { book: BookSummary; preset?: CardPreset } = $props();

  const date = (iso: string | undefined) => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isNaN(t) ? '' : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  };
  /** When it moved to its status: finished, started, or shelved. */
  const when = $derived.by(() => {
    if (book.status === 'finished' && date(book.finishedAt)) return `Finished ${date(book.finishedAt)}`;
    if (book.status === 'reading' && date(book.startedAt)) return `Started ${date(book.startedAt)}`;
    return date(book.createdAt) ? `Added ${date(book.createdAt)}` : '';
  });
  // The cover that failed to load, so a new one (after a reload) gets its own try.
  let failedCover = $state<string | null>(null);
</script>

{#if preset === 'small'}
  <CompactCard thumb={book.cover} shape="cover" title={book.title} href={book.url} sub={[book.authors.join(', '), book.rating ? starText(book.rating) : ''].filter(Boolean).join(' · ') || undefined} />
{:else}
<article class="book">
  <div class="top">
    {#if book.cover && book.cover !== failedCover}
      <img class="cover" src={book.cover} alt="" draggable="false" loading="lazy" onerror={() => (failedCover = book.cover ?? null)} />
    {:else}
      <div class="cover blank" aria-hidden="true">{book.title.slice(0, 1)}</div>
    {/if}
    <div class="info">
      <div class="kind">Bookhive{#if book.status}{' · '}<span class="status {book.status}">{STATUS_LABEL[book.status]}</span>{/if}</div>
      {#if book.url}
        <a class="title" href={book.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{book.title}</a>
      {:else}
        <div class="title">{book.title}</div>
      {/if}
      {#if book.authors.length}<div class="authors">{book.authors.join(', ')}</div>{/if}
      {#if book.rating}<div class="stars" title="{book.rating} out of 5">{starText(book.rating)}</div>{/if}
      {#if book.status === 'reading' && book.percent !== undefined}
        <div class="progress" title="{book.percent}% read"><span style:width="{book.percent}%"></span></div>
      {/if}
      {#if when}<div class="muted">{when}</div>{/if}
    </div>
  </div>
  {#if preset === 'large' && book.review}
    <p class="review" data-scrollable>{book.review}</p>
  {/if}
</article>
{/if}

<style>
  .book {
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
  }
  .top {
    display: flex;
    gap: 10px;
    min-height: 0;
  }
  .cover {
    flex: none;
    width: 56px;
    height: 84px;
    object-fit: cover;
    border-radius: 3px;
    box-shadow: var(--shadow-sm);
    background: var(--hover);
  }
  .cover.blank {
    display: grid;
    place-items: center;
    font-size: 24px;
    font-weight: 600;
    color: var(--muted);
  }
  .info {
    flex: 1;
    min-width: 0;
  }
  .kind {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin-bottom: 4px;
  }
  .status.reading {
    color: var(--accent);
  }
  .title {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    font-weight: 600;
    font-size: 14px;
    line-height: 1.3;
    color: inherit;
    text-decoration: none;
  }
  a.title:hover {
    text-decoration: underline;
  }
  .authors {
    font-size: 12px;
    color: var(--ink-soft);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .stars {
    font-size: 13px;
    color: #e0a526;
    letter-spacing: 1px;
    margin-top: 3px;
  }
  .progress {
    height: 4px;
    margin-top: 6px;
    border-radius: 2px;
    background: var(--hover);
    overflow: hidden;
  }
  .progress span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .muted {
    color: var(--muted);
    font-size: 11px;
    margin-top: 3px;
  }
  .review {
    flex: 1;
    min-height: 0;
    overflow: auto;
    margin: 8px 0 0;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    font-size: 13px;
    line-height: 1.4;
    color: var(--ink-soft);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
