<script lang="ts">
  // What the last sync had to say, shown at the top of the app shell so it
  // outlives the screen that started the sync. See stores/syncNotices.
  import { syncNoticesStore } from '$lib/stores/syncNotices.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { noticesKind } from '$lib/utils/limitCopy';
  import Icon from '$lib/components/Icon.svelte';
  import LimitNotice from '$lib/components/LimitNotice.svelte';

  const notices = $derived([...syncNoticesStore.feedNotices, ...syncNoticesStore.mirrorNotices]);
</script>

{#if !syncNoticesStore.isEmpty}
  <div class="sync-banner" class:on-ground={newDesign.on} role="status">
    <div class="sync-banner-body">
      <!-- One notice however many limits: they have the same ways out. -->
      {#if notices.length > 0}
        <LimitNotice kind={noticesKind(notices)} sources>
          {#each notices as notice (notice.message)}
            <p>{notice.message}</p>
          {/each}
        </LimitNotice>
      {/if}

      <!-- Failures, not caps: stated plainly, with no upgrade attached. -->
      {#each syncNoticesStore.warnings as warning (warning)}
        <p class="sync-warning">{warning}</p>
      {/each}
    </div>

    <button
      class="dismiss-btn"
      aria-label="Dismiss"
      title="Dismiss"
      onclick={() => syncNoticesStore.clear()}
    >
      <Icon name="x" size={16} />
    </button>
  </div>
{/if}

<style>
  /* In the old design it sits in the shell's flow above the frame, like the
     scope-upgrade banner. Flat: it pushes the app down rather than floating
     over it, so it earns no shadow. */
  .sync-banner {
    display: flex;
    align-items: flex-start;
    gap: 1rem;
    padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-bg);
  }

  /* In the new design it's a card on the ground, over the page and under the bar,
     and scrolls away with the page. */
  .sync-banner.on-ground {
    box-sizing: border-box;
    width: 100%;
    max-width: 720px;
    margin: 0 auto 0.5rem;
    padding: 0.875rem 0.625rem 0.875rem 1rem;
    border: 0;
    border-radius: 12px;
    background: var(--ground-card);
  }

  /* Clear of the buttons at the top right. */
  @media (--shell-mobile) {
    .sync-banner.on-ground {
      width: auto;
      margin: 4.25rem 0.75rem 0.75rem;
    }

    /* Under a page's name, which is level with those buttons. */
    :global(.shell-toolbar:not(:empty)) + .sync-banner.on-ground {
      margin-top: 0.5rem;
    }
  }

  .sync-banner-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
    max-width: 42rem;
  }

  .sync-warning {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .dismiss-btn {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 2rem;
    height: 2rem;
    margin: -0.25rem 0;
    padding: 0;
    color: var(--color-text-secondary);
    background: none;
    border: 0;
    border-radius: 8px;
    cursor: pointer;
  }

  .dismiss-btn:hover {
    color: var(--color-text);
  }

  .dismiss-btn:focus-visible {
    outline: 2px solid var(--color-primary);
  }

  @media (hover: none) and (pointer: coarse) {
    .dismiss-btn {
      width: 2.75rem;
      height: 2.75rem;
      margin: -0.625rem -0.375rem;
    }
  }
</style>
