<script lang="ts">
  // The Shelf's collections in the new desktop design: each a pile of its covers,
  // in the reader's own order, the pinned ones first.
  import LaneTrack from '$lib/components/feed/LaneTrack.svelte';
  import { savedCoverUrl } from '$lib/services/api';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import type { SavedItem, ShelfCollection } from '$lib/types';
  import { decodeEntities } from '$lib/utils/entities';
  import { pinnedFirst } from '$lib/utils/shelf';

  let { onSelect }: { onSelect: (id: string) => void } = $props();

  let saves = $derived(new Map(savesStore.articles.map((save) => [save.rkey, save])));

  // As the list they're reordered in has them.
  let collections = $derived(pinnedFirst(shelfStore.collections));

  /** Up to three to show, the top one last. One with a picture goes on top. */
  function pile(collection: ShelfCollection): SavedItem[] {
    const items = collection.items
      .map((item) => saves.get(item.rkey))
      .filter((save): save is SavedItem => save !== undefined);
    const pictured = items.filter((save) => savedCoverUrl(save));
    const plain = items.filter((save) => !savedCoverUrl(save));
    return [...pictured.slice(0, 3), ...plain.slice(0, 3)].slice(0, 3).reverse();
  }
</script>

<div class="piles">
  <LaneTrack
    label="Collections"
    signature={collections.map((c) => c.id).join('|')}
    resetOnChange={false}
  >
    {#each collections as collection (collection.id)}
      {@const covers = pile(collection)}
      <button class="pile" onclick={() => onSelect(collection.id)}>
        <span class="stack" aria-hidden="true">
          {#each covers as save, i (save.rkey)}
            {@const picture = savedCoverUrl(save)}
            <span class="cover" style:--under={covers.length - 1 - i}>
              <span class="words">{decodeEntities(save.title || '') || save.domain}</span>
              {#if picture}
                <img
                  src={picture}
                  alt=""
                  loading="lazy"
                  onerror={(e) => e.currentTarget.remove()}
                />
              {/if}
            </span>
          {:else}
            <span class="cover empty"></span>
          {/each}
        </span>
        <span class="name">{collection.name}</span>
        <span class="count"
          >{collection.items.length} {collection.items.length === 1 ? 'piece' : 'pieces'}</span
        >
      </button>
    {/each}
  </LaneTrack>
</div>

<style>
  .piles {
    min-width: 0;
  }

  .pile {
    flex-shrink: 0;
    width: 13rem;
    padding: 0;
    border: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .stack {
    display: block;
    position: relative;
    height: 10.5rem;
    margin-bottom: 0.625rem;
  }

  .cover {
    position: absolute;
    inset: 1.5rem 1.25rem 0 0;
    overflow: hidden;
    border-radius: 12px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
    transform: translate(calc(var(--under, 0) * 0.625rem), calc(var(--under, 0) * -0.5rem));
    transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .cover.empty {
    border: 2px dashed var(--color-border);
    background: none;
    box-shadow: none;
  }

  .pile:hover .cover {
    transform: translate(calc(var(--under, 0) * 0.875rem), calc(var(--under, 0) * -0.6875rem));
  }

  .pile:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 4px;
    border-radius: 8px;
  }

  .words {
    display: block;
    padding: 0.75rem 0.875rem;
    font-family: var(--font-serif);
    font-size: var(--text-md);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
  }

  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: var(--color-bg);
  }

  .name,
  .count {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
  }

  .count {
    margin-top: 0.125rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  @media (prefers-reduced-motion: reduce) {
    .cover {
      transition: none;
    }
  }
</style>
