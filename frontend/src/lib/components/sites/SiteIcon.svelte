<script lang="ts">
  import Icon from '$lib/components/Icon.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { getFaviconUrl } from '$lib/utils/favicon';
  import type { Site } from '$lib/utils/sites';

  let { site }: { site: Site } = $props();

  let src = $derived(
    subscriptionsStore.getByRkey(site.rkey)?.customIconUrl ||
      site.icon ||
      getFaviconUrl(site.siteUrl ?? '')
  );
  let broken = $state<string | null>(null);
</script>

<span class="site-icon" aria-hidden="true">
  {#if src && src !== broken}
    <img {src} alt="" loading="lazy" onerror={() => (broken = src)} />
  {:else}
    <Icon name={site.kind === 'document' ? 'standard-site' : 'rss'} size={16} />
  {/if}
</span>

<style>
  .site-icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--color-text-secondary);
  }

  img {
    width: 16px;
    height: 16px;
    border-radius: 3px;
  }
</style>
