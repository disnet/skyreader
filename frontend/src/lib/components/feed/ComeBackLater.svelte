<script lang="ts">
  // At the end of an article: ask for it to come back in a few weeks, so a
  // reread happens on purpose (stores/resurface.svelte.ts), and, beside it,
  // watch it for updates (stores/savedWatches.svelte.ts). Quiet lines; once
  // set, each says so, and the same tap changes it. On a phone the first one is
  // shorter so both fit one line; on the narrowest, or with a date set, the
  // second wraps under the first, in the same tile.
  import Icon from '$lib/components/Icon.svelte';
  import { formatResurfaceDay } from '$lib/utils/resurface';

  interface Props {
    /** When it comes back, if the reader already asked. */
    at: number | null;
    onOpen: () => void;
    /** Watch for updates, where the item has a page to watch. */
    watch?: {
      watching: boolean;
      /** Off until the watch list has loaded, so the switch never lies. */
      disabled: boolean;
      onToggle: () => void;
    };
  }

  let { at, onOpen, watch }: Props = $props();
</script>

<div class="come-back">
  <button
    type="button"
    class="come-back-btn"
    onclick={(e) => {
      e.stopPropagation();
      onOpen();
    }}
  >
    <Icon name="clock" size={13} />
    {#if at !== null}
      {at <= Date.now() ? 'Came back on' : 'Comes back on'}
      {formatResurfaceDay(at, Date.now())}
      <span class="change">Change</span>
    {:else}
      <!-- Shorter on a phone, so Watch fits on the same line. -->
      <span class="wide">Come back to this in a few weeks</span>
      <span class="narrow">Come back later</span>
    {/if}
  </button>

  {#if watch}
    <button
      type="button"
      class="come-back-btn"
      disabled={watch.disabled}
      onclick={(e) => {
        e.stopPropagation();
        watch.onToggle();
      }}
    >
      <Icon name="bell" size={13} />
      {#if watch.watching}
        Watching for updates
        <span class="change">Stop</span>
      {:else}
        Watch for updates
      {/if}
    </button>
  {/if}
</div>

<style>
  .come-back {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem 1.5rem;
  }

  .come-back-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0;
    border: none;
    background: none;
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-text);
    cursor: pointer;
  }

  .come-back-btn:disabled {
    color: var(--color-text-secondary);
    cursor: default;
  }

  /* Hover only where there is one: on touch it sticks after the tap. */
  @media (hover: hover) {
    .come-back-btn:not(:disabled):hover,
    .come-back-btn:not(:disabled):hover .change {
      color: var(--color-primary);
    }
  }

  .narrow {
    display: none;
  }

  @media (max-width: 640px) {
    .come-back {
      column-gap: 1rem;
    }

    .wide {
      display: none;
    }

    .narrow {
      display: inline;
    }
  }

  .come-back-btn:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .change {
    font-weight: normal;
    color: var(--color-text-secondary);
  }
</style>
