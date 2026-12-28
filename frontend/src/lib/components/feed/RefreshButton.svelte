<script lang="ts">
  // Refresh, saying when that last happened: at the top of Feeds and the Queue in
  // the new desktop design.
  import { onMount } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { formatRelativeTime } from '$lib/utils/date';

  interface Props {
    lastRefreshAt?: number | null;
    isRefreshing?: boolean;
    onRefresh: () => void;
  }

  let { lastRefreshAt, isRefreshing = false, onRefresh }: Props = $props();

  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(timer);
  });
  let ago = $derived(lastRefreshAt ? (void now, formatRelativeTime(lastRefreshAt)) : '');
</script>

{#if syncStore.isOnline}
  <button
    class="refresh"
    aria-label={isRefreshing ? 'Refreshing' : `Refresh${ago && `, updated ${ago}`}`}
    title="Refresh"
    onclick={() => !isRefreshing && onRefresh()}
  >
    <span class="icon" class:turning={isRefreshing}><Icon name="refresh-cw" size={15} /></span>
    {#if ago}<span class="ago">{ago}</span>{/if}
  </button>
{:else}
  <span class="offline"
    >Offline{#if ago}<span class="ago">, updated {ago}</span>{/if}</span
  >
{/if}

<style>
  .refresh {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.4rem 0.5rem;
    border: none;
    border-radius: 999px;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-md);
    line-height: 1.3;
    white-space: nowrap;
    cursor: pointer;
  }

  .refresh:hover {
    background: var(--color-bg-secondary);
  }

  .refresh:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .icon {
    display: flex;
  }

  .turning {
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .turning {
      animation: none;
    }
  }

  .offline {
    font-size: var(--text-sm);
    white-space: nowrap;
    color: var(--color-text-secondary);
  }
</style>
