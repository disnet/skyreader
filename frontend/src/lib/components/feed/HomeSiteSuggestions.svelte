<script lang="ts">
  // Home's "Authors and publications you frequently read": the next step from read-it-later into
  // following. A site the reader has saved from three or more times but doesn't
  // follow is offered with one-tap Follow, an Atmosphere publication ahead of
  // its web feed, like the reader's Follow button. Quiet by design: at most
  // three sites, only ones discovery found something to follow on, each
  // dismissible for good, and "Not now" hides the card for a month.
  import { auth } from '$lib/stores/auth.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { followFoundSource, lookUpFoundSource } from '$lib/services/addSource';
  import { getFaviconUrl } from '$lib/utils/favicon';
  import {
    SNOOZE_MS,
    readDismissState,
    siteCandidates,
    writeDismissState,
    type SiteCandidate,
  } from '$lib/utils/saveSiteSuggestions';
  import { findFollowing, readFoundSource, type FoundSource } from '$lib/utils/followSource';
  import Icon from '$lib/components/Icon.svelte';

  interface Props {
    /**
     * Right after a Pocket or Instapaper import (ImportSavesModal): the sites
     * that show up most in what came over, a few more of them, and no "Not now",
     * since the reader is looking at exactly this.
     */
    afterImport?: boolean;
    /** Only these saves count (the import's new ones), not the whole Library. */
    onlyRkeys?: string[];
  }

  let { afterImport = false, onlyRkeys }: Props = $props();
  let onlySet = $derived(onlyRkeys ? new Set(onlyRkeys) : null);
  let counted = $derived(
    onlySet ? savesStore.articles.filter((a) => onlySet.has(a.rkey)) : savesStore.articles
  );

  /** Sites shown at once. */
  let SHOWN = $derived(afterImport ? 5 : 3);
  /** Sites asked about over the network per visit; remembered ones are free. */
  let LOOKUPS = $derived(afterImport ? 12 : 6);
  let titleId = $derived(afterImport ? 'import-site-suggestions-title' : 'site-suggestions-title');

  let did = $derived(auth.user?.did ?? '');
  let dismissState = $state({ dismissed: [] as string[], snoozedUntil: 0 });
  $effect(() => {
    dismissState = did ? readDismissState(did) : { dismissed: [], snoozedUntil: 0 };
  });
  let dismissed = $derived(new Set(dismissState.dismissed));
  let snoozed = $derived(!afterImport && dismissState.snoozedUntil > Date.now());

  let candidates = $derived(
    auth.isAuthenticated && did && !snoozed
      ? siteCandidates(counted, subscriptionsStore.subscriptions, dismissed)
      : []
  );

  // What discovery found per site key; absent until looked up, null for nothing.
  let found = $state<Record<string, FoundSource | null>>({});
  let adding = $state<string | null>(null);
  // Plain bookkeeping for the lookups, not shown, so not reactive.
  const inFlight = new Set<string>();
  let networkLookups = 0;

  interface Row {
    candidate: SiteCandidate;
    source: FoundSource;
    name: string;
  }

  let rows = $derived(
    candidates
      .flatMap((candidate): Row[] => {
        const source = found[candidate.key];
        if (!source || !(source.publication || source.feedUrl)) return [];
        // Followed by what was found here, though the site key didn't match
        // (a feed on another host, a publication's own domain).
        if (findFollowing(subscriptionsStore.subscriptions, candidate.key, source)) return [];
        return [{ candidate, source, name: source.publication?.name || candidate.domain }];
      })
      .slice(0, SHOWN)
  );

  // Look candidates up, most saved first, until there are enough to show:
  // what this device remembers at once, the rest one request at a time, at most
  // LOOKUPS a visit. A lookup in flight is never sent twice, however often the
  // saves list changes underneath (it does, a lot, while the app starts).
  $effect(() => {
    const list = candidates;
    const online = syncStore.isOnline;
    if (rows.length >= SHOWN) return;
    const known = { ...found };
    let changed = false;
    const toFetch: SiteCandidate[] = [];
    for (const c of list) {
      if (c.key in known || inFlight.has(c.key)) continue;
      const cached = readFoundSource(c.key);
      if (cached) {
        known[c.key] = cached;
        changed = true;
      } else {
        toFetch.push(c);
      }
    }
    if (changed) found = known;
    if (!online) return;
    void (async () => {
      for (const c of toFetch) {
        if (networkLookups >= LOOKUPS || inFlight.has(c.key)) continue;
        if (rows.length >= SHOWN) return;
        inFlight.add(c.key);
        networkLookups++;
        try {
          const answer = await lookUpFoundSource(c.key, c.sampleUrl);
          found = { ...found, [c.key]: answer };
        } finally {
          inFlight.delete(c.key);
        }
      }
    })();
  });

  async function follow(row: Row) {
    if (adding) return;
    adding = row.candidate.key;
    await followFoundSource(row.source, row.name, row.candidate.sampleUrl);
    adding = null;
  }

  function dismiss(key: string) {
    dismissState = { ...dismissState, dismissed: [...dismissState.dismissed, key] };
    if (did) writeDismissState(did, dismissState);
  }

  function snooze() {
    dismissState = { ...dismissState, snoozedUntil: Date.now() + SNOOZE_MS };
    if (did) writeDismissState(did, dismissState);
  }

  function savesLabel(n: number): string {
    return `${n} saves`;
  }
