<script lang="ts" module>
  // Collections whose name has been asked for, across remounts (the line
  // remounts each time the reader closes).
  const askedFor = new Set<string>();
  // Back from granting a provider's permission: reopen the dialog.
  const GRANT_PARAM = 'backing';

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
  // Whether all the reader's saves are linked to a Semble or Margin collection,
  // with the same controls a Shelf collection has for its own link: "Link to
  // Semble or Margin" while they aren't (they're private, so nothing more is
  // said), and "Linked to Semble, public" with Unlink once they are. It sits
  // under the switch on the Queue, and on the Shelf while Everything is open
  // (the Shelf's built-in collection, where a collection's own link would be).
  // Settings links here (`?backing`, which opens the dialog).
  // See docs/plans/EXTERNAL_BACKED_SAVES_PLAN.md.
  import { onDestroy, onMount } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import Icon from '$lib/components/Icon.svelte';
  import ShelfLinkDialog from '$lib/components/shelf/ShelfLinkDialog.svelte';
  import { untrack } from 'svelte';
  import { api } from '$lib/services/api';
  import { ownCollectionHref } from '$lib/services/rooms';
  import { auth } from '$lib/stores/auth.svelte';
  import { collectionsStore } from '$lib/stores/collections.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { formatResumeAt } from '$lib/utils/backingExport';
  import { formatRelativeTime } from '$lib/utils/date';
  import { integrationLabel } from '$lib/types';
  import { sharedPath } from '$lib/utils/viewNav';
  import { LINK_SAVES_HINT } from '$lib/constants/publicApps';

  // The page this line is on, where a provider's grant comes back to (with
  // `?backing`, which reopens the dialog).
  let {
    returnPath = '/saved',
    offer = true,
    linkOpen = $bindable(false),
  }: {
    returnPath?: string;
    /** Whether the link is offered here, or the page has it in a menu. */
    offer?: boolean;
    linkOpen?: boolean;
  } = $props();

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
          toastStore.add(''),
          'error',
          err instanceof Error && err.message ? err.message : "Couldn't change the copy."
        );
      else console.error('Failed to load the backing copy:', err);
    } finally {
      if (change) copyBusy = false;
    }
  }

  let busy = $state(false);

  // The page holds `linkOpen` and outlives this: it mustn't reopen on coming back.
  onDestroy(() => (linkOpen = false));

  async function unlink() {
    if (!linked || busy) return;
    const ok = confirm(
      `Unlink your saves from ${integrationLabel(linked.provider)}?\n\n` +
        'Both keep what they hold now, and your saves are private again. Changes stop flowing between them.'
    );
    if (!ok) return;
    busy = true;
    try {
      const res = await api.setBacking({ action: 'disable' });
      saveBackingStore.set(res.backing);
      void savesStore.load().catch(() => {});
    } catch (err) {
      toastStore.update(
        toastStore.add(''),
        'error',
        err instanceof Error && err.message ? err.message : "Couldn't unlink your saves."
      );
    } finally {
      busy = false;
    }
  }

  function openFromParam() {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(GRANT_PARAM)) return;
    url.searchParams.delete(GRANT_PARAM);
    // SvelteKit's, so `page.url` drops it too: a page that builds its next
    // URL from it (the Shelf's collection chips) mustn't put it back.
    replaceState(url, page.state);
    // Only when it's known to be unlinked: a failed read isn't "private".
    if (saveBackingStore.backing?.provider === 'skyreader') linkOpen = true;
  }

  onMount(() => {
    // Re-read on each mount: one line, and every Queue load moves the sync time on.
    if (!syncStore.isOnline) return;
    void saveBackingStore.load().then(openFromParam);
  });

  // Asked for while already here (the private-space dialog's "Link to Semble
  // or Margin", chosen on the Queue): the mount has passed, so open it now.
  $effect(() => {
    if (!page.url.searchParams.has(GRANT_PARAM)) return;
    untrack(() => {
      if (syncStore.isOnline) void saveBackingStore.load().then(openFromParam);
    });
  });
</script>

{#snippet offerLine()}
  <div class="queue-backing">
    <button
      class="text-btn"
      onclick={() => (linkOpen = true)}
      disabled={!syncStore.isOnline}
      aria-haspopup="dialog"
    >
      <Icon name="link" size={14} />
      Link to Semble or Margin
    </button>
    <span>{LINK_SAVES_HINT}</span>
  </div>
{/snippet}

{#if linked}
  <div class="queue-backing linked">
    <p class="what">
      <Icon name="link" size={13} />
      <span aria-live="polite">
        Linked to
        <a
          href={ownCollectionHref(linked.collectionUri, auth.user)}
          target="_blank"
          rel="noopener noreferrer">{integrationLabel(linked.provider)}</a
        >{#if collectionName}&nbsp;· {collectionName}{/if}, public.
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
      <button class="text-btn" onclick={unlink} disabled={busy || !syncStore.isOnline}
        >Unlink</button
      >
    </div>
  </div>
{:else if backing && offer}
  {@render offerLine()}
{:else if offer && !saveBackingStore.loaded && syncStore.isOnline}
  <!-- Holds the line's height while it loads, so what's below doesn't jump. -->
  <div class="slot" aria-hidden="true">{@render offerLine()}</div>
{/if}

<ShelfLinkDialog
  open={linkOpen}
  everything
  returnUrl="{returnPath}{returnPath.includes('?') ? '&' : '?'}{GRANT_PARAM}"
  onclose={() => {
    linkOpen = false;
    if (saveBackingStore.backing?.provider !== 'skyreader') void refreshCopy();
  }}
/>

<style>
  .queue-backing {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.375rem;
    margin: -0.25rem 0 0.5rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  /* The link icon sits on the content edge, under the switch's: the button's
     own padding hangs out to the left, as its hover background. */
  .queue-backing:not(.linked) > .text-btn {
    margin-left: -0.5rem;
  }

  /* Linked: the icon hangs in the line's left indent, so the words wrap under
     themselves rather than under it. The actions follow on the same line when
     there's room, else on the next; either way a button's padding hangs out to
     the left, so its word starts under the line's words. */
  .queue-backing.linked {
    position: relative;
    /* With the button's padding hung out, this leaves the words as far from
       the first action as the actions are from each other. */
    gap: 0 1rem;
    padding-left: calc(13px + 0.375rem);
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

  .queue-backing :global(svg) {
    flex-shrink: 0;
  }

  .queue-backing a {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .queue-backing a.text-btn {
    text-decoration: none;
  }

  /* The line itself, unseen, while the backing loads: the hint wraps on a phone. */
  .slot {
    visibility: hidden;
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
