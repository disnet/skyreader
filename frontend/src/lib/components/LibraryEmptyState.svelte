<script lang="ts">
  import { onMount } from 'svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { api, RateLimitError } from '$lib/services/api';
  import SourcesDiscovery from '$lib/components/sources/SourcesDiscovery.svelte';
  import ImportOPMLModal from '$lib/components/ImportOPMLModal.svelte';
  import { syncNoticesStore } from '$lib/stores/syncNotices.svelte';
  import type { SyncLimitNotice } from '$lib/services/api';
  import SaveBackingPicker from '$lib/components/settings/SaveBackingPicker.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';

  interface Props {
    onAddFeed: () => void;
    onAddHandle: () => void;
  }

  let { onAddFeed, onAddHandle }: Props = $props();

  let showImportModal = $state(false);
  // The folded tools mount when opened, so their loads wait until wanted.
  let feedToolsOpen = $state(false);
  let pdsSyncEnabled = $state(false);
  let isLoading = $state(true);
  let isToggling = $state(false);
  let error = $state<string | null>(null);

  onMount(async () => {
    // Atmospheric sync is an account setting, and a guest renders none of the
    // panel that reads it — but this still ran on mount and 401'd, which the
    // list view briefly triggers before subscriptions hydrate.
    if (auth.isGuest || !syncStore.isOnline) {
      isLoading = false;
      return;
    }
    try {
      const settings = await api.getSettings();
      pdsSyncEnabled = settings.pdsSyncEnabled;
    } catch (e) {
      console.error('Failed to load sync settings:', e);
    } finally {
      isLoading = false;
    }
  });

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Enabling sync may pull subscriptions you've stored from another app —
  // run a sync so an existing PDS library lands here right away.
  //
  // That library can be far bigger than the plan services. The backend says
  // which feeds it parked or skipped, and dropping that on the floor is how a
  // reader ends up with a short list and no idea why. The results go to
  // syncNoticesStore rather than to state here, because a sync that pulls
  // anything fills the library and unmounts this whole screen — notices held
  // locally would be destroyed the instant they became worth reading. The
  // shell's banner renders them; see stores/syncNotices.
  async function runFullSync() {
    let hasMore = true;
    let batches = 0;
    const allWarnings: string[] = [];
    const allNotices: SyncLimitNotice[] = [];
    syncNoticesStore.clear();
    while (hasMore && batches < 20) {
      batches++;
      try {
        const result = await api.triggerFullSync();
        allWarnings.push(
          ...(result.subscriptions?.warnings || []),
          ...(result.atmosphere?.warnings || [])
        );
        allNotices.push(
          ...(result.subscriptions?.limitNotices || []),
          ...(result.atmosphere?.limitNotices || [])
        );
        hasMore = result.hasMore || false;
      } catch (e) {
        if (e instanceof RateLimitError) {
          await sleep(Math.min(e.retryAfter, 60) * 1000);
          batches--;
          continue;
        }
        throw e;
      }
    }
    // Reported once the whole run is in: each batch counts only its own share,
    // so a per-batch report would quote a number that was never the total.
    syncNoticesStore.report(allNotices, allWarnings);
    await subscriptionsStore.load();
  }

  async function handleToggle(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    const newValue = target.checked;

    error = null;

    if (!syncStore.isOnline) {
      error = 'You are offline. Connect to the internet to change this.';
      pdsSyncEnabled = !newValue;
      return;
    }

    isToggling = true;
    try {
      // Nothing is followed here, so any feed whose link looks private is a
      // parked one nobody would see listed. Settings asks about them; this
      // switch keeps them private rather than publish them unasked.
      if (newValue) {
        const { candidates } = await api.getPrivateFeedCandidates();
        await subscriptionsStore.keepPrivateByRkeys(candidates.map((c) => c.rkey));
      }
      const settings = await api.updateSettings({ pdsSyncEnabled: newValue });
      pdsSyncEnabled = settings.pdsSyncEnabled;

      if (newValue) {
        await runFullSync();
      }
    } catch (e) {
      console.error('Failed to update sync setting:', e);
      error = e instanceof Error ? e.message : 'Failed to update setting';
      pdsSyncEnabled = !newValue;
    } finally {
      isToggling = false;
    }
  }
