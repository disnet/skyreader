<script lang="ts" module>
  // Collections whose name has been asked for, across remounts (the line
  // remounts each time the reader closes).
  const askedFor = new Set<string>();

  import type { BackingCopyStatus } from '$lib/services/api';
  // The background copy's last answer, across remounts: asked again only for
  // another collection, after a minute, or on a change, not each time the
  // reader closes.
  const held = $state<{
    uri: string | null;
    copy: BackingCopyStatus | null;
    uncopied: number;
    at: number;
  }>({ uri: null, copy: null, uncopied: 0, at: 0 });
  // Only the newest answer lands, so a slow status read can't undo a Pause.
  let copyRequest = 0;
</script>

<script lang="ts">
  // Under Everything while it's public: where its saves are kept (the save backing),
  // how the copy of the ones already here is going, and when it last synced. Nothing
  // while it's private. Who can see it is asked beside its name (WhoCanSee).
  // See docs/plans/EXTERNAL_BACKED_SAVES_PLAN.md.
  import Icon from '$lib/components/Icon.svelte';
  import { untrack } from 'svelte';
  import { api } from '$lib/services/api';
  import { ownCollectionHref } from '$lib/services/rooms';
  import { auth } from '$lib/stores/auth.svelte';
  import { collectionsStore } from '$lib/stores/collections.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { formatResumeAt } from '$lib/utils/backingExport';
  import { formatRelativeTime } from '$lib/utils/date';
  import { integrationLabel } from '$lib/types';
  import { sharedPath } from '$lib/utils/viewNav';

  let backing = $derived(saveBackingStore.backing);
  let linked = $derived(backing && backing.provider !== 'skyreader' ? backing : null);
  let collectionName = $derived(
    linked
      ? collectionsStore.collections[linked.provider].find((c) => c.uri === linked.collectionUri)
          ?.name || null
      : null
  );

  // The collection's name comes from the reader's list over there; ask once
  // per collection.
  $effect(() => {
    if (!linked || collectionName || askedFor.has(linked.collectionUri)) return;
    askedFor.add(linked.collectionUri);
    void collectionsStore.loadAndRefresh(linked.provider);
  });

  // The background copy of the saves already here into the collection.
  let mine = $derived(!!linked && held.uri === linked.collectionUri);
  let copy = $derived(mine ? held.copy : null);
  let uncopied = $derived(mine ? held.uncopied : 0);
  let copyBusy = $state(false);
  $effect(() => {
    const uri = linked?.collectionUri ?? null;
    // Private again: what's held says nothing about the next time.
    if (backing && !uri) untrack(() => (held.uri = null));
    if (!uri || !syncStore.isOnline) return;
    const fresh = untrack(() => held.uri === uri && Date.now() - held.at < 60_000);
    if (!fresh) void refreshCopy();
  });

  async function refreshCopy(
    action: 'copyStatus' | 'pauseCopy' | 'resumeCopy' | 'copyLibrary' = 'copyStatus'
  ) {
    const uri = untrack(() => linked?.collectionUri ?? null);
    if (!uri) return;
    const request = ++copyRequest;
    const change = action !== 'copyStatus';
    if (change) copyBusy = true;
    // Asked about now, so a remount meanwhile doesn't ask again.
    untrack(() => {
      if (held.uri !== uri) Object.assign(held, { uri, copy: null, uncopied: 0 });
      held.at = Date.now();
    });
    try {
      const next = await api.backingCopy(action);
      if (request === copyRequest)
        Object.assign(held, { uri, copy: next.copy, uncopied: next.uncopied, at: Date.now() });
    } catch (err) {
      if (change)
        toastStore.update(
          toastStore.add('', 'shelf'),
          'error',
          err instanceof Error && err.message ? err.message : "Couldn't change the copy."
        );
      else console.error('Failed to load the backing copy:', err);
    } finally {
      if (change) copyBusy = false;
    }
  }
</script>

{#if linked}
  <div class="everything-public">
    <p class="what">
      <Icon name="globe" size={13} />
      <span aria-live="polite">
        On <a
          href={ownCollectionHref(linked.collectionUri, auth.user)}
          target="_blank"
          rel="noopener noreferrer">{integrationLabel(linked.provider)}</a
        >{#if collectionName}&nbsp;· {collectionName}{/if}.
        {#if copy?.paused}
          Copying paused, {copy.pending.toLocaleString()} to go.
        {:else if copy?.stalled}
          {copy.pending.toLocaleString()} not in it yet. Copying stopped, often because you need to sign
          in again; coming back here tries again.
        {:else if copy}
          Copying {copy.pending.toLocaleString()}
          {copy.pending === 1 ? 'save' : 'saves'} in{#if copy.resumesAt}, again around {formatResumeAt(
              new Date(copy.resumesAt)
            )}{/if}.
        {:else if uncopied > 0}
          {uncopied.toLocaleString()} not in it yet.
        {:else if saveBackingStore.lastSync}
          Synced {formatRelativeTime(saveBackingStore.lastSync)}.
        {/if}
      </span>
    </p>
    <div class="actions">
      {#if copy?.paused}
        <button
          class="text-btn"
          disabled={copyBusy || !syncStore.isOnline}
          onclick={() => refreshCopy('resumeCopy')}>Resume</button
        >
      {:else if copy && !copy.stalled}
        <button
          class="text-btn"
          disabled={copyBusy || !syncStore.isOnline}
          onclick={() => refreshCopy('pauseCopy')}>Pause</button
        >
      {:else if uncopied > 0}
        <button
          class="text-btn"
          disabled={copyBusy || !syncStore.isOnline}
          onclick={() => refreshCopy('copyLibrary')}>Copy them in</button
        >
      {/if}
      <a class="text-btn" href={sharedPath(linked.collectionUri)}> Who’s reading along </a>
    </div>
  </div>
{/if}

<style>
  /* The icon hangs in the line's left indent, so the words wrap under themselves
     rather than under it. The actions follow on the same line when there's room,
     else on the next; either way a button's padding hangs out to the left, so its
     word starts under the line's words. */
  .everything-public {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 1rem;
    padding-left: calc(13px + 0.375rem);
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .what {
    flex: 0 1 auto;
    min-width: 0;
    /* A collection name with no spaces wraps rather than widening the page. */
    overflow-wrap: anywhere;
    margin: 0;
    padding: 0.375rem 0;
    line-height: 1.4;
  }

  .what :global(svg) {
    position: absolute;
    left: 0;
    margin-top: calc((1.4em - 13px) / 2);
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    margin-left: -0.5rem;
  }

  .everything-public :global(svg) {
    flex-shrink: 0;
  }

  .everything-public a {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .everything-public a.text-btn {
    text-decoration: none;
  }

  .text-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.375rem 0.5rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    /* Set, so a link and a button are the same height, and the slot's. */
    line-height: 1.4;
    cursor: pointer;
  }

  .text-btn:hover:not(:disabled) {
    color: var(--color-text);
    background: var(--color-bg-secondary);
  }

  .text-btn:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .text-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
