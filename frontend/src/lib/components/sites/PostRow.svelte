<script lang="ts">
  // One post of a site: its title, and what can be done with it. Save and Hide
  // come up under the pointer or the focus; by touch, it's a swipe either way.
  import type { Snippet } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { decodeEntities } from '$lib/utils/entities';
  import { safeHref } from '$lib/utils/sanitize';
  import { postAge, type SitePost } from '$lib/utils/sites';

  interface Props {
    post: SitePost;
    now: number;
    /** Not seen on an earlier visit. */
    isNew?: boolean;
    /** With its picture and first lines. */
    lead?: boolean;
    /** Before the title. */
    start?: Snippet;
    onopen: () => void;
    onsave: () => void;
    onhide: () => void;
  }

  let { post, now, isNew = false, lead = false, start, onopen, onsave, onhide }: Props = $props();

  let title = $derived(decodeEntities(post.title) || post.url || 'Untitled');
  let href = $derived(post.url ? safeHref(post.url) : undefined);
  let read = $derived(post.read || itemLabelsStore.isReadHere(post.id));
  let saved = $derived(itemLabelsStore.isSaved(post.id));
  let archived = $derived(saved && itemLabelsStore.isArchived(post.id));
  let brokenImage = $state<string | null>(null);

  function open(e: MouseEvent) {
    // A new tab, as for any link.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onopen();
  }

  const SWIPE_THRESHOLD = 64;
  let offset = $state(0);
  let settling = $state(false);
  let from: { x: number; y: number } | null = null;
  let sideways: boolean | null = null;

  function touchStart(e: TouchEvent) {
    from = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    sideways = null;
    settling = false;
  }

  function touchMove(e: TouchEvent) {
    if (!from) return;
    const dx = e.touches[0].clientX - from.x;
    const dy = e.touches[0].clientY - from.y;
    if (sideways === null && Math.max(Math.abs(dx), Math.abs(dy)) > 10) {
      sideways = Math.abs(dx) > Math.abs(dy);
    }
    // From the first move that leans sideways: iOS won't stop a scroll that has begun.
    if ((sideways ?? Math.abs(dx) > Math.abs(dy)) && e.cancelable) e.preventDefault();
    if (sideways) offset = Math.max(-120, Math.min(120, dx));
  }

  function touchEnd(e: TouchEvent) {
    const swiped = from !== null && e.type === 'touchend' ? offset : 0;
    from = null;
    settling = true;
    offset = 0;
    if (swiped > SWIPE_THRESHOLD) onsave();
    else if (swiped < -SWIPE_THRESHOLD) onhide();
  }

  // Svelte registers ontouchmove as passive, which can't preventDefault.
  function swipes(node: HTMLElement) {
    node.addEventListener('touchmove', touchMove, { passive: false });
    return { destroy: () => node.removeEventListener('touchmove', touchMove) };
  }
</script>

<div
  class="post"
  class:lead
  data-post={post.id}
  data-lies={post.id}
  ontouchstart={touchStart}
  ontouchend={touchEnd}
  ontouchcancel={touchEnd}
  use:swipes
