<script lang="ts">
  // For ConnectToPrevious.component.test.ts: the reader closing in the same
  // flush that records a read, hosted the way the pages host it.
  import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import { recentReadsStore } from '$lib/stores/recentReads.svelte';
  import ReaderDiscussion from './ReaderDiscussion.svelte';

  let { closing, item }: { closing: boolean; item: FeedDisplayItem } = $props();

  let open = $state(true);
  let readerItem = $derived(open ? item : null);

  $effect(() => {
    if (closing) recentReadsStore.record('https://b.example/', 'B');
  });
  $effect(() => {
    if (closing) open = false;
  });
</script>

{#if readerItem}
  <ReaderDiscussion {readerItem} />
{/if}
