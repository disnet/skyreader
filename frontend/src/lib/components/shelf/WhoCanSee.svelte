<script lang="ts">
  // Who can see a collection of theirs, or Everything: one question, asked the same
  // way of each. Anyone means it's kept on Semble or Margin too (or on their public
  // bookmarks), in public, and in step with it. For a collection that's its link
  // (services/shelf-link.ts on the server), and for Everything, the save backing
  // (services/backing/). Asked before anything is public, and before it stops being.
  import Modal from '$lib/components/common/Modal.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { docsUrl } from '$lib/constants/docs';
  import { api, ScopeUpgradeError } from '$lib/services/api';
  import { leaveQuietly } from '$lib/services/readAlong';
  import { ownCollectionHref } from '$lib/services/rooms';
  import { auth } from '$lib/stores/auth.svelte';
  import { collectionsStore } from '$lib/stores/collections.svelte';
  import { readingAlongStore } from '$lib/stores/readingAlong.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { integrationLabel, type ShelfCollection } from '$lib/types';
  import { formatRelativeTime } from '$lib/utils/date';
  import { copySharedLink } from '$lib/utils/sharedCollection';
  import { whoCanSeePath } from '$lib/utils/viewNav';
  import { tick } from 'svelte';
  import KeptPicker from './KeptPicker.svelte';
  import { ABOUT_APP, allowLabel, type AppScopes, type KeptIn } from './keptIn';
  import { EVERYTHING } from './pile';
  import { everythingPublic, names } from './whoCanSee';

  interface Props {
    /** One of theirs, or null for Everything. */
    collection: ShelfCollection | null;
    /**
     * null asks how it is now. Anything else has Anyone chosen: 'anyone', or where
     * they'd got to before they went to allow an app: 'semble', 'semble-open' (to
     * additions), 'margin', or 'pick', with the places it can be kept showing.
     */
    start?: string | null;
    /** Whether anyone may add to it, where that's known. */
    open?: boolean;
    onclose: () => void;
    /** It's public now. */
    onPublic: () => void;
    /** Ask about Everything instead. */
    onEverything: () => void;
    /** Go and share a collection instead of all of it. */
    onSome: () => void;
  }

  let { collection, start = null, open, onclose, onPublic, onEverything, onSome }: Props = $props();

  // Asked once: what it was as this opened, not what it becomes on the way out.
  // svelte-ignore state_referenced_locally
  const id = collection?.id ?? EVERYTHING;
  // svelte-ignore state_referenced_locally
  const everything = !collection;
  // svelte-ignore state_referenced_locally
  const asked = start;

  let who = $state<'me' | 'anyone'>(asked === null ? 'me' : 'anyone');
  let kept = $state<KeptIn | null>({ provider: asked === 'margin' ? 'margin' : 'semble' });
  let picking = $state(asked === 'pick');
  let othersAdd = $state(asked === 'semble-open');
  let scopes = $state<AppScopes | null>(null);
  let ready = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let form = $state<HTMLFormElement>();

  // Where it was kept as this was asked, if it was public: it stays that while the
  // answer is on its way.
  let now = $state.raw<KeptIn | null>(null);
  let isPublic = $derived(now !== null);
  function keptNow(): KeptIn | null {
    if (collection) {
      const { link } = collection;
      return link ? { provider: link.provider, uri: link.uri, tag: link.tag } : null;
    }
    const { backing } = saveBackingStore;
    return backing && backing.provider !== 'skyreader'
      ? { provider: backing.provider, uri: backing.collectionUri }
      : null;
  }

  async function check() {
    const [, status] = await Promise.all([
      saveBackingStore.backing ? null : saveBackingStore.load(),
      api.getIntegrationStatus().catch(() => null),
    ]);
    // With no answer, making it public says so if it turns out they haven't allowed it.
    const {
      semble,
      margin,
      bookmarks = false,
    } = status?.scopeStatus ?? { semble: true, margin: true, bookmarks: true };
    scopes = { semble, margin, bookmarks };
    // They may allow only Margin: don't ask for another.
    if (!asked?.startsWith('semble') && !semble && margin) kept = { provider: 'margin' };
    if (!saveBackingStore.backing) {
      error = "Couldn't check who can see it. Try again later.";
      return;
    }
    now = keptNow();
    if (now) who = 'anyone';
    ready = true;
  }
  void check();

  let split = $derived(shelfStore.linkSplit(collection?.id ?? null));
  const articles = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'article' : 'articles'}`;
  let becomes = $derived.by(() => {
    const n = split.linkable;
    if (everything) return `Links to ${articles(n)}, and to each one you save from now on`;
    const links = n > 0 ? `links to ${articles(n)}` : 'links to the articles you add';
    // One they have there keeps its own name.
    if (kept?.uri || kept?.tag) return links.replace(/^l/, 'L');
    return collection!.description
      ? `Its name and description, and ${links}`
      : `Its name, and ${links}`;
  });
  let stays = $derived(
    [
      split.uploads === 1 && '1 uploaded file',
      split.uploads > 1 && `${split.uploads.toLocaleString()} uploaded files`,
      split.other > 0 && `${split.other.toLocaleString()} with no web address`,
      'your highlights and notes',
    ]
      .filter(Boolean)
      .join(', ')
      .replace(/^y/, 'Y')
  );
  // The collections others can see, while Everything is private.
  let exceptions = $derived(
    everything ? shelfStore.collections.filter((c) => c.link).map((c) => c.name) : []
  );
  let sharedUri = $derived(now && now.provider !== 'bookmarks' ? now.uri : undefined);
  let publicAnyway = $derived(!everything && everythingPublic() ? split.linkable : 0);
  // Who else reads along with it as it is.
  let along = $derived.by(() => {
    if (!now?.uri || now.provider === 'bookmarks') return 0;
    const on = readingAlongStore.of(now.uri);
    const mine = on?.readers.some((r) => r.did === auth.user?.did) ? 1 : 0;
    return Math.max(0, (on?.total ?? 0) - mine);
  });

  let allowed = $derived(!kept || (scopes?.[kept.provider] ?? true));
  const isNew = (k: KeptIn | null) => Boolean(k && !k.uri && !k.tag);
  let canOpen = $derived(!everything && isNew(kept) && kept?.provider === 'semble');

  let action = $derived.by(() => {
    if (who === 'me') return isPublic ? 'Make private' : null;
    if (isPublic) return null;
    if (busy) return 'Making it public…';
    return kept && !allowed ? allowLabel(kept.provider) : 'Make public';
  });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy || !ready) return;
    if (!action) return onclose();
    if (who === 'anyone' && !allowed) {
      const as = canOpen && othersAdd ? 'semble-open' : isNew(kept) ? kept!.provider : 'pick';
      return auth.grantPermissions([kept!.provider], whoCanSeePath(id, as));
    }
    busy = true;
    error = null;
    try {
      if (who === 'me') await makePrivate();
      else await makePublic();
    } catch (err) {
      if (err instanceof ScopeUpgradeError && scopes && kept) {
        scopes = { ...scopes, [kept.provider]: false };
      } else {
        error =
          err instanceof Error && err.message
            ? err.message
            : who === 'me'
              ? "Couldn't make it private."
              : "Couldn't make it public.";
      }
    } finally {
      busy = false;
    }
  }

  async function pick() {
    picking = true;
    await tick();
    // The button pressed is gone.
    form?.querySelector<HTMLInputElement>('.kept :checked')?.focus();
  }

  function say(message: string, uri?: string) {
    toastStore.update(
      toastStore.add('', 'shelf'),
      'success',
      message,
      uri ? { label: 'Copy link', run: () => copySharedLink(uri) } : undefined
    );
  }

  async function makePublic() {
    if (!kept) return;
    if (everything) return publishEverything(kept);
    const { provider, uri, tag } = kept;
    const made = isNew(kept);
    await shelfStore.link(
      id,
      provider,
      uri,
      tag,
      made ? (canOpen && othersAdd ? 'open' : 'closed') : undefined
    );
    if (provider === 'bookmarks') {
      onPublic();
      return say('Anyone can see it now');
    }
    if (made) void collectionsStore.invalidate(provider);
    const at = shelfStore.find(id)?.link?.uri;
    onPublic();
    say('Anyone can see it now', at);
  }

  // The server may have changed it before it failed, or its answer been lost: go by what
  // it is now, never by the error.
  async function setBacking(to: Parameters<typeof api.setBacking>[0]) {
    try {
      return (await api.setBacking(to)).backing;
    } catch (err) {
      await saveBackingStore.load();
      const { backing } = saveBackingStore;
      if (!backing || everythingPublic() !== (to.action === 'enable')) throw err;
      return backing;
    }
  }

  async function publishEverything({ provider, uri }: KeptIn) {
    if (provider === 'bookmarks') return;
    const backing = await setBacking({ action: 'enable', provider, collectionUri: uri });
    // The server copies what's already saved in the background, at the pace the
    // reader's PDS allows; the line under Everything shows it.
    const copying = await api.backingCopy('copyLibrary').then(
      () => true,
      () => false
    );
    // After the copy is under way, so the line asks how it's going and not before.
    saveBackingStore.set(backing);
    if (!uri) void collectionsStore.invalidate(provider);
    onPublic();
    if (copying)
      say('Everything is public', 'collectionUri' in backing ? backing.collectionUri : undefined);
    else
      toastStore.update(
        toastStore.add('', 'shelf'),
        'error',
        "What you save now is public, but the saves already here weren't copied. Choose Copy them in to try again."
      );
    reloadSaves();
  }

  // The list reads through the collection while there is one; its load runs the first
  // sync, so pick up that time after.
  function reloadSaves() {
    void savesStore
      .load()
      .then(() => saveBackingStore.load())
      .catch(() => {});
  }

  async function makePrivate() {
    if (everything) {
      saveBackingStore.set(await setBacking({ action: 'disable' }));
      onclose();
      say(
        exceptions.length > 0
          ? `Everything is private here now, except ${names(exceptions)}`
          : 'Only you can see it here now'
      );
      return reloadSaves();
    }
    const link = collection!.link!;
    const articlesPublic = publicAnyway > 0;
    // Not done: it has said why.
    if (!(await shelfStore.unlink(id))) return;
    onclose();
    say(
      articlesPublic
        ? 'The collection is private. Its articles are still public in Everything'
        : 'Only you can see it here now'
    );
    if (link.provider !== 'bookmarks') await leaveQuietly(link.uri);
  }
</script>

{#snippet place({ provider, uri, name, tag }: KeptIn)}
  {#if provider === 'bookmarks'}
    your public bookmarks, tagged “{tag}”
  {:else if name}
    “{name}” on <strong>{integrationLabel(provider)}</strong>
  {:else}
    <strong>{integrationLabel(provider)}</strong>, {ABOUT_APP[provider]}
  {/if}
{/snippet}

<Modal
  open
  onclose={() => !busy && onclose()}
  title="Who can see {collection ? `“${collection.name}”` : 'Everything'}?"
  description={everything ? 'All your saves, those in your Queue too.' : undefined}
  maxWidth="440px"
>
  {#if !ready && !error}
    <p>Loading…</p>
  {:else if ready}
    <form id="who-can-see" bind:this={form} onsubmit={submit}>
      <fieldset class="who" disabled={busy}>
        <legend class="sr-only">Who can see it</legend>
        <label>
          <input type="radio" value="me" bind:group={who} />
          <Icon name="lock" size={18} />
          Only you
        </label>
        <label>
          <input type="radio" value="anyone" bind:group={who} />
          <Icon name="globe" size={18} />
          Anyone
        </label>
      </fieldset>

      {#if who === 'me' && now}
        <p>
          It goes back to being private here{#if publicAnyway > 0}, but
            <strong>its articles are still public</strong>, because Everything is{:else if exceptions.length > 0},
            except {names(exceptions)}, which you’ve made public{/if}.
          {#if now.provider === 'bookmarks'}
            <strong>The bookmarks stay public</strong> until you delete them.
          {:else}
            <strong>The collection on {integrationLabel(now.provider)} stays public</strong> until
            you delete it there{along > 0
              ? `, and the ${along === 1 ? '1 person' : `${along.toLocaleString()} people`} reading keep it`
              : ''}.
            {#if !everything}What others added and you didn't save goes from here.{/if}
          {/if}
        </p>
      {:else if who === 'me' && publicAnyway > 0}
        <p>
          The collection is private, but
          <strong>
            its {articles(publicAnyway)}
            {publicAnyway === 1 ? 'is' : 'are'} public</strong
          >, because Everything is.
          <button type="button" class="inline" onclick={onEverything}>Change that</button>
        </p>
      {:else if who === 'me'}
        <p>
          {exceptions.length > 0
            ? `Except ${names(exceptions)}, which you’ve made public.`
            : `This is how ${everything ? 'it' : 'every collection'} starts.`}
        </p>
      {:else}
        <dl>
          <dt>{isPublic ? 'Public' : 'Becomes public'}</dt>
          <dd>{becomes}</dd>
          <dt>Stays with you</dt>
          <dd>{stays}</dd>
          {#if isPublic && open !== undefined}
            <dt>Who adds</dt>
            <dd>{open ? 'Anyone' : 'Only you'}</dd>
          {/if}
        </dl>
        {#if now}
          <p>
            Kept in {@render place(now)}.
            {#if now.uri && now.provider !== 'bookmarks'}
              <a
                href={ownCollectionHref(now.uri, auth.user)}
                target="_blank"
                rel="noopener noreferrer">Open it there</a
              >.
            {/if}
            {#if collection?.link?.syncedAt}
              Synced {formatRelativeTime(collection.link.syncedAt)}.
            {/if}
          </p>
        {:else}
          {#if picking && scopes}
            <KeptPicker
              bind:kept
              fresh
              bookmarks={!everything}
              {scopes}
              returnUrl={whoCanSeePath(id, 'pick')}
              disabled={busy}
            />
          {:else if kept}
            <p>
              Kept in {@render place(kept)}.
              <button type="button" class="inline" onclick={pick} disabled={busy}>
                Keep it somewhere else
              </button>
            </p>
          {/if}
          {#if kept && !isNew(kept)}
            <p>The two stay in step, so what’s in one goes to the other.</p>
          {/if}
          {#if canOpen}
            <label class="check">
              <input type="checkbox" bind:checked={othersAdd} disabled={busy} />
              Let anyone add to it
            </label>
          {/if}
          {#if kept && !allowed}
            <p>
              Skyreader needs your permission to write to {kept.provider === 'bookmarks'
                ? 'your bookmarks'
                : integrationLabel(kept.provider)} first.
            </p>
          {/if}
        {/if}
        {#if everything}
          <p>While they’re public, deleting a save is final: there’s no 30 days to get it back.</p>
          {#if !isPublic}
            <p>
              <button type="button" class="inline" onclick={onSome} disabled={busy}>
                Share only some of them instead
              </button>
            </p>
          {/if}
        {/if}
        <p class="quiet">
          <a
            href={docsUrl(everything ? 'saveBacking' : 'sharedCollections')}
            target="_blank"
            rel="noopener noreferrer">Learn more</a
          >
        </p>
      {/if}
    </form>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#snippet footer()}
    {#if action || !ready}
      <button type="button" class="btn btn-secondary" onclick={onclose} disabled={busy}>
        Cancel
      </button>
    {:else if sharedUri}
      <button
        type="button"
        class="btn btn-secondary"
        onclick={() => void copySharedLink(sharedUri)}
      >
        Copy link
      </button>
    {/if}
    {#if ready}
      <button
        type="submit"
        form="who-can-see"
        class="btn btn-primary"
        disabled={busy ||
          auth.grantingPermissions ||
          (Boolean(action) && (!shelfStore.canWrite || (who === 'anyone' && !kept)))}
      >
        {action ?? 'Done'}
      </button>
    {/if}
  {/snippet}
</Modal>

<style>
  p {
    margin: 0 0 1rem;
    font-size: var(--text-md);
    line-height: var(--leading-normal);
  }

  form > p:last-child {
    margin-bottom: 0;
  }

  .who {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;
    margin: 0 0 1rem;
    padding: 0;
    border: none;
  }

  .who label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.75rem 0.875rem;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .who label:has(:checked) {
    border-color: var(--color-primary);
    box-shadow: inset 0 0 0 1px var(--color-primary);
    color: var(--color-primary);
  }

  .who label:has(:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .who input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.375rem 1rem;
    margin: 0 0 1rem;
    font-size: var(--text-md);
    line-height: var(--leading-normal);
  }

  dt {
    color: var(--color-text-secondary);
  }

  dd {
    margin: 0;
  }

  .check {
    display: flex;
    align-items: baseline;
    gap: 0.625rem;
    margin-bottom: 1rem;
    font-size: var(--text-md);
    cursor: pointer;
  }

  .check input {
    accent-color: var(--color-primary);
  }

  .inline {
    padding: 0;
    border: none;
    background: none;
    color: var(--color-primary);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .inline:hover,
  a:hover {
    text-decoration: underline;
  }

  a {
    color: var(--color-primary);
  }

  .quiet {
    font-size: var(--text-sm);
  }

  .error {
    color: var(--color-error);
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>
