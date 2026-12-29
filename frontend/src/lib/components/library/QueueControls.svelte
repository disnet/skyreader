<script lang="ts">
  // The Queue's own controls, sharing a row with the Library switch: Select, and
  // one menu button on the right naming what's showing. For the Queue that's its
  // order. A saved channel brings its own order (set in its channel editor), and
  // shows either what's still to read or what's done.
  import { onMount } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { feedViewStore } from '$lib/stores/feedView.svelte';
  import { librarySelection } from '$lib/stores/librarySelection.svelte';

  const VIEWS = [
    { value: 'inbox', label: 'To read' },
    { value: 'archive', label: 'Done' },
  ] as const;

  const ORDERS = [
    { value: 'newest', label: 'Newest first', short: 'Newest' },
    { value: 'oldest', label: 'Oldest first', short: 'Oldest' },
  ] as const;

  // Anything but 'oldest' shows as newest (see feedViewStore.toggleSortOrder).
  let order = $derived(feedViewStore.currentSortOrder === 'oldest' ? 'oldest' : 'newest');
  let showSort = $derived(!feedViewStore.isSavedChannel);

  let viewLabel = $derived(
    VIEWS.find((v) => v.value === feedViewStore.savedView)?.label ?? 'To read'
  );
  let orderOption = $derived(ORDERS.find((o) => o.value === order)!);

  let open = $state(false);
  let wrapper = $state<HTMLDivElement | null>(null);

  function setView(value: (typeof VIEWS)[number]['value']) {
    feedViewStore.setSavedView(value);
    open = false;
  }

  function setOrder(value: (typeof ORDERS)[number]['value']) {
    if (value !== order) {
      feedViewStore.toggleSortOrder();
    }
    open = false;
  }

  onMount(() => {
    const onPointer = (e: PointerEvent) => {
      if (open && wrapper && !wrapper.contains(e.target as Node)) {
        open = false;
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) {
        // Taken: closing the menu shouldn't also end select mode.
        e.preventDefault();
        open = false;
        wrapper?.querySelector<HTMLButtonElement>('.trigger')?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  });
</script>

<div class="queue-controls">
  {#if librarySelection.available}
    <button
      class="trigger select"
      aria-pressed={librarySelection.active}
      onclick={() => (librarySelection.active ? librarySelection.end() : librarySelection.start())}
      >{librarySelection.active ? 'Cancel' : 'Select'}</button
    >
  {/if}
  <div class="menu-wrap" bind:this={wrapper}>
    <button
      class="trigger"
      aria-haspopup="true"
      aria-expanded={open}
      aria-label={showSort ? `Sorted ${orderOption.label.toLowerCase()}` : `Showing ${viewLabel}`}
      onclick={() => (open = !open)}
    >
      <span>{showSort ? orderOption.short : viewLabel}</span>
      <Icon name="chevron-down" size={14} />
    </button>

    {#if open}
      <div class="menu">
        {#if !showSort}
          <div class="group" role="group" aria-label="Show">
            <div class="group-label" aria-hidden="true">Show</div>
            {#each VIEWS as option (option.value)}
              <button
                class="item"
                aria-pressed={feedViewStore.savedView === option.value}
                onclick={() => setView(option.value)}
              >
                {option.label}
                {#if feedViewStore.savedView === option.value}
                  <Icon name="check" size={14} />
                {/if}
              </button>
            {/each}
          </div>
        {:else}
          <div class="group" role="group" aria-label="Sort">
            <div class="group-label" aria-hidden="true">Sort</div>
            {#each ORDERS as option (option.value)}
              <button
                class="item"
                aria-pressed={order === option.value}
                onclick={() => setOrder(option.value)}
              >
                {option.label}
                {#if order === option.value}
                  <Icon name="check" size={14} />
                {/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .queue-controls {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-bottom: 0.5rem;
  }

  .menu-wrap {
    position: relative;
  }

  /* Borderless, so the Queue | Shelf switch is the row's one boxed control and
     the rest reads as quiet text. The box shows on hover and focus. */
  .trigger {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.4rem 0.5rem;
    border: 1px solid transparent;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-md);
    line-height: 1.3;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }

  /* The view is what the menu is about, so it carries the weight. */
  .trigger:not(.select) > span:first-child {
    color: var(--color-text);
    font-weight: 500;
  }

  .trigger:hover,
  .trigger[aria-expanded='true'] {
    background: var(--color-bg-secondary);
  }

  .trigger:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .trigger :global(svg) {
    color: var(--color-text-secondary);
  }

  .trigger.select[aria-pressed='true'] {
    color: var(--color-primary);
  }

  .menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 100;
    min-width: 11rem;
    padding: 0.25rem 0;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    background: var(--color-bg);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  }

  .group + .group {
    margin-top: 0.25rem;
    padding-top: 0.25rem;
    border-top: 1px solid var(--color-border);
  }

  .group-label {
    padding: 0.375rem 0.875rem 0.125rem;
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
  }

  .item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    width: 100%;
    padding: 0.5rem 0.875rem;
    border: none;
    background: transparent;
    color: var(--color-text);
    font-size: var(--text-sm);
    text-align: left;
    cursor: pointer;
  }

  .item:hover {
    background: var(--color-bg-secondary);
  }

  .item[aria-pressed='true'] {
    color: var(--color-primary);
  }

  .item:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  @media (prefers-color-scheme: dark) {
    .menu {
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .trigger {
      transition: none;
    }
  }
</style>