>
  {#if offset !== 0}
    <span class="swipe" class:hides={offset < 0} class:ready={Math.abs(offset) > SWIPE_THRESHOLD}>
      <Icon name={offset < 0 ? 'eye-off' : 'inbox'} size={18} />
      {offset < 0 ? 'Hide' : saved ? 'Take out of Queue' : 'Save'}
    </span>
  {/if}
  <div class="row" class:settling style:transform={offset ? `translateX(${offset}px)` : undefined}>
    {@render start?.()}
    <svelte:element
      this={href ? 'a' : 'button'}
      {href}
      type={href ? undefined : 'button'}
      class="title"
      class:read
      class:new={isNew && !read}
      role={href ? undefined : 'button'}
      onclick={open}
    >
      {title}
    </svelte:element>
    <span class="aside">
      <span class="actions">
        <button
          type="button"
          onclick={onsave}
          title={saved ? 'Take out of Queue' : 'Save to Queue'}
          aria-label="{saved ? 'Take out of Queue' : 'Save to Queue'}: {title}"
        >
          <Icon name={saved ? 'x' : 'inbox'} size={16} />
        </button>
        <button type="button" onclick={onhide} title="Hide" aria-label="Hide: {title}">
          <Icon name="eye-off" size={16} />
        </button>
      </span>
      {#if saved}
        <span
          class="saved"
          class:archived
          title={archived ? 'Done, on your Shelf' : 'In your Queue'}
        >
          <Icon name={archived ? 'check' : 'inbox'} size={14} />
          <span class="visually-hidden">{archived ? 'Done, on your Shelf' : 'In your Queue'}</span>
        </span>
      {/if}
      <time
        datetime={new Date(post.publishedAt).toISOString()}
        title={new Date(post.publishedAt).toLocaleString()}>{postAge(post.publishedAt, now)}</time
      >
    </span>
  </div>
  {#if lead && post.warning}
    <p class="excerpt">{post.warning}</p>
  {:else if lead && (post.excerpt || post.image)}
    <!-- The title is the link; this is more to click. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="opening" onclick={onopen}>
      {#if post.excerpt}<p class="excerpt">{decodeEntities(post.excerpt)}</p>{/if}
      {#if post.image && post.image !== brokenImage}
        <img
          src={post.image}
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
          onerror={() => (brokenImage = post.image)}
        />
      {/if}
    </div>
  {/if}
</div>

<style>
  .post {
    position: relative;
    overflow-x: clip;
  }

  .row {
    position: relative;
    display: flex;
    align-items: baseline;
    gap: 0.625rem;
    padding: 0.4375rem 0;
  }

  .row.settling {
    transition: transform 0.2s ease-out;
  }

  .row > :global(.site-icon) {
    align-self: center;
  }

  .title {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: none;
    background: none;
    font: inherit;
    font-size: var(--text-md);
    line-height: var(--leading-snug);
    text-align: left;
    color: var(--color-text);
    text-decoration: none;
    overflow-wrap: anywhere;
    cursor: pointer;
    display: -webkit-box;
    overflow: hidden;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  .title:hover {
    text-decoration: underline;
    text-underline-offset: 0.15em;
  }

  .title:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
    border-radius: 4px;
  }

  .title.new {
    font-weight: var(--weight-semibold);
  }

  .title.read {
    color: var(--color-text-secondary);
  }

  /* Level with the title's first line. */
  .aside {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    flex-shrink: 0;
    gap: 0.5rem;
    height: 1lh;
    font-size: var(--text-md);
    line-height: var(--leading-snug);
    color: var(--color-text-secondary);
  }

  .aside time {
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }

  .saved {
    display: inline-flex;
    color: var(--color-primary);
  }

  .saved.archived {
    color: var(--color-text-secondary);
  }

  .actions {
    display: inline-flex;
    gap: 0.125rem;
    /* Taller than the line it's on. */
    margin-block: -0.375rem;
  }

  /* A card is too narrow to keep room for them: they lie over the title's end
     while it's pointed at. Not where a finger could land on them unseen. */
  @media (hover: hover) and (not (any-pointer: coarse)) {
    :global(html.new-design .cards) .aside {
      position: relative;
    }

    :global(html.new-design .cards) .actions {
      position: absolute;
      right: 100%;
      background: var(--color-bg);
    }

    :global(html.new-design .cards) .post:not(:hover, :has(.actions :focus)) .actions {
      opacity: 0;
    }
  }

  .actions button {
    display: inline-flex;
    padding: 0.375rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .actions button:hover {
    background: var(--color-bg-secondary);
    color: var(--color-text);
  }

  /* Away until pointed at, but always there for the keyboard and a screen reader. */
  .post:not(:hover, :focus-within) .actions {
    opacity: 0;
  }

  /* No pointer to rest on it: a swipe does this, and the buttons are for a screen reader. */
  @media (hover: none) {
    .actions,
    .post:focus-within .actions {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      opacity: 0;
    }

    .row {
      padding-block: 0.625rem;
    }
  }

  .opening {
    display: flex;
    align-items: flex-start;
    gap: 1rem;
    cursor: pointer;
  }

  .excerpt {
    flex: 1;
    min-width: 0;
    margin: 0 0 0.5rem;
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
    overflow-wrap: anywhere;
    display: -webkit-box;
    overflow: hidden;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
  }

  .opening img {
    flex-shrink: 0;
    width: 104px;
    height: 72px;
    margin-bottom: 0.5rem;
    border-radius: 6px;
    object-fit: cover;
    background: var(--color-bg-secondary);
  }

  .swipe {
    position: absolute;
    inset: 0 auto 0 0;
    display: flex;
    align-items: center;
    gap: 0.375rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .swipe.hides {
    inset: 0 0 0 auto;
    flex-direction: row-reverse;
  }

  .swipe.ready {
    color: var(--color-primary);
    font-weight: var(--weight-medium);
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  @media (prefers-reduced-motion: reduce) {
    .row.settling {
      transition: none;
    }
  }
</style>
