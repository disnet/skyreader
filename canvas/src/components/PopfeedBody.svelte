<script lang="ts">
  import KindTag from './KindTag.svelte';
  import { relativeTime } from '../lib/time';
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
    <KindTag kind="popfeed">Popfeed list</KindTag>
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
  <article class="c-card">
    <KindTag kind="popfeed" aside={relativeTime(work.at)}>{[work.kind === 'review' ? 'Popfeed review' : 'Popfeed', work.type].filter(Boolean).join(' · ')}</KindTag>
    <div class="c-row">
      {#if posterSrc}
        <img
          class="c-side"
          src={posterSrc}
          alt=""
          draggable="false"
          loading="lazy"
          onerror={() => (posterTry = posterTry === 0 && work.posterFallback && work.posterFallback !== work.poster ? 1 : 2)}
        />
      {/if}
      <div class="c-main">
        <a class="c-title" href={work.href} target="_blank" rel="noreferrer" onpointerdown={stop}>{work.title}</a>
        {#if work.year || work.credit}<div class="c-meta">{[work.year, work.credit].filter(Boolean).join(' · ')}</div>{/if}
        {#if work.rating !== undefined}
          <div class="c-stars" title="{work.rating / 2} out of 5" aria-label="{work.rating / 2} out of 5 stars">{stars(work.rating)}</div>
        {/if}
        {#if work.status || work.revisit}
          <div class="c-meta">{[work.status, work.revisit && 'Rewatch'].filter(Boolean).join(' · ')}</div>
        {/if}
      </div>
    </div>
    {#if preset === 'large' && work.text}
      {#if work.spoilers && !showSpoilers}
        <div class="c-actions"><button class="c-action" onclick={() => (showSpoilers = true)} onpointerdown={stop}>Show review (spoilers)</button></div>
      {:else}
        <p class="c-text" data-scrollable>{work.text}</p>
      {/if}
    {/if}
  </article>
{/if}

<style>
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
</style>
