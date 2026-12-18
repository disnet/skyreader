<script lang="ts">
  import { stars, type PopfeedListSummary, type PopfeedWork } from '../lib/sources/popfeed';

  import type { CardPreset } from '../lib/canvas/model';
  import CompactCard from './CompactCard.svelte';

  let { work, list, preset = 'large' }: { work?: PopfeedWork; list?: PopfeedListSummary; preset?: CardPreset } = $props();

  /** Spoilers stay hidden until asked for, per card. */
  let showSpoilers = $state(false);
  /** 0: the poster, 1: its fallback address, 2: none loads. */
  let posterTry = $state(0);
  const posterSrc = $derived(posterTry === 0 ? work?.poster : posterTry === 1 ? work?.posterFallback : undefined);

  const stop = (e: Event) => e.stopPropagation();
</script>

{#if list}
  <!-- The description is a tooltip: a second line would run under the list's cards. -->
  <div class="frame-title" title={list.description}>
    <span class="kind">Popfeed list</span>
    <strong>{list.name}</strong>
  </div>
{:else if work && preset === 'small'}
  <CompactCard
    thumb={work.poster}
    fallback={work.posterFallback}
    shape="cover"
    title={work.title}
    href={work.href}
    sub={[work.rating !== undefined ? stars(work.rating) : '', work.year, work.type].filter(Boolean).join(' · ') || undefined}
  />
{:else if work}
  <article class="pad pf">
    {#if posterSrc}
      <img
        class="poster"
        src={posterSrc}
        alt=""
        draggable="false"
        loading="lazy"
        onerror={() => (posterTry = posterTry === 0 && work.posterFallback && work.posterFallback !== work.poster ? 1 : 2)}
      />
    {/if}
    <div class="body">
      <div class="kind">{[work.kind === 'review' ? 'Popfeed review' : 'Popfeed', work.type].filter(Boolean).join(' · ')}</div>
      <a class="title" href={work.href} target="_blank" rel="noreferrer" onpointerdown={stop}>{work.title}</a>
      {#if work.year || work.credit}<div class="muted">{[work.year, work.credit].filter(Boolean).join(' · ')}</div>{/if}
      {#if work.rating !== undefined}
        <div class="stars" title="{work.rating / 2} out of 5" aria-label="{work.rating / 2} out of 5 stars">{stars(work.rating)}</div>
      {/if}
      {#if work.status || work.revisit}
        <div class="muted">{[work.status, work.revisit && 'Rewatch'].filter(Boolean).join(' · ')}</div>
      {/if}
      {#if preset === 'large' && work.text}
        {#if work.spoilers && !showSpoilers}
          <button class="link" onclick={() => (showSpoilers = true)} onpointerdown={stop}>Show review (spoilers)</button>
        {:else}
          <p class="text">{work.text}</p>
        {/if}
      {/if}
    </div>
  </article>
{/if}

<style>
  .pad {
    padding: 10px 12px;
  }
  .muted {
    color: var(--muted);
    font-size: 12px;
  }
  .kind {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin-bottom: 4px;
  }
  .frame-title {
    cursor: grab;
    padding: 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .frame-title strong {
    font-size: 16px;
  }
  .pf {
    display: flex;
    gap: 10px;
    align-items: flex-start;
  }
  .poster {
    flex: none;
    width: 72px;
    aspect-ratio: 2 / 3;
    object-fit: cover;
    border-radius: 5px;
    background: var(--hover);
  }
  .body {
    flex: 1;
    min-width: 0;
  }
  .title {
    display: block;
    font-weight: 600;
    font-size: 14px;
    color: inherit;
    text-decoration: none;
    line-height: 1.3;
  }
  a.title:hover {
    text-decoration: underline;
  }
  .stars {
    color: #e0a526;
    font-size: 15px;
    letter-spacing: 1px;
    margin-top: 3px;
  }
  .text {
    margin: 6px 0 0;
    white-space: pre-wrap;
    font-size: 13px;
    line-height: 1.35;
  }
  .link {
    margin-top: 6px;
    background: none;
    border: 0;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    text-decoration: underline;
  }
</style>
