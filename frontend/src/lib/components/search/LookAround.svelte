<script lang="ts">
  // What Search shows before anything is typed (the new design): what was looked for
  // lately, and the parts of the app that have no place in the bar. A new view goes here.
  import Icon, { type IconName } from '$lib/components/Icon.svelte';
  import { goto } from '$app/navigation';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { searchStore } from '$lib/stores/search.svelte';

  interface Props {
    /** One of the recent searches was chosen. */
    onsearch: (query: string) => void;
  }

  let { onsearch }: Props = $props();

  const count = (n: number, one: string, many: string) =>
    `${n.toLocaleString()} ${n === 1 ? one : many}`;

  let passages = $derived(itemLabelsStore.allHighlights);
  let pieces = $derived(new Set(passages.map((p) => itemLabelsStore.canonicalKey(p.itemKey))).size);

  let views = $derived<{ name: string; about: string; href: string; icon: IconName }[]>([
    {
      name: 'Highlights',
      about: passages.length
        ? `${count(passages.length, 'passage', 'passages')} from ${count(pieces, 'piece', 'pieces')}`
        : 'Passages you mark as you read',
      href: '/highlights',
      icon: 'highlighter',
    },
    ...(passages.length
      ? [
          {
            name: 'Look back',
            about: 'A few old passages at a time',
            href: '/highlights/review',
            icon: 'quote' as const,
          },
        ]
      : []),
    ...(preferences.linkblogDisabled
      ? []
      : [
          {
            name: 'Linkblog',
            about: 'What you share, with your own words',
            href: '/linkblog',
            icon: 'share' as const,
          },
        ]),
    { name: 'Discover', about: 'Things to follow', href: '/discover', icon: 'users' },
  ]);

  // In place of search in the history, so Back goes to the page it was opened over.
  function leaveFor(e: MouseEvent, href: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    void goto(href, { replaceState: true });
  }
</script>

{#if searchStore.recent.length > 0}
  <section aria-labelledby="recent-searches">
    <div class="head">
      <h2 id="recent-searches">Recent</h2>
      <button
        class="clear"
        aria-label="Clear recent searches"
        onclick={() => searchStore.forgetRecent()}>Clear</button
      >
    </div>
    <ul class="recent">
      {#each searchStore.recent as query (query)}
        <li><button onclick={() => onsearch(query)}>{query}</button></li>
      {/each}
    </ul>
  </section>
{/if}

<section aria-labelledby="look-around">
  <div class="head"><h2 id="look-around">Look around</h2></div>
  <ul class="views">
    {#each views as { name, about, href, icon } (href)}
      <li>
        <a {href} onclick={(e) => leaveFor(e, href)}>
          <span class="mark"><Icon name={icon} size={18} /></span>
          <span class="words">
            <span class="name">{name}</span>
            <span class="about">{about}</span>
          </span>
          <Icon name="chevron-right" size={16} />
        </a>
      </li>
    {/each}
  </ul>
</section>

<style>
  section {
    margin: 1rem 0 1.25rem;
  }

  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0 0.25rem;
  }

  h2 {
    margin: 0 0 0.5rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  button {
    border: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    cursor: pointer;
  }

  .clear {
    padding: 0.25rem 0;
    color: var(--color-primary);
    font-size: var(--text-sm);
  }

  .recent {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .recent li {
    max-width: 100%;
  }

  .recent button {
    max-width: 100%;
    padding: 0.4375rem 0.875rem;
    overflow: hidden;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    background: var(--color-bg);
    font-size: var(--text-md);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .views {
    overflow: hidden;
    border-radius: 14px;
    background: var(--color-bg);
  }

  .views a {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-height: 3.5rem;
    padding: 0.5rem 0.875rem;
    color: var(--color-text-secondary);
    text-decoration: none;
  }

  .views li + li a {
    border-top: 1px solid var(--color-border);
  }

  .mark {
    display: flex;
    color: var(--color-text);
  }

  .words {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }

  .name {
    color: var(--color-text);
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
  }

  .about {
    font-size: var(--text-sm);
  }

  a:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  @media (hover: hover) {
    .views a:hover {
      background: var(--color-bg-hover, rgba(0, 0, 0, 0.03));
    }

    .recent button:hover {
      border-color: var(--color-primary);
      color: var(--color-primary);
    }
  }
</style>
