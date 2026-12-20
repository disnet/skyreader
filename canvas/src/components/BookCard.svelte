<script lang="ts">
  import KindTag from './KindTag.svelte';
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
<article class="c-card">
  <KindTag kind="book" aside={when}>Bookhive{#if book.status}{' · '}<span class="status {book.status}">{STATUS_LABEL[book.status]}</span>{/if}</KindTag>
  <div class="c-row">
    {#if book.cover && book.cover !== failedCover}
      <img class="c-side" src={book.cover} alt="" draggable="false" loading="lazy" onerror={() => (failedCover = book.cover ?? null)} />
    {:else}
      <div class="c-side blank" aria-hidden="true">{book.title.slice(0, 1)}</div>
    {/if}
    <div class="c-main">
      {#if book.url}
        <a class="c-title" href={book.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{book.title}</a>
      {:else}
        <div class="c-title">{book.title}</div>
      {/if}
      {#if book.authors.length}<div class="c-meta">{book.authors.join(', ')}</div>{/if}
      {#if book.rating}<div class="c-stars" title="{book.rating} out of 5">{starText(book.rating)}</div>{/if}
      {#if book.status === 'reading' && book.percent !== undefined}
        <div class="progress" title="{book.percent}% read"><span style:width="{book.percent}%"></span></div>
      {/if}
    </div>
  </div>
  {#if preset === 'large' && book.review}
    <p class="c-text" data-scrollable>{book.review}</p>
  {/if}
</article>
{/if}

<style>
  .status.reading {
    color: var(--accent);
  }
  .blank {
    display: grid;
    place-items: center;
    font-size: 22px;
    font-weight: 600;
    color: var(--muted);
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
</style>
