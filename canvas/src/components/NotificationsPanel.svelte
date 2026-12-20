<script lang="ts">
  /**
   * The bell's list: where someone @mentioned you, newest first. What was
   * new when the list opened stays marked until it closes, then counts as read.
   */
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { profileOf, type Profile } from '../lib/atproto/identity';
  import { checkNow, markRead, notifications, openMentionPlace, type Mention } from '../lib/notifications.svelte';
  import { relativeTime } from '../lib/time';

  let { onclose }: { onclose: () => void } = $props();

  /** New when the list opened. */
  let fresh = $state(new Set<string>());
  let profiles = $state<Record<string, Profile>>({});

  onMount(() => {
    checkNow();
    fresh = new Set(notifications.items.filter((m) => !m.read).map((m) => m.id));
    // Seen now; marked read once the list closes, so they still stand out while it's open.
    return () => markRead([...fresh]);
  });

  // New items arriving while it's open are new too.
  $effect(() => {
    const unread = notifications.items.filter((m) => !m.read && !fresh.has(m.id));
    if (unread.length) fresh = new Set([...fresh, ...unread.map((m) => m.id)]);
  });

  $effect(() => {
    for (const m of notifications.items) {
      if (profiles[m.from]) continue;
      void profileOf(m.from).then((p) => (profiles[m.from] = p));
    }
  });

  function go(m: Mention) {
    onclose();
    void openMentionPlace(m);
  }
</script>

<div class="head">
  <strong>Notifications</strong>
  {#if notifications.checking}<span class="sub">Checking…</span>{/if}
</div>
<div class="scroll" data-scrollable>
  {#each notifications.items as m (m.id)}
    {@const p = profiles[m.from]}
    <button class="item" class:fresh={fresh.has(m.id)} onclick={() => go(m)} title={m.place.kind === 'public' ? 'Open this canvas on the web' : 'Go to the note'}>
      {#if p?.avatar}
        <img class="avatar" src={p.avatar} alt="" draggable="false" />
      {:else}
        <span class="avatar"><Icon name="person" size={14} /></span>
      {/if}
      <span class="body">
        <span class="line">
          <strong>{p?.name ?? (p ? `@${p.handle}` : '…')}</strong> mentioned you in <strong>{m.canvasName}</strong>
          {#if m.place.kind === 'public'}<span class="tag" title="A public canvas"><Icon name="globe" size={11} /></span>{/if}
        </span>
        {#if m.snippet}<span class="snippet">{m.snippet}</span>{/if}
        <span class="when">{relativeTime(new Date(m.at).toISOString())}</span>
      </span>
      {#if fresh.has(m.id)}<span class="dot" aria-label="New"></span>{/if}
    </button>
  {:else}
    <div class="empty">
      {#if !notifications.loaded}
        Looking…
      {:else}
        Nothing yet. When someone @mentions you on a shared or public canvas, it shows up here.
      {/if}
    </div>
  {/each}
</div>

<style>
  .head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 6px 9px 8px;
    font-size: 13px;
  }
  .sub {
    font-size: 11px;
    color: var(--muted);
  }
  .scroll {
    max-height: 60vh;
    overflow: auto;
  }
  .item {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    width: 100%;
    padding: 8px 9px;
    border: 0;
    border-radius: 7px;
    background: none;
    color: var(--ink);
    font: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }
  .item:hover {
    background: var(--hover);
  }
  .item.fresh {
    background: var(--accent-soft);
  }
  .item.fresh:hover {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .avatar {
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    object-fit: cover;
    display: grid;
    place-items: center;
    background: var(--line);
    color: var(--muted);
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .line {
    line-height: 1.35;
  }
  .line strong {
    font-weight: 600;
  }
  .tag {
    display: inline-block;
    vertical-align: -1px;
    color: var(--muted);
  }
  .snippet {
    color: var(--muted);
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .when {
    font-size: 11px;
    color: var(--muted);
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    margin-top: 5px;
    border-radius: 50%;
    background: var(--accent);
  }
  .empty {
    padding: 14px 10px 16px;
    font-size: 13px;
    color: var(--muted);
    line-height: 1.4;
  }
</style>
