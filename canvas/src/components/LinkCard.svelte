<script lang="ts">
  import KindTag from './KindTag.svelte';
  import { linkPreview, retryFailed } from '../lib/canvas/resolve.svelte';
  import { displayHost } from '../lib/links/meta';
  import type { CardPreset } from '../lib/canvas/model';
  import CompactCard from './CompactCard.svelte';

  let { url, preset = 'large' }: { url: string; preset?: CardPreset } = $props();

  const p = $derived(linkPreview(url));
  const meta = $derived(p.state === 'ok' ? p.meta : null);
  const host = $derived(displayHost(url));
  // Without a page title, the address itself (less its scheme) stands in.
  const title = $derived(meta?.title ?? url.replace(/^https?:\/\/(www\.)?/, ''));
  let failedImage = $state<string | null>(null);
  let failedIcon = $state<string | null>(null);
  const stop = (e: Event) => e.stopPropagation();
</script>

{#if preset === 'small'}
  <CompactCard thumb={meta?.icon} {title} href={url} />
{:else}
<article class="c-card">
  {#if preset === 'large' && meta?.image && meta.image !== failedImage}
    <img class="c-hero" src={meta.image} alt="" draggable="false" loading="lazy" referrerpolicy="no-referrer" onerror={() => (failedImage = meta.image ?? null)} />
  {/if}
  <KindTag kind="link" favicon={meta?.icon}>{meta?.siteName && meta.siteName.toLowerCase() !== host.toLowerCase() ? `${meta.siteName} · ${host}` : host}</KindTag>
  <a class="c-title" href={url} target="_blank" rel="noreferrer" onpointerdown={stop}>{title}</a>
  {#if meta?.description}
    <p class="c-text" data-scrollable>{meta.description}</p>
  {:else if p.state === 'loading'}
    <p class="c-meta">Reading the page…</p>
  {:else if p.state === 'error'}
    <p class="c-meta" title={p.message}>
      No preview from this site.
      <button class="c-action" onclick={() => retryFailed()} onpointerdown={stop}>Retry</button>
    </p>
  {/if}
</article>
{/if}
