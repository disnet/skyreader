<script lang="ts">
  // The menu after a page's name in the new desktop design: refresh, with when
  // that last happened, then what can be done to this list.
  import { onMount } from 'svelte';
  import type { ComponentProps } from 'svelte';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { formatRelativeTime } from '$lib/utils/date';

  interface Props {
    items?: ComponentProps<typeof PopoverMenu>['items'];
    lastRefreshAt?: number | null;
    isRefreshing?: boolean;
    onRefresh?: () => void;
  }

  let { items = [], lastRefreshAt, isRefreshing = false, onRefresh }: Props = $props();

  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(timer);
  });
  let ago = $derived(lastRefreshAt ? (void now, formatRelativeTime(lastRefreshAt)) : undefined);

  let all = $derived([
    ...(onRefresh && syncStore.isOnline
      ? [
          {
            label: 'Refresh',
            icon: 'refresh-cw',
            section: ago && `Updated ${ago}`,
            onclick: () => {
              if (!isRefreshing) onRefresh();
            },
          },
        ]
      : []),
    ...items,
  ]);
</script>

{#if all.length > 0}
  <PopoverMenu items={all} label="More" />
{/if}
{#if isRefreshing}
  <span class="refreshing" role="img" aria-label="Refreshing"
    ><Icon name="refresh-cw" size={14} /></span
  >
{/if}
{#if !syncStore.isOnline}
  <span class="offline">Offline{lastRefreshAt ? `, updated ${ago}` : ''}</span>
{/if}

<style>
  .refreshing {
    display: flex;
    color: var(--color-text-secondary);
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .refreshing {
      animation: none;
    }
  }

  .offline {
    white-space: nowrap;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }
</style>
