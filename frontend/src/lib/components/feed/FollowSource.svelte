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
  import { syncStore } from '$lib/stores/sync.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { api } from '$lib/services/api';
  import { addPublication, addWebFeed } from '$lib/services/addSource';
  import {
    findFollowing,
    followSiteKey,
    isPageKey,
    foundSourceFrom,
    readFoundSource,
    writeFoundSource,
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
  }

  let { url, siteName, authorName = '' }: Props = $props();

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
    if (!key || !pageUrl || !auth.isAuthenticated) return;
    if (untrack(() => findFollowing(subscriptionsStore.subscriptions, key))) return;
    const cached = readFoundSource(key);
    if (cached) {
      found = cached;
      return;
    }
    if (!syncStore.isOnline) return;
    let stale = false;
    api
      .discoverFeedsV2(pageUrl)
      .then((result) => {
        const answer = foundSourceFrom(result);
        writeFoundSource(key, answer);
        if (!stale) found = answer;
      })
      .catch(() => {
        // A site that won't answer (blocking automated readers, say) offers
        // nothing, and isn't asked again on every open.
        writeFoundSource(key, 'failed');
      });
    return () => {
      stale = true;
    };
  });

  async function follow() {
    if (!found || adding) return;
    adding = true;
    const name = label;
    try {
      const id = found.publication
        ? await addPublication(found.publication)
        : await addWebFeed(found.feedUrl!, {
            title: name,
            siteUrl: url ? new URL(url).origin : undefined,
          });
      const toastId = toastStore.add('');
      toastStore.update(
        toastId,
        'success',
        `Following ${name}. Its new posts will show up in Feeds.`,
        { label: 'Open', href: `/feeds?feed=${id}` }
      );
    } catch (e) {
      const toastId = toastStore.add('');
      toastStore.update(
        toastId,
        'error',
        e instanceof Error && e.message ? e.message : `Couldn't follow ${name}.`
      );
    } finally {
      adding = false;
    }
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
