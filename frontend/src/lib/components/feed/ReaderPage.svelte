<script lang="ts">
  // One open page's link to `ReaderPages`, for the reader inside it.
  import type { Snippet } from 'svelte';
  import { provideOpenPage, type OpenPage } from './openPage';

  let { page, children }: { page: OpenPage; children: Snippet } = $props();

  // svelte-ignore state_referenced_locally
  provideOpenPage(page);
</script>

{@render children()}