</script>

<div class="library-empty">
  <h2>You're not following anything yet</h2>

  {#if auth.isGuest}
    <!-- A guest who removed the starter channels. Adding feeds, OPML import and
         everything below it are account-only, so this is the whole state. -->
    <p class="lede">Sign in to add feeds and keep them across your devices.</p>
    <div class="add-actions">
      <a class="add-action primary" href="/auth/login?returnUrl=/feeds">
        <Icon name="user" size={18} />
        <span class="label">Sign in</span>
        <Icon name="chevron-right" size={18} />
      </a>
    </div>
  {:else}
    <!-- Quiet until there's something to follow: the way in is saving, then
         following the site you keep saving from (the reader's Follow button).
         The feed-reader tools fold away for people who already use one. -->
    <p class="lede">
      Follow a site and its new posts come to you in Feeds. The easiest way in: save an article you
      like, then choose Follow at the top of it.
    </p>
    <div class="add-actions">
      <button
        type="button"
        class="add-action primary"
        onclick={() => sidebarStore.openAddModal('save')}
      >
        <Icon name="bookmark" size={18} />
        <span class="label">Save something to read</span>
        <Icon name="chevron-right" size={18} />
      </button>
      <button type="button" class="add-action" onclick={onAddFeed}>
        <Icon name="rss" size={18} />
        <span class="label">Follow a site or RSS feed</span>
        <Icon name="chevron-right" size={18} />
      </button>
    </div>

    <details class="feed-reader" bind:open={feedToolsOpen}>
      <summary>
        <span>Coming from another feed reader?</span>
        <Icon name="chevron-down" size={16} />
      </summary>
      {#if feedToolsOpen}
        <div class="add-actions">
          <button type="button" class="add-action" onclick={onAddHandle}>
            <Icon name="at-sign" size={18} />
            <span class="label">Follow an Atmosphere publication</span>
            <Icon name="chevron-right" size={18} />
          </button>
          <button type="button" class="add-action" onclick={() => (showImportModal = true)}>
            <Icon name="file-text" size={18} />
            <span class="label">Import OPML</span>
            <Icon name="chevron-right" size={18} />
          </button>
        </div>

        <div class="portability">
          <h3>Take your subscriptions with you</h3>
          <p>
            By default your feed list is stored privately on the Skyreader servers. Turn on
            Atmospheric sync to also store your subscriptions on your atproto PDS, portable to other
            Atmospheric apps and kept in step with your standard.site subscriptions. Your
            subscription list becomes
            <strong>publicly visible</strong> when synced.
          </p>

          {#if isLoading}
            <p class="status">Checking your sync setting…</p>
          {:else}
            <label class="toggle" class:disabled={isToggling}>
              <input
                type="checkbox"
                checked={pdsSyncEnabled}
                disabled={isToggling}
                onchange={handleToggle}
              />
              <span>Turn on Atmospheric sync</span>
            </label>

            {#if isToggling}
              <p class="status">Saving…</p>
            {:else if pdsSyncEnabled}
              <p class="status confirm">
                On. Feeds you add, rename, or remove go to your PDS as you change them.
                {#if auth.user}
                  <a
                    href="https://pdsls.dev/at://{auth.user.did}"
                    target="_blank"
                    rel="noopener noreferrer">View your PDS data</a
                  >
                {/if}
              </p>
            {/if}

            {#if error}
              <p class="status error">{error}</p>
            {/if}

            <p class="footnote">You can change this anytime in Settings.</p>
          {/if}
        </div>

        <div class="portability">
          <h3>Where your saves live</h3>
          <p>
            Your saves stay private on Skyreader. To turn your whole Library into a collection you
            can edit in another app, back it with Semble or Margin. That collection is public. You
            can change this anytime.
          </p>
          <SaveBackingPicker allowExport={false} returnUrl="/" />
        </div>

        <div class="discovery-wrap">
          <SourcesDiscovery />
        </div>
      {/if}
    </details>
  {/if}
</div>

<ImportOPMLModal open={showImportModal} onclose={() => (showImportModal = false)} />

<style>
  .library-empty {
    text-align: center;
    padding: 3rem 1rem;
    color: var(--color-text-secondary);
    max-width: 34rem;
    margin: 0 auto;
  }

  .discovery-wrap {
    margin-top: 2.5rem;
    text-align: left;
  }

  .library-empty h2 {
    font-size: var(--text-2xl);
    margin-bottom: 0.5rem;
    color: var(--color-text);
  }

  .lede {
    margin-bottom: 1.5rem;
    line-height: var(--leading-normal);
  }

  .add-actions {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    text-align: left;
  }

  .add-action {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.75rem 1rem;
    font: inherit;
    font-weight: var(--weight-medium);
    line-height: var(--leading-snug);
    color: var(--color-text);
    background: var(--color-surface, #fff);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    cursor: pointer;
    transition:
      background-color 0.15s ease,
      border-color 0.15s ease;
  }

  .add-action .label {
    flex: 1;
    text-align: left;
  }

  /* Some actions are links rather than buttons. */
  a.add-action {
    text-decoration: none;
  }

  /* leading icon picks up the One Blue accent; trailing chevron stays quiet */
  .add-action :global(.icon:first-child) {
    color: var(--color-primary);
  }

  .add-action :global(.icon:last-child) {
    color: var(--color-text-secondary);
  }

  .add-action:hover {
    background: var(--color-bg-secondary, rgba(0, 102, 204, 0.06));
    border-color: var(--color-primary);
  }

  .add-action:focus-visible {
    outline: none;
    box-shadow: 0 0 0 3px rgba(0, 102, 204, 0.35);
  }

  .add-action.primary {
    color: #fff;
    background: var(--color-primary);
    border-color: var(--color-primary);
  }

  .add-action.primary :global(.icon) {
    color: #fff;
  }

  .add-action.primary:hover {
    background: var(--color-primary-dark);
    border-color: var(--color-primary-dark);
  }

  /* Folded: one quiet line, like first-run Home's. */
  .feed-reader {
    margin-top: 2rem;
    padding-top: 1.25rem;
    border-top: 1px solid var(--color-border);
    text-align: left;
  }

  .feed-reader summary {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    width: fit-content;
    margin-bottom: 0;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
    cursor: pointer;
    list-style: none;
  }

  .feed-reader summary::-webkit-details-marker {
    display: none;
  }

  .feed-reader summary:hover,
  .feed-reader[open] summary {
    color: var(--color-text);
  }

  .feed-reader[open] summary {
    margin-bottom: 1rem;
  }

  .feed-reader summary:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .feed-reader summary :global(.icon) {
    transition: transform 0.15s ease;
  }

  .feed-reader[open] summary :global(.icon) {
    transform: rotate(180deg);
  }

  @media (prefers-reduced-motion: reduce) {
    .feed-reader summary :global(.icon) {
      transition: none;
    }
  }

  .portability {
    margin-top: 2.5rem;
    padding-top: 1.5rem;
    border-top: 1px solid var(--color-border);
    text-align: left;
  }

  .portability h3 {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    color: var(--color-text);
    margin-bottom: 0.5rem;
  }

  .portability p {
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    margin-bottom: 1rem;
  }

  .toggle {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: var(--text-md);
    color: var(--color-text);
    cursor: pointer;
  }

  .toggle.disabled {
    cursor: default;
    opacity: 0.7;
  }

  .toggle input {
    width: 1rem;
    height: 1rem;
    accent-color: var(--color-primary);
    cursor: inherit;
  }

  .status {
    font-size: var(--text-sm);
    margin: 0.5rem 0 0;
  }

  .status.confirm {
    color: var(--color-success, #4caf50);
  }

  .status.error {
    color: var(--color-error, #f44336);
  }

  .footnote {
    font-size: var(--text-sm);
    margin: 0.75rem 0 0;
    color: var(--color-text-secondary);
  }
</style>
