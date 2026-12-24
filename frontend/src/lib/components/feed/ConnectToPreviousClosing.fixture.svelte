<script lang="ts">
  // For ConnectToPrevious.component.test.ts: an article that closes in the same
  // flush that changes the recent reads. The nesting matters: the outer block
  // (the open article) going away is what leaves the inner list to be re-read.
  import { untrack } from 'svelte';
  import type { ConnectSuggestion } from '$lib/stores/sembleConnection.svelte';
  import ConnectToPrevious from './ConnectToPrevious.svelte';

  let { closing }: { closing: boolean } = $props();

  const read = (key: string) => ({ key, url: `https://${key}.example/`, title: key, at: 1 });
  let open = $state(true);
  let reads = $state([read('a')]);
  let suggestion = $derived<ConnectSuggestion | undefined>(
    open ? { reads: [...reads], onConnect: () => {}, onPickOther: () => {} } : undefined
  );

  $effect(() => {
    if (closing) reads = [read('b'), ...untrack(() => reads)];
  });
  $effect(() => {
    if (closing) open = false;
  });
</script>

{#if open}
  <article>
    {#if suggestion}
      <ConnectToPrevious {suggestion} />
    {/if}
  </article>
{/if}
