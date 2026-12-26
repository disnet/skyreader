<script lang="ts">
  /**
   * What can be done with the page folded down (`ReaderFold`): all of its
   * highlights at once, or the ticked ones. A row over the highlights on the
   * desktop, the strip under the lifted page on a phone.
   */
  import Icon, { type IconName } from '$lib/components/Icon.svelte';
  import { BLUESKY_MAX_IMAGES } from '$lib/utils/blueskyPost';
  import type { ReaderFold } from '$lib/hooks/useReaderFold.svelte';
  import type { Highlight } from '$lib/types';

  interface Props {
    fold: ReaderFold;
    highlights: readonly Highlight[];
    /** How many sections the contents have; 0 when there are none to show. */
    sections: number;
    strip?: boolean;
    isPublic: (hl: Highlight) => boolean;
    oncopy: (ids: string[]) => void;
    /** Absent when posting isn't possible here (no link), and so on. */
    onpost?: (ids: string[]) => void;
    onimage?: (id: string) => void;
    onpublic?: (ids: string[]) => void;
    onprivate?: (ids: string[]) => void;
    onremove: (ids: string[]) => void;
  }

  let {
    fold,
    highlights,
    sections,
    strip = false,
    isPublic,
    oncopy,
    onpost,
    onimage,
    onpublic,
    onprivate,
    onremove,
  }: Props = $props();

  let all = $derived(highlights.map((h) => h.id));
  let chosen = $derived(highlights.filter((h) => fold.selected.has(h.id)));
  let ids = $derived(chosen.map((h) => h.id));
  let picking = $derived(fold.selecting || ids.length > 0);
  let notes = $derived(highlights.filter((h) => h.note?.trim()).length);
  let onMargin = $derived(highlights.filter(isPublic).length);

  // One removed elsewhere (an undo of its making, another device) isn't ticked.
  $effect(() => {
    for (const id of fold.selected) if (!all.includes(id)) fold.selected.delete(id);
  });

  const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

  function remove() {
    const gone = ids;
    fold.clearSelection();
    onremove(gone);
  }
</script>

{#snippet tool(
  label: string,
  icon: IconName,
  onclick: () => void,
  o: { disabled?: boolean; title?: string; danger?: boolean } = {}
)}
  <button
    type="button"
    class="tool"
    class:danger={o.danger}
    disabled={o.disabled}
    title={o.title}
    {onclick}
  >
    {#if strip}<Icon name={icon} size={20} />{/if}
    <span>{label}</span>
  </button>
{/snippet}

<div class="fold-tools" class:strip role="toolbar" aria-label="Folded page">
  {#if picking}
    <span class="count" aria-live="polite">{ids.length} selected</span>
    <div class="acts">
      {#if ids.length}
        {@render tool('Copy', 'copy', () => oncopy(ids), { title: 'Copy as Markdown' })}
        <!-- A phone's strip shows about three; the rest slide in. -->
        {#if strip}{@render tool('Remove', 'trash', remove, { danger: true })}{/if}
        {#if onpost}
          {@const tooMany = ids.length > BLUESKY_MAX_IMAGES}
          {@render tool('Post', 'bluesky', () => onpost(ids), {
            disabled: tooMany,
            title: tooMany ? `A Bluesky post takes up to ${BLUESKY_MAX_IMAGES}` : 'Post to Bluesky',
          })}
        {/if}
        {#if onpublic && chosen.some((h) => !isPublic(h))}
          {@render tool(strip ? 'Publish' : 'Publish to Margin', 'globe', () => onpublic(ids), {
            title: 'Publish to Margin, where anyone can see them',
          })}
        {/if}
        {#if onprivate && chosen.some(isPublic)}
          {@render tool('Make private', 'lock', () => onprivate(ids), {
            title: 'Remove from Margin',
          })}
        {/if}
        {#if onimage && ids.length === 1}
          {@render tool('Image', 'download', () => onimage(ids[0]), { title: 'Save as image' })}
        {/if}
        {#if !strip}{@render tool('Remove', 'trash', remove, { danger: true })}{/if}
      {/if}
      {#if ids.length < all.length}
        {@render tool(strip ? 'All' : 'Select all', 'check', () =>
          all.forEach((id) => fold.selected.add(id))
        )}
      {/if}
      {#if !strip}{@render tool('Cancel', 'x', fold.clearSelection)}{/if}
    </div>
    <!-- Always in reach, whatever slides beside it. -->
    {#if strip}{@render tool('Done', 'x', fold.clearSelection)}{/if}
  {:else}
    {#if strip}
      <button type="button" class="back" onclick={() => fold.unfold()}>
        <Icon name="chevron-left" size={18} />
        <span>Back to the text</span>
      </button>
    {:else}
      <span class="count">
        {#if fold.shown === 'contents'}
          {many(sections, 'section')}
        {:else}
          {many(highlights.length, 'highlight')}{notes ? ` · ${many(notes, 'note')}` : ''}{onMargin
            ? ` · ${onMargin} public on Margin`
            : ''}
        {/if}
      </span>
    {/if}
    <div class="acts">
      {#if fold.shown === 'highlights'}
        {@render tool('Copy all', 'copy', () => oncopy(all), { title: 'Copy as Markdown' })}
        {#if strip}
          {@render tool('Select', 'check', fold.select)}
        {/if}
      {/if}
      {#if !strip}
        {@render tool('Unfold', 'x', () => fold.unfold())}
      {:else if fold.shown === 'contents' && highlights.length}
        {@render tool('Highlights', 'highlighter', () => fold.fold('highlights'))}
      {:else if fold.shown === 'highlights' && sections}
        {@render tool('Contents', 'list', () => fold.fold('contents'))}
      {/if}
    </div>
  {/if}
</div>

<style>
  .fold-tools {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.5rem;
    min-width: 0;
    min-height: 2.25rem;
  }

  .count {
    margin-right: auto;
    color: var(--color-text-secondary);
    white-space: nowrap;
  }

  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .tool {
    padding: 0.4rem 0.6rem;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--color-primary);
    font: inherit;
    cursor: pointer;
  }

  .tool:hover:not(:disabled) {
    background: var(--color-bg-secondary, #f5f5f5);
  }

  .tool:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .tool.danger {
    color: var(--color-error, #dc2626);
  }

  .tool:focus-visible,
  .back:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .strip {
    flex-wrap: nowrap;
    height: 100%;
  }

  /* More than fits (a mixed pick on a narrow phone) slides under the finger. */
  .strip .acts {
    flex-wrap: nowrap;
    margin-left: auto;
    overflow-x: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }

  .strip .count {
    margin: 0;
    color: var(--color-text);
  }

  .strip .tool {
    display: flex;
    flex: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.15rem;
    min-width: 3rem;
    height: 3.25rem;
    padding: 0 0.35rem;
    color: inherit;
    font-size: var(--text-xs, 0.75rem);
    white-space: nowrap;
  }

  .strip .tool:hover {
    background: none;
  }

  .strip .tool.danger {
    color: var(--ground-danger);
  }

  .back {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    height: 3.25rem;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    font-weight: var(--weight-semibold);
    white-space: nowrap;
    cursor: pointer;
  }
</style>
