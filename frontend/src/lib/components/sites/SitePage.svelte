<script lang="ts">
  // A site's own page: its room, what's kept off the page, and all it has
  // posted, with what's hidden crossed out beside the reason.
  import { untrack } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { sitesStore } from '$lib/stores/sites.svelte';
  import { decodeEntities } from '$lib/utils/entities';
  import { safeHref } from '$lib/utils/sanitize';
  import { FEEDS_PATH } from '$lib/utils/viewNav';
  import {
    hiddenBy,
    MAX_RULES,
    postAge,
    ROOM_MEANINGS,
    ruleName,
    sameRule,
    type Site,
    type SiteRule,
  } from '$lib/utils/sites';
  import PostRow from './PostRow.svelte';
  import RoomControl from './RoomControl.svelte';
  import SiteIcon from './SiteIcon.svelte';
  import type { SiteActions } from './SitesView.svelte';

  interface Props {
    site: Site;
    now: number;
    marker: number | null;
    actions: SiteActions;
  }

  let { site, now, marker, actions }: Props = $props();

  let own = $derived(sitesStore.postsOf(site));
  let loading = $state(true);
  let stuck = $state(false);

  async function load(more: boolean) {
    const rkey = site.rkey;
    loading = true;
    stuck = false;
    const isThere = await sitesStore.loadPosts(rkey, more);
    if (rkey !== site.rkey) return;
    stuck = !isThere;
    loading = false;
  }

  let rkey = $derived(site.rkey);
  $effect(() => {
    void rkey;
    untrack(() => void load(false));
  });

  function removeRule(rule: SiteRule) {
    void sitesStore.setRules(
      site.rkey,
      site.rules.filter((r) => !sameRule(r, rule))
    );
  }
</script>

<div class="site-page">
  <a class="back" href={FEEDS_PATH}><Icon name="chevron-left" size={16} />All sites</a>
  <header>
    <SiteIcon {site} />
    <h2>{site.title}</h2>
    {#if site.siteUrl && safeHref(site.siteUrl)}
      <a class="quiet" href={safeHref(site.siteUrl)} target="_blank" rel="noopener">Visit site</a>
    {/if}
  </header>

  <section class="setting">
    <h3>How much to show in Feeds</h3>
    <RoomControl
      room={site.room}
      site={site.title}
      onchange={(room) => actions.setRoom(site, room)}
    />
    <p class="note" aria-live="polite">{ROOM_MEANINGS[site.room]}</p>
  </section>

  <section class="setting">
    <h3>Hidden posts</h3>
    <div class="rules">
      {#each site.rules as rule (ruleName(rule))}
        <span class="rule">
          {ruleName(rule)}
          <button
            type="button"
            aria-label="Stop hiding: {ruleName(rule)}"
            title="Show them again"
            onclick={() => removeRule(rule)}><Icon name="x" size={14} /></button
          >
        </span>
      {/each}
      {#if site.rules.length < MAX_RULES}
        <button type="button" class="quiet" onclick={() => actions.hideSome(site)}>
          {site.rules.length ? 'Hide some more…' : 'Hide some posts…'}
        </button>
      {/if}
    </div>
  </section>

  <h3 class="posts-heading">Posts</h3>
  {#each own.posts as post (post.id)}
    {@const reason = hiddenBy(site, post)}
    {#if reason}
      <div class="hidden-post" data-hidden-post={post.id}>
        <div class="hidden-text">
          <s>{decodeEntities(post.title)}</s>
          <span class="why"
            ><Icon name="eye-off" size={14} />{reason === 'hand'
              ? 'You hid this one'
              : ruleName(reason)}</span
          >
        </div>
        {#if reason === 'hand'}
          <button
            type="button"
            class="quiet"
            aria-label="Show {decodeEntities(post.title)}"
            onclick={() => void sitesStore.setHidden(site, post.id, false)}>Show</button
          >
        {/if}
        <span class="age">{postAge(post.publishedAt, now)}</span>
      </div>
    {:else}
      <PostRow
        {post}
        {now}
        isNew={marker !== null && post.publishedAt > marker}
        onopen={() => actions.open(site, post)}
        onsave={() => actions.save(site, post)}
        onhide={() => actions.hide(site, post)}
      />
    {/if}
  {:else}
    {#if !loading && !stuck}<p class="note">Nothing posted yet.</p>{/if}
  {/each}
  <div class="end">
    {#if stuck}
      <button type="button" class="quiet" onclick={() => void load(own.next !== null)}
        >Couldn’t get the rest. Try again</button
      >
    {:else if loading}
      <span class="note">Loading…</span>
    {:else if own.next !== null}
      <button type="button" class="quiet" onclick={() => void load(true)}>Older posts</button>
    {/if}
    <button type="button" class="quiet unfollow" onclick={() => actions.unfollow(site)}
      >Unfollow</button
    >
  </div>
</div>

<style>
  .site-page {
    padding: 0.5rem 1rem 1.5rem;
  }

  :global(html.new-design) .site-page {
    max-width: 50rem;
    margin: 0.25rem auto 1.5rem;
    padding: 1rem 1.25rem 1.5rem;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  .back {
    display: inline-flex;
    align-items: center;
    gap: 0.125rem;
    margin-left: -0.25rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    text-decoration: none;
  }

  .back:hover {
    color: var(--color-text);
  }

  header {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    margin: 0.75rem 0 1rem;
  }

  h2 {
    min-width: 0;
    margin: 0;
    font-size: var(--text-xl);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
  }

  header .quiet {
    margin-left: auto;
  }

  h3 {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
  }

  .setting {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    padding: 0.625rem 0;
    border-top: 1px solid var(--color-border);
  }

  /* Under the choices, so its length never moves them. */
  .setting .note {
    flex-basis: 100%;
    margin: 0;
  }

  .rules {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .rule {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.125rem 0.25rem 0.125rem 0.75rem;
    border-radius: 999px;
    background: var(--color-bg-secondary);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .rule button {
    display: inline-flex;
    padding: 0.375rem;
    border: none;
    border-radius: 999px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .rule button:hover {
    color: var(--color-text);
  }

  .quiet {
    flex-shrink: 0;
    padding: 0.25rem 0;
    border: none;
    background: none;
    font: inherit;
    font-size: var(--text-sm);
    color: var(--color-primary);
    text-decoration: none;
    cursor: pointer;
  }

  .quiet:hover {
    text-decoration: underline;
  }

  .posts-heading {
    padding: 0.75rem 0 0.25rem;
    border-top: 1px solid var(--color-border);
  }

  .hidden-post {
    display: flex;
    align-items: baseline;
    gap: 0.75rem;
    padding: 0.4375rem 0;
    color: var(--color-text-secondary);
  }

  .hidden-text {
    flex: 1;
    min-width: 0;
    font-size: var(--text-md);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
  }

  .why {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    margin-top: 0.125rem;
    font-size: var(--text-sm);
  }

  .age,
  .note {
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .end {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 1rem;
  }

  .unfollow {
    margin-left: auto;
    color: var(--color-error);
  }
</style>
