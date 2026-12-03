<script lang="ts" module>
  // Collections whose name has been asked for, across remounts (the line
  // remounts each time the reader closes).
  const askedFor = new Set<string>();
  // Back from granting a provider's permission: reopen the dialog.
  const GRANT_PARAM = 'backing';
</script>

<script lang="ts">
  // Where the reader's saves live, on one quiet line under the Library row: in
  // their private Atmospheric backup, or linked to a Semble/Margin collection
  // (public), the way an opened Shelf collection says it's linked. It covers
  // every save, and sits on the Queue and on the Shelf while Everything is open
  // (the Shelf's built-in collection, where a collection's own link would be). The row
  // opens the backing picker in a dialog, the one place this is chosen; Settings
  // links here (`/saved?backing`).
  // See docs/plans/EXTERNAL_BACKED_SAVES_PLAN.md.
  import { onMount } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import Icon from '$lib/components/Icon.svelte';
  import Modal from '$lib/components/common/Modal.svelte';
  import SaveBackingPicker from '$lib/components/settings/SaveBackingPicker.svelte';
  import { collectionsStore } from '$lib/stores/collections.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { formatRelativeTime } from '$lib/utils/date';
  import type { SaveBacking } from '$lib/types';
  import { integrationLabel } from '$lib/types';

  // The page this line is on, where a provider's or the backup's grant comes
  // back to (with `?backing`, which reopens the dialog).
  let { returnPath = '/saved' }: { returnPath?: string } = $props();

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

  let open = $state(false);
  let busy = $state(false);
  // The picker's own copy, seeded from the store each time the dialog opens.
  let draft = $state<SaveBacking>({ provider: 'skyreader' });

  function openDialog() {
    draft = backing ?? { provider: 'skyreader' };
    open = true;
  }

  onMount(() => {
    // Re-read on each mount: one row, and every Queue load moves the sync time on.
    if (!syncStore.isOnline) return;
    void saveBackingStore.load().then(() => {
      const url = new URL(window.location.href);
      if (!url.searchParams.has(GRANT_PARAM)) return;
      url.searchParams.delete(GRANT_PARAM);
      // SvelteKit's, so `page.url` drops it too: a page that builds its next
      // URL from it (the Shelf's collection chips) mustn't put it back.
      replaceState(url, page.state);
      openDialog();
    });
  });
</script>

{#if backing}
  <!-- One row: where the Queue lives on the left, what that means on the right.
       The whole row opens the dialog, which also links out to the collection. -->
  <div class="queue-backing">
    <button
      class="backing-btn"
      aria-haspopup="dialog"
      aria-label={linked
        ? `Linked to ${integrationLabel(linked.provider)}${collectionName ? ` · ${collectionName}` : ''}, public.${saveBackingStore.lastSync ? ` Synced ${formatRelativeTime(saveBackingStore.lastSync)}.` : ''} Change where your saves live`
        : 'Private. Change where your saves live'}
      onclick={openDialog}
    >
      {#if linked}
        <Icon name="link" size={13} />
        <span class="where"
          ><span class="wide">Linked to&nbsp;</span>{integrationLabel(
            linked.provider
          )}{#if collectionName}&nbsp;· {collectionName}{/if}</span
        >
        <span class="what">
          Public{#if saveBackingStore.lastSync}<span class="wide"
              >&nbsp;· synced {formatRelativeTime(saveBackingStore.lastSync)}</span
            >{/if}<span class="wide change">&nbsp;· Change</span>
        </span>
      {:else}
        <Icon name="lock" size={13} />
        <!-- Not "backed up": whether the backup can run (the PDS supports it,
             the reader allowed it) is the dialog's to say. -->
        <span class="where">Private</span>
        <span class="what"
          ><span class="long">Only you can read it · Change</span><span class="short">Change</span
          ></span
        >
      {/if}
      <Icon name="chevron-right" size={13} />
    </button>
  </div>
{:else if !saveBackingStore.loaded && syncStore.isOnline}
  <!-- Holds the line's height while it loads, so what's below doesn't jump. -->
  <div class="queue-backing-slot" aria-hidden="true"></div>
{/if}

<Modal
  {open}
  onclose={() => !busy && (open = false)}
  title="Where your saves live"
  icon="link"
  description={busy
    ? 'This closes once the change is done.'
    : 'Keep it in your private backup, or make your saves a public collection.'}
  maxWidth="480px"
>
  {#if open}
    <SaveBackingPicker bind:backing={draft} bind:busy returnUrl="{returnPath}?{GRANT_PARAM}" />
  {/if}
</Modal>

<style>
  .queue-backing {
    container: queue-backing / inline-size;
    margin: -0.25rem 0.5rem 0.5rem;
  }

  /* One row of .backing-btn: its padding plus a line of small text. */
  .queue-backing-slot {
    height: calc(0.5rem + var(--text-sm) * 1.4);
    margin: -0.25rem 0.5rem 0.5rem;
  }

  /* A row, not a sentence: it stays one line at any width, the collection name
     giving way (ellipsis) before the status on the right does. */
  .backing-btn {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    width: 100%;
    min-width: 0;
    padding: 0.25rem 0.5rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    line-height: 1.4;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }

  .backing-btn :global(svg) {
    flex-shrink: 0;
  }

  .where {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .what {
    flex-shrink: 0;
    margin-left: auto;
  }

  .change {
    color: var(--color-text);
  }

  .backing-btn:hover {
    background: var(--color-bg-secondary);
  }

  .backing-btn:hover .what {
    color: var(--color-text);
  }

  .backing-btn:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  /* On a phone the row keeps to where and Public; the sync time and the word
     Change come back once there's room. */
  @container queue-backing (max-width: 32rem) {
    .wide {
      display: none;
    }
  }

  .short {
    display: none;
  }

  /* The smallest phones: the offer shortens to Change. */
  @container queue-backing (max-width: 20rem) {
    .long {
      display: none;
    }
    .short {
      display: inline;
    }
  }
</style>
