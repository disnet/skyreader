<script lang="ts">
  // Follow where a save came from, from the reader's title area: the gentlest
  // way from read-it-later into following. Saving is what a new reader already
  // does; this turns a site they keep saving from into a source with one tap.
  //
  // An Atmosphere publication comes first when the page has one, then the
  // site's web feed. Nothing shows until discovery has answered, nor when it
  // finds nothing, so a page with no feed leaves the title area as it was. What
  // discovery found is remembered per site on this device (utils/followSource),
  // so opening more saves from the same site doesn't ask again.
  import { untrack } from 'svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { followFoundSource, lookUpFoundSource } from '$lib/services/addSource';
  import {
    findFollowing,
    followSiteKey,
    isPageKey,
    readFoundSource,
    type FoundSource,
  } from '$lib/utils/followSource';
  import Icon from '$lib/components/Icon.svelte';

  interface Props {
    /** The saved page's link. */
    url: string | null | undefined;
    /** What to call the site when it isn't a publication: its domain, say. */
    siteName: string;
    /** The page's author or channel, named instead of the host where the host
        is shared by everyone (a YouTube video, a GitHub repo). */
    authorName?: string;
    /** Only a picture of the page: say what's known, and look nothing up. */
    still?: boolean;
  }

  let { url, siteName, authorName = '', still = false }: Props = $props();

  let siteKey = $derived(followSiteKey(url));
  let found = $state<FoundSource | null>(null);
  let adding = $state(false);

  let following = $derived(
    siteKey ? findFollowing(subscriptionsStore.subscriptions, siteKey, found) : undefined
  );

  let label = $derived(
    found?.publication?.name ||
      (siteKey && isPageKey(siteKey) ? authorName || 'this source' : siteName)
  );

  // Look the site up once per page. Following it already needs no lookup.
  $effect(() => {
    const key = siteKey;
    const pageUrl = url;
    found = null;
    adding = false;
    if (!key || !pageUrl || !auth.isAuthenticated) return;
    if (untrack(() => findFollowing(subscriptionsStore.subscriptions, key))) return;
    if (still) {
      found = readFoundSource(key) ?? null;
      return;
    }
    let stale = false;
    void lookUpFoundSource(key, pageUrl).then((answer) => {
      if (!stale) found = answer;
    });
    return () => {
      stale = true;
    };
  });

  async function follow() {
    if (!found || adding || !url) return;
    adding = true;
    await followFoundSource(found, label, url);
    adding = false;
  }
</script>

{#if following}
  <a
    class="follow-source following"
    href="/feeds?feed={following.id}"
    aria-label={`Following ${following.customTitle || following.title}`}
  >
    <Icon name="check" size={12} />
    Following
  </a>
{:else if found && (found.publication || found.feedUrl)}
  <button
    type="button"
    class="follow-source"
    onclick={follow}
    disabled={adding}
    title={`New posts from ${label} will show up in Feeds`}
  >
    <Icon name="plus" size={12} />
    {adding ? 'Following…' : `Follow ${label}`}
  </button>
{/if}

<style>
  /* A quiet pill in the meta line: secondary ink until it's wanted, the one
     blue on hover. Flat, like everything in the reading column. */
  .follow-source {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    max-width: 100%;
    padding: 0.125rem 0.5rem;
    font: inherit;
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
    line-height: 1.5;
    color: var(--color-text-secondary);
    background: none;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    text-decoration: none;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
    transition:
      color 0.15s ease,
      border-color 0.15s ease;
  }

  .follow-source:hover:not(:disabled) {
    color: var(--color-primary, #0066cc);
    border-color: var(--color-primary, #0066cc);
  }

  .follow-source:focus-visible {
    outline: 2px solid var(--color-primary, #0066cc);
    outline-offset: 2px;
  }

  .follow-source:disabled {
    cursor: default;
    opacity: 0.7;
  }

  .follow-source.following {
    border-color: transparent;
    padding-left: 0;
    padding-right: 0;
  }

  /* A bigger target for a finger, same look. */
  @media (hover: none) and (pointer: coarse) {
    .follow-source {
      padding-top: 0.3125rem;
      padding-bottom: 0.3125rem;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .follow-source {
      transition: none;
    }
  }
</style>
