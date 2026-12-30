<script lang="ts">
  import Modal from '$lib/components/common/Modal.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import ImportOPMLModal from '$lib/components/ImportOPMLModal.svelte';
  import { sidebarStore, type AddView } from '$lib/stores/sidebar.svelte';
  import AddFeedPanel from './AddFeedPanel.svelte';
  import AddHandlePanel from './AddHandlePanel.svelte';
  import AddStart from './AddStart.svelte';
  import NewsletterPanel from './NewsletterPanel.svelte';
  import UploadFilePanel from './UploadFilePanel.svelte';

  // The one place anything comes into the reader, reached from every "+". It starts
  // with one field for any address (AddStart), and what takes more steps has a view
  // of its own. Views mount fresh, so a half-finished one never leaks into another.
  const TITLES: Record<AddView, string> = {
    start: 'Add to Skyreader',
    web: 'Follow a site',
    atmosphere: 'Follow a person',
    newsletters: 'Newsletters by email',
    file: 'Upload a file',
  };

  let view = $derived(sidebarStore.addModalView);
  let initialValue = $derived(sidebarStore.addSourceInitialValue);

  let showImport = $state(false);

  let body = $state<HTMLElement>();
  let other = $state<HTMLButtonElement>();
  // What was pressed to get to a view is gone with the last one. The start sees to itself.
  $effect(() => {
    if (!view || view === 'start') return;
    const frame = requestAnimationFrame(() => {
      if (body?.contains(document.activeElement)) return;
      const field = body?.querySelector<HTMLElement>('input[type="text"]:not(:disabled)');
      (field ?? other)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });

  const { openAddModal: show, closeAddModal: close } = sidebarStore;

  function openImport() {
    close();
    showImport = true;
  }
</script>

<Modal
  open={view !== null}
  onclose={close}
  title={TITLES[view ?? 'start']}
  icon="plus"
  maxWidth="560px"
>
  {#if view}
    <div class="view" bind:this={body}>
      {#if view !== 'start'}
        <button type="button" class="other" bind:this={other} onclick={() => show()}>
          <Icon name="chevron-left" size={14} />
          Add something else
        </button>
      {/if}
      {#key `${view}:${initialValue}`}
        {#if view === 'web'}
          <AddFeedPanel
            onclose={close}
            {initialValue}
            go={initialValue !== ''}
            onHandle={(handle) => show('atmosphere', handle)}
          />
        {:else if view === 'atmosphere'}
          <AddHandlePanel onclose={close} {initialValue} />
        {:else if view === 'newsletters'}
          <NewsletterPanel onclose={close} />
        {:else if view === 'file'}
          <UploadFilePanel onclose={close} />
        {:else}
          <AddStart onclose={close} {initialValue} onview={show} onimport={openImport} />
        {/if}
      {/key}
    </div>
  {/if}
</Modal>

<ImportOPMLModal open={showImport} onclose={() => (showImport = false)} />

<style>
  .view {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .other {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    gap: 0.25rem;
    margin-left: -0.25rem;
    padding: 0.25rem;
    border: 0;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  /* A panel's second step has its own Back: one at a time. */
  .view:has(:global(.back-btn)) .other {
    display: none;
  }

  .other:hover {
    color: var(--color-text);
  }

  .other:focus-visible {
    outline: 2px solid var(--color-primary);
    border-radius: 4px;
  }
</style>
