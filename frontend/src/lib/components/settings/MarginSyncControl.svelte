<script lang="ts">
  // What the Margin highlight sync is doing: when it last ran, whether it's
  // running, and whether edits made here can reach Margin yet. Shared by Settings
  // (and the review deck's gear) and the top of /highlights, so what it says
  // can't drift between them.
  //
  // There is no switch. A reader's Margin highlights are public, so reading them
  // needs no permission and the sync runs for everyone (AppShell). Writing back,
  // a note edited or a highlight deleted here, needs the Margin scopes: without
  // them those writes wait in the queue, and this is where the reader is told so
  // and can allow access.
  import { onMount, untrack } from 'svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { api } from '$lib/services/api';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { marginSyncStore } from '$lib/stores/marginSync.svelte';
  import { formatRelativeTime } from '$lib/utils/date';
  import { maybeImportMarginHighlights } from '$lib/services/marginHighlightImport';

  interface Props {
    returnUrl?: string;
    /** Fired when "Sync now" brought highlights in, so a host showing those
        highlights (the review deck) can react. */
    onImported?: (imported: number) => void;
    /** `bar`: one quiet line at the top of /highlights, shown once the reader
        has highlights on Margin. `inline`: the same line at the end of the wide
        page's row of filters, whose flex row lays its parts out. */
    variant?: 'settings' | 'bar' | 'inline';
  }

  let {
    returnUrl = '/settings/library#highlights',
    onImported,
    variant = 'settings',
  }: Props = $props();

  // "Synced 5m ago" has to keep moving while the page sits open.
  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });

  let importing = $state(false);
  let importNote = $state<string | null>(null);

  let lastSyncedAt = $derived(marginSyncStore.lastSyncedAt(auth.user?.did));
  let status = $derived.by((): string => {
    if (marginSyncStore.syncing || importing) return 'Syncing…';
    if (marginSyncStore.failed)
      return 'Couldn’t reach Margin just now. Skyreader will try again soon.';
    if (lastSyncedAt === null) return 'Not synced yet.';
    void now;
    const partial = marginSyncStore.truncated ? ' Some highlights couldn’t be fetched yet.' : '';
    return `Synced ${formatRelativeTime(lastSyncedAt)}.${partial}`;
  });

  // Three states, not two. Offline and a failed status call both leave the grant
  // unknown, and treating unknown as missing tells a reader who granted the
  // scopes months ago to grant them again.
  let marginScopes = $state<'unknown' | 'granted' | 'missing'>('unknown');

  // The last listing's word wins over the mount-time check: it is newer, and it
  // also catches a grant the PDS stopped honouring.
  let writeAccessMissing = $derived(
    marginSyncStore.writable === false ||
      (marginSyncStore.writable === null && marginScopes === 'missing')
  );

  // The bar is for readers who have Margin highlights here; for everyone else a
  // line about a service they don't use is noise.
  let hasMarginHighlights = $derived(
    itemLabelsStore.allHighlights.some(({ highlight }) => !!highlight.marginRkey)
  );
  let visible = $derived(variant === 'settings' || hasMarginHighlights);

  // What "Sync now" said is news only until the next sync.
  $effect(() => {
    if (marginSyncStore.syncing && !untrack(() => importing)) importNote = null;
  });

  onMount(async () => {
    if (!syncStore.isOnline) return;
    try {
      const status = await api.getIntegrationStatus();
      marginScopes = status.scopeStatus.margin ? 'granted' : 'missing';
    } catch (error) {
      console.error('Failed to load integration status:', error);
    }
  });

  function grantMarginAccess() {
    void auth.grantPermissions(['margin'], returnUrl);
  }

  async function syncNow() {
    importNote = null;
    importing = true;
    try {
      const outcome = await maybeImportMarginHighlights({ force: true });
      if (outcome.status === 'imported') {
        if (outcome.imported > 0) {
          importNote = `Brought in ${outcome.imported} highlight${
            outcome.imported === 1 ? '' : 's'
          }.`;
          onImported?.(outcome.imported);
        } else if (outcome.updated > 0) {
          importNote = `Brought over ${outcome.updated} change${
            outcome.updated === 1 ? '' : 's'
          } from Margin.`;
        } else if (outcome.removed + outcome.unpublished === 0) {
          // Removals get their own toast; the status line says it synced.
          importNote = 'Nothing new from Margin.';
        }
      } else if (outcome.status === 'skipped' && outcome.reason === 'stores-loading') {
        importNote = 'Your highlights are still loading. Try again in a moment.';
      } else if (outcome.status === 'skipped' && outcome.reason === 'offline') {
        importNote = 'Offline. Skyreader will sync once you’re back.';
      }
      // A failure shows in the status line.
    } finally {
      importing = false;
    }
  }
</script>

{#if visible}
  <div class="margin-sync" class:bar={variant === 'bar'} class:inline={variant === 'inline'}>
    {#if variant === 'settings'}
      <p class="setting-label">Margin highlights</p>
      <p class="setting-description">
        Highlights you make in Margin show up here, and edits or deletes there carry over.
      </p>
    {/if}
    <p class="setting-description status">
      {#if variant !== 'settings'}Margin:{/if}
      {importNote ?? status}
      <button
        class="link-btn"
        onclick={syncNow}
        disabled={importing || marginSyncStore.syncing}
        type="button"
      >
        Sync now
      </button>
    </p>
    {#if writeAccessMissing && hasMarginHighlights}
      <p class="setting-description">
        Editing or deleting Margin highlights here needs permission to write to your Margin notes.
        Until you allow it, an edit waits to be sent, and deleting or making one private asks first.
        <button
          class="link-btn"
          onclick={grantMarginAccess}
          disabled={auth.grantingPermissions}
          type="button"
        >
          Allow Margin access
        </button>
      </p>
    {/if}
  </div>
{/if}

<style>
  .margin-sync.bar {
    max-width: 1080px;
    margin: 0 auto;
    padding: 0.75rem 1.5rem 0;
  }

  .setting-label {
    margin: 0;
    font-weight: var(--weight-medium);
  }

  .setting-description {
    margin: 0.5rem 0 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    line-height: var(--leading-relaxed, 1.5);
  }

  .bar .setting-description.status {
    margin-top: 0;
  }

  /* The line stands with the filters; asking for access has the row under them. */
  .margin-sync.inline {
    display: contents;
  }

  .inline .setting-description {
    flex: 1 0 100%;
    margin: 0;
  }

  .inline .setting-description.status {
    flex: 0 1 auto;
    max-width: 22rem;
    padding: 0.375rem 0;
    line-height: 1.25rem;
    text-align: right;
  }

  .link-btn {
    padding: 0;
    margin-left: 0.25rem;
    background: none;
    border: none;
    color: var(--color-primary);
    font: inherit;
    font-weight: var(--weight-medium);
    cursor: pointer;
    text-decoration: underline;
  }

  .inline .status .link-btn {
    text-decoration: none;
    white-space: nowrap;
  }

  .inline .status .link-btn:hover:not(:disabled) {
    text-decoration: underline;
  }

  .link-btn:disabled {
    color: var(--color-text-secondary);
    cursor: default;
  }

  @media (max-width: 640px) {
    .margin-sync.bar {
      padding: 0.75rem 1rem 0;
    }
  }
</style>
