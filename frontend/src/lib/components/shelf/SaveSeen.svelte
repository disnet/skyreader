<script lang="ts">
  // Who can see a save, under the collections it's in: any of them may be public.
  import Icon from '$lib/components/Icon.svelte';
  import { roomsStore } from '$lib/stores/rooms.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import type { SavedItem } from '$lib/types';
  import { whoCanSeeSave } from './whoCanSee';

  let { save }: { save: SavedItem } = $props();

  let seen = $derived(whoCanSeeSave(save));

  void saveBackingStore.loadIfOld();
  void roomsStore.load();
</script>

{#if seen}
  <p><Icon name={seen.open ? 'globe' : 'lock'} size={14} /> {seen.label}</p>
{/if}

<style>
  p {
    display: flex;
    gap: 0.375rem;
    margin: 0;
    padding: 0.375rem 0.5rem 0.5rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    overflow-wrap: anywhere;
  }

  p :global(svg) {
    flex-shrink: 0;
    margin-top: 0.1rem;
  }
</style>
