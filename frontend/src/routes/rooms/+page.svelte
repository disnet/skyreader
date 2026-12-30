<script lang="ts">
  // Rooms are collections on the Shelf now. A link someone sent before still opens one.
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { READ_ALONG_PATH, sharedPath } from '$lib/utils/viewNav';

  $effect(() => {
    const uri = page.url.searchParams.get('uri');
    void goto(uri ? sharedPath(uri) : READ_ALONG_PATH, { replaceState: true });
  });
</script>
