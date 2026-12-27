<script lang="ts">
  // A site on the page, with as many of its latest posts as it has room for.
  import { rowSpan } from '$lib/actions/row-span';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import { postsInRoom, visiblePosts, type Site } from '$lib/utils/sites';
  import PostRow from './PostRow.svelte';
  import SiteIcon from './SiteIcon.svelte';
  import type { SiteActions } from './SitesView.svelte';

  interface Props {
    site: Site;
    now: number;
    /** When the last visit ended. */
    marker: number | null;
    actions: SiteActions;
  }

  let { site, now, marker, actions }: Props = $props();

  let posts = $derived(visiblePosts(site).slice(0, postsInRoom(site.room)));
</script>

{#snippet name()}
  <a class="line-icon" href={actions.pathTo(site)} aria-label={site.title} title={site.title}
    ><SiteIcon {site} /></a
  >
{/snippet}

{#snippet menu()}
  <span class="menu"><PopoverMenu items={actions.menu(site)} label="More for {site.title}" /></span>
{/snippet}

<section
  class="site"
  class:line={site.room === 1}
  aria-label={site.title}
  data-site={site.rkey}
  use:rowSpan={16}
>
  {#if site.room > 1}
    <header>
      <a class="name" href={actions.pathTo(site)}><SiteIcon {site} /><span>{site.title}</span></a>
      {@render menu()}
    </header>
  {/if}
  {#each posts as post, i (post.id)}
    <PostRow
      {post}
      {now}
      isNew={marker !== null && post.publishedAt > marker}
      lead={site.room === 3 && i === 0}
      start={site.room === 1 ? name : undefined}
      onopen={() => actions.open(site, post)}
      onsave={() => actions.save(site, post)}
      onhide={() => actions.hide(site, post)}
    />
  {/each}
  {#if site.room === 1}{@render menu()}{/if}
</section>

<style>
  .site {
    padding: 0.5rem 0.875rem;
    border: 1px solid var(--color-border);
    border-radius: 10px;
  }

  :global(html.new-design) .site {
    border-color: transparent;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  .site.line {
    display: flex;
    gap: 0.625rem;
    padding-block: 0.125rem;
  }

  .site.line > :global(.post) {
    flex: 1;
    min-width: 0;
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .name {
    display: inline-flex;
    align-items: center;
    gap: 0.625rem;
    min-width: 0;
    padding-block: 0.25rem;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    color: var(--color-text-secondary);
    text-decoration: none;
  }

  .name span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name:hover {
    color: var(--color-text);
  }

  .line-icon {
    align-self: center;
    display: inline-flex;
    /* A bigger target than the icon. */
    margin: -0.5rem;
    padding: 0.5rem;
  }

  .menu {
    display: inline-flex;
    align-self: center;
    flex-shrink: 0;
    margin: -0.25rem -0.5rem -0.25rem 0;
  }
</style>