</script>

{#if rows.length > 0}
  <section class="site-suggestions" class:after-import={afterImport} aria-labelledby={titleId}>
    <div class="head">
      <h2 id={titleId}>
        {afterImport
          ? 'Sites that show up most in what you imported'
          : 'Authors and publications you frequently read'}
      </h2>
      {#if !afterImport}
        <button type="button" class="not-now" onclick={snooze}>Not now</button>
      {/if}
    </div>
    <p class="lede">
      Follow an author or publication and get all their new posts in the Feeds list.
    </p>
    <ul class="rows">
      {#each rows as row (row.candidate.key)}
        <li class="row">
          <img class="favicon" src={getFaviconUrl(row.candidate.sampleUrl)} alt="" loading="lazy" />
          <span class="text">
            <span class="name">{row.name}</span>
            <span class="meta">{savesLabel(row.candidate.count)}</span>
          </span>
          <button
            type="button"
            class="follow"
            aria-disabled={adding !== null}
            onclick={() => follow(row)}
            aria-label={adding === row.candidate.key
              ? `Following ${row.name}`
              : `Follow ${row.name}`}
          >
            <Icon name="plus" size={14} />
            {adding === row.candidate.key ? 'Following…' : 'Follow'}
          </button>
          <button
            type="button"
            class="dismiss"
            onclick={() => dismiss(row.candidate.key)}
            aria-label={`Don't suggest ${row.name} again`}
            title="Don't suggest this again"
          >
            <Icon name="x" size={14} />
          </button>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  /* A standing offer on the page, flat: a hairline box, no shadow, the one
     blue only on what you can press. */
  .site-suggestions {
    max-width: 36rem;
    margin: 0.5rem 0.25rem 1.5rem;
    padding: 1rem 1.125rem 0.5rem;
    border: 1px solid var(--color-border);
    border-radius: 10px;
  }

  .site-suggestions.after-import {
    max-width: none;
    margin: 1.25rem 0 0;
  }

  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }

  h2 {
    margin: 0;
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
    color: var(--color-text);
  }

  .lede {
    margin: 0.25rem 0 0.5rem;
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
  }

  .not-now {
    padding: 0.25rem 0;
    font: inherit;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    background: none;
    border: none;
    cursor: pointer;
  }

  .not-now:hover {
    color: var(--color-text);
  }

  .rows {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem 0;
  }

  .row + .row {
    border-top: 1px solid var(--color-border);
  }

  .favicon {
    flex: none;
    width: 16px;
    height: 16px;
    border-radius: 3px;
  }

  .text {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }

  .name {
    overflow: hidden;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    color: var(--color-text);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .meta {
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .follow {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 0.25rem;
    padding: 0.3125rem 0.75rem;
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-primary);
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 999px;
    cursor: pointer;
  }

  .follow:hover:not([aria-disabled='true']) {
    border-color: var(--color-primary);
  }

  .follow[aria-disabled='true'] {
    cursor: default;
    opacity: 0.7;
  }

  .dismiss {
    display: inline-flex;
    flex: none;
    padding: 0.375rem;
    color: var(--color-text-secondary);
    background: none;
    border: none;
    border-radius: 6px;
    cursor: pointer;
  }

  .dismiss:hover {
    color: var(--color-text);
    background: var(--color-bg-secondary);
  }

  .follow:focus-visible,
  .dismiss:focus-visible,
  .not-now:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
</style>
