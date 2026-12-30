<script lang="ts">
  // Where a public collection is kept: a new one on Semble or Margin, one of theirs
  // there, or a tag on their public bookmarks (the shared records kipclip and other
  // apps write, where a tag stands in for a collection: services/bookmark-tags.ts).
  // One list, for making a collection public (WhoCanSee) and for bringing one in
  // (BringIn), which has no new ones to offer.
  import Icon from '$lib/components/Icon.svelte';
  import { api } from '$lib/services/api';
  import { auth } from '$lib/stores/auth.svelte';
  import { collectionsStore } from '$lib/stores/collections.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { integrationLabel } from '$lib/types';
  import { normalizeBookmarkTag } from '$lib/utils/bookmarkTag';
  import { untrack } from 'svelte';
  import { ABOUT_APP, allowLabel, type AppScopes, type KeptIn } from './keptIn';

  interface Props {
    /** The one chosen; null while there's none, or what's typed can't be a tag. */
    kept: KeptIn | null;
    /** Offer new ones. */
    fresh?: boolean;
    /** Offer their bookmarks: Everything can't be a tag. */
    bookmarks?: boolean;
    scopes: AppScopes;
    /** Where allowing an app comes back to. */
    returnUrl: string;
    disabled?: boolean;
  }

  let {
    kept = $bindable(),
    fresh = false,
    bookmarks = true,
    scopes,
    returnUrl,
    disabled = false,
  }: Props = $props();

  const APPS = ['semble', 'margin'] as const;
  // Fewer than this are quicker to look through than to search.
  const SEARCH_AT = 8;
  const NEW_TAG = 'tag';

  const uid = $props.id();
  // The chosen row: `new:<app>`, NEW_TAG, `tag:<tag>`, or a collection's at-uri. A tag
  // chosen before this was put away comes back as typed: the list may not be here yet.
  let row = $state(
    untrack(() => (kept?.tag ? NEW_TAG : kept ? (kept.uri ?? `new:${kept.provider}`) : ''))
  );
  let typed = $state(untrack(() => kept?.tag ?? ''));
  let search = $state('');
  let tags = $state<Array<{ tag: string; count: number }> | null>(null);
  let tagsFailed = $state(false);

  $effect(() => {
    for (const app of APPS) if (scopes[app]) void collectionsStore.loadAndRefresh(app);
  });

  let tagsAsked = false;
  $effect(() => {
    if (!bookmarks || !scopes.bookmarks || tagsAsked) return;
    tagsAsked = true;
    api.getBookmarkTags().then(
      (res) => (tags = res.tags),
      () => {
        tags = [];
        tagsFailed = true;
      }
    );
  });

  // Each goes with one collection here, so those that have one aren't offered. Nor is
  // the one that holds every save, which the server refuses.
  let used = $derived(
    new Set([
      ...shelfStore.collections.map((c) => c.link?.uri),
      saveBackingStore.backing && 'collectionUri' in saveBackingStore.backing
        ? saveBackingStore.backing.collectionUri
        : null,
    ])
  );
  let usedTags = $derived(
    new Set(
      shelfStore.collections
        .filter((c) => c.link?.provider === 'bookmarks')
        .map((c) => c.link?.tag ?? '')
    )
  );

  let q = $derived(search.trim().replace(/^#+/, '').toLowerCase());
  const has = (text: string | null | undefined) => (text ?? '').toLowerCase().includes(q);
  let groups = $derived(
    APPS.map((app) => {
      const all = collectionsStore.collections[app].filter((c) => !used.has(c.uri));
      return {
        app,
        total: all.length,
        // By name, so one is where you'd look for it.
        items: all
          // The chosen one stays in sight: it's what the button acts on.
          .filter((c) => !q || c.uri === row || has(c.name) || has(c.description))
          .sort((a, b) =>
            (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })
          ),
      };
    })
  );
  let ownTags = $derived((tags ?? []).filter((t) => !usedTags.has(t.tag)));
  let shownTags = $derived(ownTags.filter((t) => !q || row === `tag:${t.tag}` || has(t.tag)));
  let total = $derived(groups.reduce((n, g) => n + g.total, 0) + ownTags.length);

  let newTag = $derived(normalizeBookmarkTag(typed) ?? '');
  let taken = $derived(row === NEW_TAG && usedTags.has(newTag));

  // Return in a field isn't an answer: this may be in a form that makes things public.
  function stay(e: KeyboardEvent) {
    if (e.key === 'Enter') e.preventDefault();
  }

  function choose(next: string) {
    row = next;
    if (next.startsWith('new:')) kept = { provider: next.slice(4) as KeptIn['provider'] };
    else if (next === NEW_TAG)
      kept = newTag && !usedTags.has(newTag) ? { provider: 'bookmarks', tag: newTag } : null;
    else if (next.startsWith('tag:')) kept = { provider: 'bookmarks', tag: next.slice(4) };
    else {
      for (const app of APPS) {
        const c = collectionsStore.collections[app].find((c) => c.uri === next);
        if (c)
          kept = {
            provider: app,
            uri: c.uri,
            name: c.name || 'Untitled',
            description: c.description,
          };
      }
    }
  }
</script>

{#snippet option(value: string, name: string, about?: string | null)}
  <label class="option" class:chosen={row === value}>
    <input
      type="radio"
      name="{uid}-kept"
      {value}
      checked={row === value}
      onchange={() => choose(value)}
      {disabled}
    />
    <span>
      {name}
      {#if about}<small>{about}</small>{/if}
    </span>
  </label>
{/snippet}

{#snippet allow(provider: KeptIn['provider'])}
  <button
    type="button"
    class="allow"
    onclick={() => auth.grantPermissions([provider], returnUrl)}
    disabled={disabled || auth.grantingPermissions}
  >
    {allowLabel(provider)}
  </button>
{/snippet}

{#if total > SEARCH_AT}
  <input
    class="search"
    type="search"
    placeholder="Search yours"
    aria-label="Search yours"
    bind:value={search}
    onkeydown={stay}
  />
{/if}

<div class="kept" role="radiogroup" aria-label={fresh ? 'Where it’s kept' : 'Which one'}>
  {#if fresh}
    {#each APPS.filter((app) => !q || row === `new:${app}`) as app (app)}
      {@render option(
        `new:${app}`,
        `New collection on ${integrationLabel(app)}`,
        ABOUT_APP[app].replace(/^an/, 'An')
      )}
    {/each}
  {/if}
  {#each groups as { app, items, total: all } (app)}
    {@const name = integrationLabel(app)}
    <div role="group" aria-label="Yours on {name}">
      <h3><Icon name={app} size={14} /> Yours on {name}</h3>
      {#if !scopes[app]}
        {@render allow(app)}
      {:else if all === 0}
        <p>
          {collectionsStore.loading[app]
            ? 'Loading…'
            : collectionsStore.error[app]
              ? `Couldn't load your ${name} collections.`
              : 'None that aren’t on your Shelf already.'}
        </p>
      {:else}
        {#each items as c (c.uri)}
          {@render option(c.uri, c.name || 'Untitled', c.description)}
        {:else}
          <p>None match “{search.trim()}”.</p>
        {/each}
      {/if}
    </div>
  {/each}
  {#if bookmarks}
    <div role="group" aria-label="Your public bookmarks">
      <h3><Icon name="tag" size={14} /> Your public bookmarks, by tag</h3>
      {#if !scopes.bookmarks}
        {@render allow('bookmarks')}
      {:else if tags === null}
        <p>Loading…</p>
      {:else}
        {#if fresh && (!q || row === NEW_TAG)}
          <div class="option new-tag" class:chosen={row === NEW_TAG}>
            <label>
              <input
                type="radio"
                name="{uid}-kept"
                value={NEW_TAG}
                checked={row === NEW_TAG}
                onchange={() => choose(NEW_TAG)}
                {disabled}
              />
              New tag
            </label>
            <input
              type="text"
              placeholder="Tag name"
              aria-label="New tag name"
              maxlength="64"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              bind:value={typed}
              onkeydown={stay}
              onfocus={() => choose(NEW_TAG)}
              oninput={() => choose(NEW_TAG)}
              {disabled}
            />
          </div>
          {#if taken}
            <p class="error" role="alert">
              Another of your collections is kept under “{newTag}” already.
            </p>
          {/if}
        {/if}
        {#each shownTags as t (t.tag)}
          {@render option(
            `tag:${t.tag}`,
            t.tag,
            t.count === 1 ? '1 bookmark' : `${t.count.toLocaleString()} bookmarks`
          )}
        {:else}
          {#if tagsFailed}
            <p>Couldn't load your tags.</p>
          {:else if q && ownTags.length > 0}
            <p>None match “{search.trim()}”.</p>
          {:else if !fresh}
            <p>None that aren’t on your Shelf already.</p>
          {/if}
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .kept {
    max-height: min(19rem, 42vh);
    margin-bottom: 1rem;
    padding: 0.25rem;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .option {
    display: flex;
    align-items: baseline;
    gap: 0.625rem;
    padding: 0.5rem 0.625rem;
    border-radius: 6px;
    font-size: var(--text-md);
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .option:hover {
    background: var(--color-bg-secondary);
  }

  .option.chosen {
    background: var(--color-sidebar-active);
  }

  input[type='radio'] {
    flex-shrink: 0;
    margin: 0;
    accent-color: var(--color-primary);
  }

  small {
    display: block;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  h3 {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    margin: 0.75rem 0.625rem 0.25rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  p {
    margin: 0.25rem 0.625rem 0.5rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .error {
    color: var(--color-error);
  }

  .new-tag {
    align-items: center;
  }

  .new-tag label {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.625rem;
    white-space: nowrap;
    cursor: pointer;
  }

  input[type='text'],
  .search {
    min-width: 0;
    padding: 0.4rem 0.6rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
  }

  input[type='text'] {
    flex: 0 1 11rem;
  }

  .search {
    width: 100%;
    margin-bottom: 0.5rem;
  }

  /* Below 16px, iOS zooms the page to the field. */
  @media (hover: none) and (pointer: coarse) {
    input[type='text'],
    .search {
      font-size: 1rem;
    }
  }

  .allow {
    margin: 0.25rem 0.625rem 0.5rem;
    padding: 0.35rem 0.7rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: none;
    color: var(--color-primary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .allow:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
