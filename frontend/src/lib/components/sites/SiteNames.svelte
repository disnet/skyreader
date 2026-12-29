<script lang="ts">
  // The page folded down to its sites, by name: how much room each one gets,
  // and where one with none is found again.
  import { visiblePosts, postAge, sitesByName, type Site } from '$lib/utils/sites';
  import RoomControl from './RoomControl.svelte';
  import SiteIcon from './SiteIcon.svelte';
  import type { SiteActions } from './SitesView.svelte';

  interface Props {
    sites: Site[];
    now: number;
    actions: SiteActions;
  }

  let { sites, now, actions }: Props = $props();
</script>

<p>
  How much of each one to show in Feeds. A line is its newest title, Some is three, and Lots adds a
  picture and opening lines.
</p>
<ul>
  {#each sitesByName(sites) as site (site.rkey)}
    {@const latest = visiblePosts(site)[0]}
    <li class:away={site.room === 0} data-site-name={site.rkey}>
      <a href={actions.pathTo(site)}>
        <SiteIcon {site} />
        <span class="name">{site.title}</span>
        <span class="latest">{latest ? postAge(latest.publishedAt, now) : ''}</span>
      </a>
      <RoomControl
        room={site.room}
        site={site.title}
        onchange={(room) => actions.setRoom(site, room)}
      />
    </li>
  {/each}
</ul>

<style>
  p {
    margin: 0 0 0.5rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.5rem 0;
    border-bottom: 1px solid var(--color-border);
  }

  a {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 0.625rem;
    min-width: 0;
    font-size: var(--text-md);
    color: var(--color-text);
    text-decoration: none;
  }

  .away a {
    color: var(--color-text-secondary);
  }

  a:hover .name {
    text-decoration: underline;
    text-underline-offset: 0.15em;
  }

  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .latest {
    flex-shrink: 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  /* Side by side, a phone leaves the name no room. */
  @media (--shell-mobile) {
    li {
      flex-direction: column;
      align-items: stretch;
      gap: 0.375rem;
    }

    .latest {
      margin-left: auto;
    }
  }
</style>
