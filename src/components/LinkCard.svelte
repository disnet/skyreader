<script lang="ts">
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
<article class="link-card">
  {#if preset === 'large' && meta?.image && meta.image !== failedImage}
    <img class="hero" src={meta.image} alt="" draggable="false" loading="lazy" referrerpolicy="no-referrer" onerror={() => (failedImage = meta.image ?? null)} />
  {/if}
  <div class="body">
    <div class="site">
      {#if meta?.icon && meta.icon !== failedIcon}
        <img class="icon" src={meta.icon} alt="" draggable="false" referrerpolicy="no-referrer" onerror={() => (failedIcon = meta.icon ?? null)} />
      {/if}
      <span>{meta?.siteName && meta.siteName.toLowerCase() !== host.toLowerCase() ? `${meta.siteName} · ${host}` : host}</span>
    </div>
    <a class="title" href={url} target="_blank" rel="noreferrer" onpointerdown={stop}>{title}</a>
    {#if meta?.description}
      <p class="desc" data-scrollable>{meta.description}</p>
    {:else if p.state === 'loading'}
      <p class="muted">Reading the page…</p>
    {:else if p.state === 'error'}
      <p class="muted" title={p.message}>
        No preview from this site.
        <button class="retry" onclick={() => retryFailed()} onpointerdown={stop}>Retry</button>
      </p>
    {/if}
  </div>
</article>
{/if}

<style>
  .link-card {
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
    overflow: hidden;
  }
  .hero {
    display: block;
    width: 100%;
    flex: 0 1 140px;
    min-height: 0;
    object-fit: cover;
    border-bottom: 1px solid var(--line, rgba(0, 0, 0, 0.08));
  }
  .body {
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-height: 0;
    flex: 1 1 auto;
  }
  .site {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--muted);
    min-width: 0;
  }
  .site span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .icon {
    width: 14px;
    height: 14px;
    border-radius: 3px;
    flex: none;
  }
  .title {
    font-weight: 600;
    font-size: 14px;
    line-height: 1.3;
    color: inherit;
    text-decoration: none;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .title:hover {
    text-decoration: underline;
  }
  .desc {
    margin: 0;
    font-size: 13px;
    color: var(--ink-soft);
    overflow: auto;
    min-height: 0;
  }
  .muted {
    margin: 0;
    font-size: 12px;
    color: var(--muted);
  }
  .retry {
    background: none;
    border: 0;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
    text-decoration: underline;
  }
</style>
