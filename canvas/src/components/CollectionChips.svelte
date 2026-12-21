<script lang="ts">
  /**
   * The Semble collections a card is in, as chips: yours that hold its page,
   * then anyone's that hold the card. Just names, no lines drawn; a click
   * shows the collection's own card beside this one.
   */
  import Icon from './Icon.svelte';
  import type { CanvasNode } from '../lib/canvas/model';
  import { collectionsOf, isYours, placeCollection } from '../lib/canvas/collections.svelte';
  import { resolved } from '../lib/canvas/resolve.svelte';

  let { node }: { node: CanvasNode } = $props();

  const all = $derived(collectionsOf(node));
  /** Those with a name to show (a chip waits for its name). */
  const named = $derived(all.filter((u) => nameOf(u)));
  /** Two at first, then a chip that opens out to the rest, wrapping. */
  const FIRST = 2;
  let open = $state(false);
  const uris = $derived(open ? named : named.slice(0, FIRST));
  const more = $derived(named.length - uris.length);

  function nameOf(uri: string): string | null {
    const r = resolved(uri);
    return r.state === 'ok' && r.view.type === 'collection' ? r.view.name : null;
  }
</script>

{#if uris.length}
  <div class="chips" class:open role="group" aria-label="In Semble collections">
    {#each uris as uri (uri)}
      {@const name = nameOf(uri)}
      <button
        class="chip"
        class:yours={isYours(uri)}
        title="In {isYours(uri) ? 'your' : 'the'} Semble collection “{name}”: show it"
        onpointerdown={(e) => e.stopPropagation()}
        ondblclick={(e) => e.stopPropagation()}
        onclick={() => placeCollection(node.id, uri)}><Icon name="semble" size={11} /><span>{name}</span></button
      >
    {/each}
    {#if more > 0}
      <button
        class="chip count"
        title={named.slice(uris.length).map(nameOf).join(', ')}
        aria-label="Show {more} more"
        onpointerdown={(e) => e.stopPropagation()}
        ondblclick={(e) => e.stopPropagation()}
        onclick={() => (open = true)}>+{more}</button
      >
    {:else if open && named.length > FIRST}
      <button class="chip count" aria-label="Show fewer" title="Show fewer" onpointerdown={(e) => e.stopPropagation()} onclick={() => (open = false)}>Less</button>
    {/if}
  </div>
{/if}

<style>
  .chips {
    display: flex;
    flex-wrap: nowrap;
    gap: 4px;
    margin-top: 8px;
    overflow: hidden;
    flex-shrink: 0;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 160px;
    padding: 2px 8px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--paper);
    color: var(--ink-soft);
    font: inherit;
    font-size: 12px;
    line-height: 1.4;
    cursor: pointer;
  }
  .chips.open {
    flex-wrap: wrap;
    overflow: auto;
  }
  .chip.count {
    flex: none;
    color: var(--muted);
  }
  .chip span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chip:hover {
    background: var(--hover);
  }
  .chip :global(svg) {
    flex: none;
  }
</style>
