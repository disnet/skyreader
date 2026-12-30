<script lang="ts">
  // Makes a collection: a name is all it asks for. Or brings in one the reader
  // keeps in Semble, Margin or their bookmarks.
  import { tick } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';

  interface Props {
    /** At the end of the piles, with an empty place drawn over it. */
    place?: boolean;
    onCreated: (id: string) => void;
    onImport: () => void;
    /** To the page for joining a shared one. */
    onReadAlong: () => void;
  }

  let { place = false, onCreated, onImport, onReadAlong }: Props = $props();

  let creating = $state(false);
  let name = $state('');
  let busy = $state(false);
  let addEl = $state<HTMLButtonElement>();

  function close() {
    creating = false;
    name = '';
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    busy = true;
    const id = await shelfStore.create(name);
    busy = false;
    if (!id) return;
    close();
    onCreated(id);
  }
</script>

<div class="new" class:place>
  {#if creating}
    <form onsubmit={submit}>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        type="text"
        placeholder="Collection name"
        aria-label="Collection name"
        maxlength="100"
        autofocus
        bind:value={name}
        onkeydown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          close();
          void tick().then(() => addEl?.focus());
        }}
      />
      <button type="submit" class="create" disabled={busy || !name.trim()}>Create</button>
    </form>
  {:else}
    <button
      bind:this={addEl}
      class="add"
      onclick={() => (creating = true)}
      disabled={!shelfStore.canWrite}
    >
      {#if place}<span class="empty"><Icon name="plus" size={24} /></span>{:else}<Icon
          name="plus"
          size={15}
        />{/if}
      New collection
    </button>
  {/if}
  <button class="import" onclick={onImport} disabled={!shelfStore.canWrite}>
    Bring one in from another app
  </button>
  <button class="import" onclick={onReadAlong}>Read along from a link</button>
</div>

<style>
  .new {
    display: flex;
    align-items: center;
    gap: 1rem;
    min-width: 0;
  }

  .place {
    flex-direction: column;
    align-items: stretch;
    gap: 0.125rem;
  }

  button {
    padding: 0;
    border: none;
    background: none;
    color: var(--ground-dim);
    font: inherit;
    font-size: var(--text-md);
    text-align: left;
    cursor: pointer;
  }

  button:hover:not(:disabled) {
    color: var(--color-text);
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 3px;
    border-radius: 6px;
  }

  .add {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
  }

  .place .add {
    flex-direction: column;
    align-items: stretch;
    gap: 0.8125rem;
    font-weight: var(--weight-semibold);
  }

  .place .import {
    font-size: var(--text-sm);
  }

  .empty,
  .place form {
    box-sizing: border-box;
    height: calc(var(--pile-height) - 1.375rem);
    margin: 1.375rem 1.625rem 0 0;
    border: 2px dashed color-mix(in srgb, var(--ground-dim) 55%, transparent);
    border-radius: 14px;
  }

  .empty {
    display: grid;
    place-items: center;
  }

  form {
    display: flex;
    gap: 0.5rem;
  }

  .place form {
    flex-direction: column;
    justify-content: center;
    margin-bottom: 0.8125rem;
    padding: 0 0.875rem;
  }

  input {
    min-width: 0;
    padding: 0.4rem 0.625rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--ground-card);
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-base);
  }

  input:focus {
    outline: 2px solid var(--color-primary);
    outline-offset: -1px;
  }

  form .create {
    padding: 0.4rem 0.875rem;
    border-radius: 999px;
    background: var(--color-primary);
    color: #fff;
    text-align: center;
  }

  form .create:hover:not(:disabled) {
    color: #fff;
  }
</style>
