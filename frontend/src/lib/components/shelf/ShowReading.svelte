<script lang="ts">
  // Asked before this reader is shown on a collection, which anyone can see.
  import Modal from '$lib/components/common/Modal.svelte';

  interface Props {
    /** Showing it puts it on their Shelf, where it isn't yet. */
    adds: boolean;
    onShow: () => Promise<boolean>;
    onclose: () => void;
  }

  let { adds, onShow, onclose }: Props = $props();
  let busy = $state(false);

  async function show() {
    busy = true;
    const ok = await onShow();
    busy = false;
    if (ok) onclose();
  }
</script>

<Modal open onclose={() => !busy && onclose()} title="Show you’re reading?" maxWidth="360px">
  <p>
    Anyone can see your name and picture on it{adds ? ', and it goes on your Shelf' : ''}.
  </p>
  {#snippet footer()}
    <button type="button" class="btn btn-secondary" onclick={onclose} disabled={busy}>
      Cancel
    </button>
    <button type="button" class="btn btn-primary" onclick={show} disabled={busy}>Show me</button>
  {/snippet}
</Modal>

<style>
  p {
    margin: 0;
    font-size: var(--text-md);
    line-height: var(--leading-normal);
  }
</style>
