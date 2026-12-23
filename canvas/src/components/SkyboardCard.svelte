<script lang="ts">
  import KindTag from './KindTag.svelte';
  import { fromMarkdown, renderBlocks } from '../lib/sources/articleBody';
  import { boardUrl, type SkyboardTask } from '../lib/sources/skyboard';
  import { relativeTime } from '../lib/time';

  import type { CardPreset } from '../lib/canvas/model';
  import CompactCard from './CompactCard.svelte';

  let { task, preset = 'large' }: { task: SkyboardTask; preset?: CardPreset } = $props();

  // Skyboard has no page for one task, so a card opens its board.
  const url = $derived(task.board && boardUrl(task.board.uri));
  const stop = (e: PointerEvent) => e.stopPropagation();
</script>

{#if preset === 'small'}
  <CompactCard title={task.title} href={url} sub={[task.column, task.board?.name].filter(Boolean).join(' · ') || 'Skyboard task'} />
{:else}
<article class="c-card">
  <KindTag kind="skyboard" aside={relativeTime(task.createdAt)}>{['Skyboard task', task.column].filter(Boolean).join(' · ')}</KindTag>
  <strong class="c-title">{task.title}</strong>
  {#if url}
    <a class="c-meta" href={url} target="_blank" rel="noreferrer" onpointerdown={stop}>{task.board?.name}</a>
  {/if}
  {#if task.labels.length}
    <div class="labels">
      {#each task.labels as l (l.id)}<span class="label"><span class="dot" style:background={l.color}></span>{l.name}</span>{/each}
    </div>
  {/if}
  {#if task.partial}<div class="c-meta">Some changes couldn’t be read, so this may be out of date.</div>{/if}
  {#if task.description}
    {@const text = task.description}
    <!-- Its Markdown, built as plain DOM (renderBlocks), never parsed as HTML, as in notes. -->
    <div class="c-text md" data-scrollable {@attach (el) => el.replaceChildren(renderBlocks(fromMarkdown(text, { note: true })))}></div>
  {/if}
</article>
{/if}

<style>
  .labels {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 6px;
  }
  .label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--hover);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--muted);
  }
  /* Its blocks bring their own spacing. */
  .md {
    white-space: normal;
  }
</style>
