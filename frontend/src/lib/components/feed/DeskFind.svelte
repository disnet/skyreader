<script lang="ts">
  // Finding something to read for the Desk's empty place: what was saved lately,
  // or a search of everything saved. A link pasted here is read or saved instead.
  import AddCard from '$lib/components/add/AddCard.svelte';
  import ExtensionOffer from '$lib/components/add/ExtensionOffer.svelte';
  import PasteButton from '$lib/components/add/PasteButton.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { deskEntryForSave, deskStore, isFinishedOrArchived } from '$lib/stores/desk.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import type { SavedItem } from '$lib/types';
  import { parseAddInput } from '$lib/utils/addInput';
  import { formatRelativeDate } from '$lib/utils/date';

  interface Props {
    /** The open piece's keys: it isn't offered again. */
    openKeys?: ReadonlySet<string>;
    input?: HTMLInputElement;
    /** What the field starts with. */
    initial?: string;
    onchoose: (save: SavedItem) => void;
    onclose: (refocus?: boolean) => void;
  }

  let { openKeys, input = $bindable(), initial = '', onchoose, onclose }: Props = $props();

  const SHOWN = 30;

  // svelte-ignore state_referenced_locally
  let query = $state(initial);
  let address = $derived(parseAddInput(query));
  let card = $state<AddCard>();
  let q = $derived(query.trim().toLowerCase());
  let recent = $derived(
    savesStore.articles.toSorted((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
  );

  function matches(save: SavedItem): boolean {
    const filed = shelfStore.collectionIdsFor(save);
    const names = shelfStore.collections.filter((c) => filed.includes(c.id)).map((c) => c.name);
    return [save.title, save.author, save.domain, ...names].some((s) =>
      s?.toLowerCase().includes(q)
    );
  }

  let found = $derived.by(() => {
    const list: SavedItem[] = [];
    for (const save of recent) {
      if (list.length === SHOWN) break;
      if (q && !matches(save)) continue;
      const entry = deskEntryForSave(save);
      if (deskStore.entryForSave(save) || entry.progressKeys.some((k) => openKeys?.has(k)))
        continue;
      // Unasked, only what's still to be read.
      if (!q && isFinishedOrArchived(entry)) continue;
      list.push(save);
    }
    return list;
  });
</script>

<div class="find">
  <Icon name="search" size={18} />
  <input
    type="search"
    bind:this={input}
    bind:value={query}
    placeholder="Search, or paste a link"
    aria-label="Search your saves, or paste a link"
    autocomplete="off"
    autocapitalize="off"
    enterkeyhint="search"
    onkeydown={(e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        // A bare name.example may be a search too, so that one is left to the buttons.
        if (address.kind === 'link') card?.first();
        else input?.blur();
      }
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (query) query = '';
      else onclose();
    }}
  />
  {#if !query}<PasteButton onpaste={(text) => (query = text)} />{/if}
  <button type="button" class="close" aria-label="Close" onclick={() => onclose()}>
    <Icon name="x" size={18} />
  </button>
</div>
<div class="list">
  {#if address.kind !== 'empty' && address.kind !== 'words'}
    <div class="address">
      <AddCard bind:this={card} input={address} onread={onchoose} {onclose} />
    </div>
  {/if}
  {#if !q && found.length > 0}<h2>Recently saved</h2>{/if}
  {#each found as save (save.rkey)}
    <button type="button" class="pick" onclick={() => onchoose(save)}>
      <span>{save.title || save.url}</span>
      <small
        >{[save.domain?.replace(/^www\./, ''), `saved ${formatRelativeDate(save.savedAt)}`]
          .filter(Boolean)
          .join(' · ')}</small
      >
    </button>
  {:else}
    {#if !card}<p>
        {q ? 'Nothing you’ve saved matches that.' : 'Nothing else to read in your Queue.'}
      </p>{/if}
  {/each}
</div>
{#if address.kind !== 'words'}<ExtensionOffer />{/if}

<style>
  .find {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    margin: 12px 12px 4px;
    padding-left: 12px;
    border-radius: 14px;
    background: var(--color-bg-secondary);
    color: var(--ground-dim);
  }

  .find:focus-within {
    outline: 2px solid var(--color-primary);
  }

  input {
    flex: 1;
    min-width: 0;
    height: 44px;
    padding: 0;
    border: 0;
    outline: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    /* Below 16px, iOS zooms the page to the field. */
    font-size: 1rem;
    text-overflow: ellipsis;
  }

  input::-webkit-search-cancel-button {
    display: none;
  }

  button {
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .address {
    padding: 12px 0 8px;
  }

  .find .close {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
  }

  .list {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 18px 20px;
    scrollbar-width: none;
    touch-action: pan-y;
  }

  h2 {
    margin: 0;
    padding: 12px 0 8px;
    color: var(--ground-dim);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  .pick {
    display: block;
    width: 100%;
    padding: 11px 0;
    border-top: 1px solid var(--ground-rule);
    text-align: left;
    overflow-wrap: anywhere;
  }

  .pick span {
    display: block;
    font-weight: var(--weight-semibold);
    line-height: 1.35;
  }

  small,
  p {
    color: var(--ground-dim);
    font-size: var(--text-sm);
  }

  p {
    padding-top: 12px;
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 8px;
  }
</style>
