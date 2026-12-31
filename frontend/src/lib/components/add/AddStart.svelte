<script lang="ts">
  // Where the Add dialog starts: one field that takes any address, and the ways in
  // that aren't an address.
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import Icon, { type IconName } from '$lib/components/Icon.svelte';
  import SupporterMark from '$lib/components/SupporterMark.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { sidebarStore, type AddView } from '$lib/stores/sidebar.svelte';
  import type { SavedItem } from '$lib/types';
  import { parseAddInput } from '$lib/utils/addInput';
  import { SAVED_PATH } from '$lib/utils/viewNav';
  import AddCard from './AddCard.svelte';
  import ExtensionOffer from './ExtensionOffer.svelte';
  import PasteButton from './PasteButton.svelte';

  interface Props {
    initialValue?: string;
    onclose: () => void;
    /** Show one of the dialog's other views. */
    onview: (view: AddView, value?: string) => void;
    onimport: () => void;
  }

  let { initialValue = '', onclose, onview, onimport }: Props = $props();

  // svelte-ignore state_referenced_locally
  let value = $state(initialValue);
  let input = $derived(parseAddInput(value));
  let field = $state<HTMLInputElement>();
  let card = $state<AddCard>();

  onMount(() => {
    // On a touch screen the keyboard would cover the rows.
    if (matchMedia('(hover: none) and (pointer: coarse)').matches) return;
    // The dialog is moved to the body once it's drawn, which drops the focus.
    const frame = requestAnimationFrame(() => field?.focus());
    return () => cancelAnimationFrame(frame);
  });

  // Navigate first, then name the save to open: the reader opens by pushState,
  // which a navigation still under way would undo.
  async function read(save: SavedItem) {
    onclose();
    await goto(SAVED_PATH);
    savesStore.pendingOpenKey = save.uri || save.itemGuid || save.rkey;
  }

  const ROWS: { icon: IconName; title: string; line: string; paid?: boolean; run: () => void }[] = [
    {
      icon: 'file-text',
      title: 'Upload a PDF or EPUB',
      line: 'Read and highlight it like an article',
      paid: true,
      run: () => onview('file'),
    },
    {
      icon: 'mail',
      title: 'Get newsletters by email',
      line: 'A private address to sign up with',
      paid: true,
      run: () => onview('newsletters'),
    },
    {
      icon: 'at-sign',
      title: 'Find people to follow',
      line: 'On Bluesky and the rest of the Atmosphere',
      run: () => onview('atmosphere'),
    },
    {
      icon: 'folder',
      title: 'Bring your feeds over',
      line: 'From another reader, as an OPML file',
      run: onimport,
    },
  ];
</script>

{#snippet row(icon: IconName, title: string, line: string, run: () => void, paid = false)}
  <button type="button" class="row" onclick={run}>
    <Icon name={icon} size={20} />
    <span
      ><b
        >{title}
        {#if paid && auth.user?.tier !== 'supporter'}<SupporterMark />{/if}</b
      ><small>{line}</small></span
    >
    <Icon name="chevron-right" size={16} />
  </button>
{/snippet}

<div class="start">
  <div class="field">
    <input
      type="text"
      inputmode="url"
      placeholder="Paste a link, site or @name"
      aria-label="A link, a website or an @name"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      bind:value
      bind:this={field}
      onkeydown={(e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        card?.first();
      }}
    />
    {#if !value}
      <PasteButton onpaste={(text) => (value = text)} />
    {:else}
      <button
        type="button"
        class="clear"
        aria-label="Clear"
        onclick={() => {
          value = '';
          field?.focus();
        }}
      >
        <Icon name="x" size={16} />
      </button>
    {/if}
  </div>

  {#if input.kind === 'empty'}
    <div class="rows">
      {#each ROWS as r (r.title)}
        {@render row(r.icon, r.title, r.line, r.run, r.paid)}
      {/each}
    </div>
  {:else if input.kind === 'words'}
    <p class="hint">
      That isn’t an address yet. A website looks like example.com, and a person like @ada.example.
    </p>
    {@const name = value.trim().replace(/^@/, '')}
    {#if name.length > 1}
      <div class="rows">
        {@render row(
          'at-sign',
          `Find people called “${name}”`,
          'On Bluesky and the rest of the Atmosphere',
          () => onview('atmosphere', name)
        )}
      </div>
    {/if}
  {:else}
    <AddCard bind:this={card} {input} onread={read} {onclose} />
    {#if input.kind === 'link'}
      {@const { url, host, by } = input}
      <div class="rows">
        {@render row(
          'rss',
          `Follow ${by ? `@${by}` : host}`,
          'New posts come to you in Feeds',
          () => (by ? sidebarStore.openAddPerson(by) : onview('web', url))
        )}
      </div>
    {/if}
  {/if}

  <ExtensionOffer band />
</div>

<style>
  .start {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .field {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0 0.375rem 0 0.875rem;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    background: var(--color-bg);
  }

  .field:focus-within {
    border-color: var(--color-primary);
    box-shadow: 0 0 0 1px var(--color-primary);
  }

  input {
    flex: 1;
    min-width: 0;
    height: 2.75rem;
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

  .clear {
    display: grid;
    flex: none;
    place-items: center;
    width: 2.25rem;
    height: 2.25rem;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .rows {
    display: flex;
    flex-direction: column;
    margin: -0.25rem 0;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    width: 100%;
    padding: 0.625rem 0.5rem;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .row span {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .row :global(svg) {
    flex: none;
  }

  b {
    display: block;
    color: var(--color-text);
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
  }

  small,
  .hint {
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .hint {
    margin: 0;
  }

  @media (hover: hover) {
    .row:hover,
    .clear:hover {
      background: var(--color-bg-secondary);
    }
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }
</style>
