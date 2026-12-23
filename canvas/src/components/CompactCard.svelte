<script lang="ts">
  import KindSwap from './KindSwap.svelte';

  /** A card at its small preset: a picture, a title line, and maybe one line under it. */
  let {
    thumb,
    fallback,
    shape = 'square',
    title,
    href,
    sub,
  }: {
    /** An icon, avatar or cover. */
    thumb?: string;
    /** Another address for the picture, tried when the first fails. */
    fallback?: string;
    /** square: a favicon or thumbnail; round: an avatar; cover: a book or poster, taller than wide. */
    shape?: 'square' | 'round' | 'cover';
    title: string;
    href?: string;
    sub?: string;
  } = $props();

  // The picture that failed, so a new one gets its own try.
  let failed = $state<string[]>([]);
  const src = $derived([thumb, fallback].find((u) => u && !failed.includes(u)));
</script>

<div class="compact" class:has-sub={!!sub}>
  {#if src}
    <img class="thumb {shape}" {src} alt="" draggable="false" loading="lazy" referrerpolicy="no-referrer" onerror={() => (failed = [...failed, src])} />
  {/if}
  <div class="text">
    {#if href}
      <a class="title" {href} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{title}</a>
    {:else}
      <strong class="title">{title}</strong>
    {/if}
    {#if sub}<div class="sub">{sub}</div>{/if}
  </div>
  <KindSwap />
</div>

<style>
  .compact {
    position: relative;
    display: flex;
    align-items: center;
    gap: 9px;
    height: 100%;
    box-sizing: border-box;
    padding: 8px 12px;
    overflow: hidden;
  }
  .thumb {
    flex: none;
    width: 18px;
    height: 18px;
    border-radius: 4px;
    object-fit: cover;
  }
  .has-sub .thumb {
    width: 32px;
    height: 32px;
    border-radius: 6px;
  }
  .thumb.round {
    border-radius: 50%;
  }
  .thumb.cover {
    width: 28px;
    height: 40px;
    border-radius: 3px;
  }
  .text {
    min-width: 0;
    flex: 1;
  }
  .title {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
    font-weight: 600;
    font-size: 14px;
    line-height: 1.3;
    color: inherit;
    text-decoration: none;
  }
  .has-sub .title {
    -webkit-line-clamp: 1;
    line-clamp: 1;
  }
  a.title:hover {
    text-decoration: underline;
  }
  .sub {
    font-size: 12px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
