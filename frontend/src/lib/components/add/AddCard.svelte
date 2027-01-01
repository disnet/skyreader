<script lang="ts">
  // What an address in the Add dialog or in Find turned out to be, and what to do
  // with it: a page is read or saved, a site or a person followed.
  import { onDestroy, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import LimitNotice from '$lib/components/LimitNotice.svelte';
  import {
    ExtractionBlockedError,
    PdfExtractionError,
    ScopeUpgradeError,
    UrlSaveLimitError,
  } from '$lib/services/api';
  import { extractArticle, type ExtractedArticle } from '$lib/services/extract';
  import { grantPermissions, permissionMessage, permissionToast } from '$lib/services/permissions';
  import { saidSaved, tellIfPublic } from '$lib/services/publicSave';
  import { failedSaveAction, supporterAction } from '$lib/services/upgrade';
  import { auth } from '$lib/stores/auth.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { dialogsStore } from '$lib/stores/dialogs.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import type { SavedItem, ScopeFeature } from '$lib/types';
  import type { AddInput } from '$lib/utils/addInput';
  import { saveLimitLine } from '$lib/utils/limitCopy';
  import { formatReadTime } from '$lib/utils/readTime';
  import {
    blockedSaveAction,
    BLOCKED_SAVE_LINE,
    failedSaveLine,
    hasReadableContent,
    isFailedSaveBody,
  } from '$lib/utils/saveAnywhere';
  import { SAVED_PATH } from '$lib/utils/viewNav';

  interface Props {
    input: Extract<AddInput, { kind: 'link' | 'site' | 'person' }>;
    /** Read now: it's saved, so open it. */
    onread: (save: SavedItem) => void;
    /** Done here without opening anything: put the panel away, the focus back where it was unless `false`. */
    onclose: (refocus?: boolean) => void;
  }

  let { input, onread, onclose }: Props = $props();

  let url = $derived(input.kind === 'person' ? null : input.url);
  let known = $derived(url ? savesStore.getByUrl(url) : undefined);

  // The page, looked at as soon as it's pasted: its title says it's the right one,
  // and the proxy keeps what it fetched for the save.
  let page = $state.raw<ExtractedArticle | null>(null);
  let trouble = $state<string | null>(null);
  // A file this reader's plan can't open: saving it keeps only the link.
  let locked = $state<'PDF' | 'EPUB' | null>(null);
  let looking = $state(false);
  let look: Promise<void> | null = null;

  let asked: string | null = null;
  let busy = $state<'read' | 'save' | null>(null);
  let error = $state<string | null>(null);
  let limit = $state.raw<{ limit: number; resetsAt: string } | null>(null);
  let permission = $state.raw<{ feature?: ScopeFeature } | null>(null);

  let gone = false;
  onDestroy(() => (gone = true));

  let wanted = $derived(input.kind === 'link' ? input.url : null);
  $effect(() => {
    const address = wanted;
    page = trouble = locked = error = limit = permission = null;
    looking = false;
    look = null;
    if (!address || !syncStore.isOnline || untrack(() => known)) return;
    looking = true;
    // A typed address is looked at once it stops changing.
    const timer = setTimeout(() => {
      // Being saved already, which looks for itself.
      if (busy && asked === address) return void (looking = false);
      void lookAt(address).then(() => {
        if (address === wanted) looking = false;
      });
    }, 300);
    return () => clearTimeout(timer);
  });

  function lookAt(address: string): Promise<void> {
    return (look = extractArticle(address).then(
      (found) => {
        if (address === wanted) page = found;
      },
      (err) => {
        if (address !== wanted) return;
        if (err instanceof ExtractionBlockedError) trouble = BLOCKED_SAVE_LINE;
        else if (err instanceof PdfExtractionError && err.upgradeRequired) {
          locked = err.format === 'epub' ? 'EPUB' : 'PDF';
        }
      }
    ));
  }

  let title = $derived(known ? known.title || known.url : page?.title);
  let words = $derived(known ? known.wordCount : page?.wordCount);
  let meta = $derived(
    [
      known ? 'Already saved' : null,
      known ? known.author : page?.author,
      words ? formatReadTime(words / 200) : null,
      input.kind === 'person' ? null : input.host,
    ]
      .filter(Boolean)
      .join(' · ')
  );

  /** The save it already is, unless all that's kept of it is a note that it couldn't be fetched. */
  async function alreadyHere(): Promise<SavedItem | null> {
    if (!known) return null;
    if (!syncStore.isOnline) return known;
    const body = await savesStore.getContent(known.rkey).catch(() => null);
    return !body || (hasReadableContent(body) && !isFailedSaveBody(body)) ? known : null;
  }

  async function open(save: SavedItem) {
    await goto(SAVED_PATH);
    savesStore.pendingOpenKey = save.uri || save.itemGuid || save.rkey;
  }

  function saySaved(save: Awaited<ReturnType<typeof savesStore.saveFromUrl>>) {
    const line = save.fetchFailed ? failedSaveLine(save.fetchFailed) : 'Saved to your Queue';
    void saidSaved(
      toastStore.add(line, 'queue'),
      save.url,
      line,
      (save.fetchFailed && failedSaveAction(save.fetchFailed)) || {
        label: 'Read',
        run: () => void open(save),
      }
    );
  }

  async function act(what: 'read' | 'save') {
    if (busy || !url) return;
    const address = (asked = url);
    busy = what;
    const told = locked;
    error = limit = permission = null;
    try {
      const here = await alreadyHere();
      if (!here) {
        // Asked for before it was looked at: only a free reader's file has a
        // reason to wait for that.
        await (look ?? (known || auth.user?.limits?.pdfSaves ? null : lookAt(address)));
        // Said here first, as it would use up a save and keep only the link.
        if (locked && !told && !known && !gone && address === url) return;
      }
      const save = here ?? (await savesStore.saveFromUrl(address));
      // Put away, or on to another address, while it saved: don't open it over that.
      const left = gone || address !== url;
      if (what === 'save' || left) {
        saySaved(save);
        if (!left) onclose();
      } else {
        onread(save);
        if (!here) void tellIfPublic(save.url);
      }
    } catch (err) {
      if (gone || address !== url) {
        const toast = toastStore.add('');
        if (err instanceof ScopeUpgradeError) {
          const { message, action } = permissionToast(err);
          toastStore.update(toast, 'error', message, action);
        } else if (err instanceof UrlSaveLimitError) {
          toastStore.update(
            toast,
            'error',
            saveLimitLine(err.limit, err.resetsAt),
            supporterAction()
          );
        } else toastStore.update(toast, 'error', "That link couldn't be saved");
      } else if (err instanceof UrlSaveLimitError) {
        limit = { limit: err.limit, resetsAt: err.resetsAt };
      } else if (err instanceof ScopeUpgradeError) {
        permission = { feature: err.feature };
      } else {
        error = err instanceof Error ? err.message : 'Could not save it';
      }
    } finally {
      busy = null;
    }
  }

  function follow() {
    // In the Add dialog this changes what it shows; from Find it opens over it, and has the focus.
    onclose(false);
    if (input.kind === 'person') dialogsStore.openAddPerson(input.id);
    else dialogsStore.openAddFeedModal(input.url);
  }

  /** Enter in the field does the card's first button. */
  export function first() {
    if (input.kind !== 'link') follow();
    else if (locked && !known) void goto('/supporter');
    else if (syncStore.isOnline || known) void act('read');
  }
</script>

<div class="card">
  {#if input.kind === 'person'}
    <p class="name">@{input.id}</p>
    <p class="meta">Follow what they publish. New posts come to you in Feeds.</p>
  {:else if input.kind === 'site'}
    <p class="name">{input.host}</p>
    <p class="meta">New posts come to you in Feeds.</p>
  {:else}
    <p class="name">{title || input.url}</p>
    <p class="meta" role="status">
      {looking ? `Looking at ${input.host}…` : meta}
    </p>
    {#if trouble}
      {@const way = blockedSaveAction()}
      <p class="note">{trouble} You can still save the link. {way.hint}</p>
    {:else if locked && !known}
      <p class="note">
        Reading {locked}s here comes with Supporter. Without it, only the link is saved.
      </p>
    {/if}
  {/if}

  {#if !syncStore.isOnline && !known}
    <p class="note" role="status">You're offline. Try again once you're connected.</p>
  {/if}

  {#if limit}
    <LimitNotice kind="saves">
      <p>{saveLimitLine(limit.limit, limit.resetsAt)}</p>
      <p class="meta">Saving from a feed you follow doesn't count against this.</p>
    </LimitNotice>
  {:else if permission}
    {@const { feature } = permission}
    <p class="note">{permissionMessage(feature)} to save this. Then try again.</p>
    <div class="acts">
      <button type="button" class="main" onclick={() => grantPermissions(feature ? [feature] : [])}>
        {feature ? 'Allow access' : 'Refresh access'}
      </button>
    </div>
  {:else}
    <div class="acts">
      {#if input.kind !== 'link'}
        <button type="button" class="main" onclick={follow} disabled={!!busy}>Follow</button>
      {:else if locked && !known}
        <a class="main" href="/supporter" onclick={() => onclose(false)}>Become a Supporter</a>
      {:else}
        <button
          type="button"
          class="main"
          onclick={() => act('read')}
          disabled={!!busy || (!syncStore.isOnline && !known)}
        >
          {busy === 'read' ? 'Opening…' : 'Read now'}
        </button>
      {/if}
      {#if url && !known}
        <button type="button" onclick={() => act('save')} disabled={!!busy || !syncStore.isOnline}>
          {busy === 'save' ? 'Saving…' : locked ? 'Save the link' : 'Save to Queue'}
        </button>
      {/if}
    </div>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</div>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.875rem 1rem 1rem;
    border: 1px solid var(--color-border);
    border-radius: 12px;
  }

  p {
    margin: 0;
  }

  .name {
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }

  .meta,
  .note {
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .note {
    margin-top: 0.375rem;
  }

  .error {
    margin-top: 0.375rem;
    color: var(--color-error);
    font-size: var(--text-sm);
  }

  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 0.75rem;
  }

  .acts :is(button, a) {
    display: inline-flex;
    align-items: center;
    box-sizing: border-box;
    min-height: 2.25rem;
    padding: 0.375rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    background: none;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    text-decoration: none;
    cursor: pointer;
  }

  .acts .main {
    border-color: var(--color-primary);
    background: var(--color-primary);
    color: white;
  }

  .acts button:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .acts :is(button, a):focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  @media (hover: hover) {
    .acts button:not(.main):hover:not(:disabled) {
      background: var(--color-bg-secondary);
    }

    .acts .main:hover:not(:disabled) {
      opacity: 0.9;
    }
  }

  @media (hover: none) and (pointer: coarse) {
    .acts :is(button, a) {
      min-height: 2.75rem;
    }
  }
</style>
