<script lang="ts">
  // One save on the Shelf, as a cover (grid) or a row (list). The cover is the
  // save's own image (a book's own cover) when it has one, else a plain typographic
  // cover: its title over the opening of its own text (a paper's abstract, an
  // article's summary), fading out down the page, with who wrote it at the foot.
  // Books and PDFs rarely carry an image, and a placeholder graphic would be
  // decoration standing in for the text. The text is the cover.
  import Icon from '$lib/components/Icon.svelte';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import LibraryChip from '$lib/components/library/LibraryChip.svelte';
  import ConnectionsBadge from '$lib/components/library/ConnectionsBadge.svelte';
  import WatchBadge from '$lib/components/library/WatchBadge.svelte';
  import { savedWatchesStore } from '$lib/stores/savedWatches.svelte';
  import { resurfaceStore } from '$lib/stores/resurface.svelte';
  import { resurfaceMenuLabel } from '$lib/utils/resurface';
  import SelectCheck from '$lib/components/library/SelectCheck.svelte';
  import { savedConnectionsStore } from '$lib/stores/savedConnections.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { savedCoverUrl } from '$lib/services/api';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { isSavedItemArchived } from '$lib/utils/savedPile';
  import { decodeEntities } from '$lib/utils/entities';
  import { formatRelativeTime } from '$lib/utils/date';
  import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
  import { SHELF_KIND_LABEL, shelfKind, type ShelfEntry } from '$lib/utils/shelf';

  interface Props {
    entry: ShelfEntry;
    view: 'grid' | 'list';
    highlightCount: number;
    /** The collection being shown, when the Shelf is filtered to one. */
    collectionId?: string | null;
    /** Offer Move up / Move down (a collection in its own order). */
    reorderable?: boolean;
    isFirst?: boolean;
    isLast?: boolean;
    onOpen: () => void;
    /** Among the pieces kept by hand (`shelfStore.kept`): offers the way out. */
    inKept?: boolean;
    /** Done with it, or back in the Queue. It stays on the Shelf either way. */
    onSetDone?: (done: boolean) => void;
    onDelete?: () => void;
    /** Select mode: a tap toggles the item instead of opening it. */
    selecting?: boolean;
    selected?: boolean;
    onToggleSelect?: () => void;
    /** Its name while it moves to or from its pile (ShelfPiles). */
    transitionName?: string;
    /** In a shared collection: who added it, how many have read it. */
    note?: string | null;
    /** In a shared collection, a piece that isn't this reader's: they can keep it. */
    onSave?: () => Promise<unknown>;
    /** And its text is being fetched, to open. */
    opening?: boolean;
  }

  let {
    entry,
    view,
    highlightCount,
    collectionId = null,
    reorderable = false,
    isFirst = false,
    isLast = false,
    onOpen,
    inKept = false,
    onSetDone,
    onDelete,
    selecting = false,
    selected = false,
    onToggleSelect,
    transitionName,
    note = null,
    onSave,
    opening = false,
  }: Props = $props();

  function activate() {
    if (selecting) onToggleSelect?.();
    else onOpen();
  }

  let save = $derived(entry.save);
  let key = $derived(savedItemDisplayKey(save));
  let title = $derived(decodeEntities(save.title || '') || save.domain || save.url || 'Untitled');
  let byline = $derived(save.author || save.domain || '');
  let kind = $derived(shelfKind(save));
  // The save's own summary, unless it only repeats the title.
  let excerpt = $derived.by(() => {
    const text = decodeEntities(save.description || '').trim();
    if (!text) return '';
    const norm = (t: string) => t.toLowerCase().replace(/\W+/g, '');
    return norm(text) === norm(title) ? '' : text;
  });
  // The cover's foot: a PDF's or book's author, else the article's site.
  let coverByline = $derived(kind === 'article' ? save.domain || save.author : save.author);
  let percent = $derived(entry.progress === null ? null : Math.round(entry.progress * 100));
  let image = $derived(savedCoverUrl(save));
  let imageFailed = $state(false);
  let menuOpen = $state(false);
  // Every save is here, so each says whether it's still to read.
  let mine = $derived(Boolean(save.rkey));
  let done = $derived(
    mine ? isSavedItemArchived(save, itemLabelsStore.isArchived) : Boolean(entry.shared?.readByMe)
  );
  let saving = $state(false);
  async function keep() {
    saving = true;
    await onSave?.();
    saving = false;
  }
  // Connections other people drew off this save since the reader last looked.
  let newConnections = $derived(savedConnectionsStore.unseen(save.rkey));
  // Updates on it, if the reader watches it.
  let watchUpdates = $derived(savedWatchesStore.unseen(save.rkey));
  let watching = $derived(savedWatchesStore.isWatched(save.rkey));
  let comesBack = $derived(resurfaceStore.get(save));

  let menuItems = $derived.by(() => {
    const items: {
      label: string;
      icon?: string;
      variant?: 'default' | 'danger';
      active?: boolean;
      onclick: () => void;
    }[] = [];
    if (!mine) {
      if (!done && onSetDone) {
        items.push({ label: 'Done', icon: 'check', onclick: () => onSetDone(true) });
      }
      if (onSave) items.push({ label: 'Save', icon: 'inbox-down', onclick: () => void keep() });
      items.push({
        label: 'Open original',
        icon: 'external-link',
        onclick: () => window.open(save.url, '_blank', 'noopener'),
      });
      return items;
    }
    items.push({
      label: done ? 'Put back in the Queue' : 'Done',
      icon: done ? 'inbox-up' : 'check',
      onclick: () => onSetDone?.(!done),
    });
    if (auth.user) {
      items.push({
        label: 'Add to collection',
        icon: 'folder-plus',
        onclick: () => shelfStore.openPicker(save),
      });
    }
    if (collectionId && reorderable) {
      if (!isFirst) {
        items.push({
          label: 'Move up',
          icon: 'arrow-up',
          onclick: () => void shelfStore.moveItem(collectionId, save.rkey, -1),
        });
      }
      if (!isLast) {
        items.push({
          label: 'Move down',
          icon: 'arrow-down',
          onclick: () => void shelfStore.moveItem(collectionId, save.rkey, 1),
        });
      }
    }
    if (collectionId) {
      items.push({
        label: 'Remove from collection',
        icon: 'minus',
        onclick: () => void shelfStore.removeItem(collectionId, save.rkey),
      });
    }
    if (inKept) {
      items.push({
        label: 'Take out of Kept',
        icon: 'minus',
        onclick: () => void shelfStore.letGo(save),
      });
    }
    if (auth.user && save.url) {
      items.push({
        label: watching ? 'Stop watching' : 'Watch for updates',
        icon: 'bell',
        onclick: () => void savedWatchesStore.setWatching([save.rkey], !watching),
      });
    }
    items.push({
      label: resurfaceMenuLabel(comesBack, Date.now()),
      icon: 'clock',
      active: Boolean(comesBack),
      onclick: () => resurfaceStore.openFor(save),
    });
    items.push({
      label: 'Edit details',
      icon: 'edit',
      onclick: () => savesStore.openEditor(save.rkey),
    });
    if (onDelete) {
      items.push({ label: 'Delete', icon: 'trash', variant: 'danger', onclick: onDelete });
    }
    return items;
  });
</script>

{#snippet doneChip()}
  {#if mine || done}<LibraryChip label={done ? '✓ Done' : 'In your Queue'} />{/if}
{/snippet}

{#snippet saveButton()}
  {#if onSave && !mine && !selecting}
    <button class="save" onclick={keep} disabled={saving} aria-label="Save {title}">
      <Icon name="inbox-down" size={12} />
      {saving ? 'Saving…' : 'Save'}
    </button>
  {/if}
{/snippet}

{#snippet comesBackChip()}
  {#if comesBack}
    <LibraryChip label={resurfaceMenuLabel(comesBack, Date.now())} />
  {/if}
{/snippet}

{#if view === 'grid'}
  <article
    class="shelf-card"
    style:view-transition-name={transitionName}
    data-lies={key}
    class:menu-open={menuOpen}
    class:selected
  >
    <!-- The cover repeats the title button below it, so it's one tab stop and
         one name, not two. -->
    <button class="cover-btn" class:selecting onclick={activate} tabindex="-1" aria-hidden="true">
      {#if selecting}<span class="cover-check"><SelectCheck checked={selected} /></span>{/if}
      {#if image && !imageFailed}
        <img
          class="cover-img"
          src={image}
          alt=""
          loading="lazy"
          onerror={() => (imageFailed = true)}
        />
      {:else}
        <div class="cover-type" data-kind={kind} class:has-excerpt={!!excerpt}>
          <span class="cover-title">{title}</span>
          {#if excerpt}<span class="cover-excerpt">{excerpt}</span>{/if}
          {#if coverByline}<span class="cover-author">{coverByline}</span>{/if}
        </div>
      {/if}
      {#if percent !== null}
        <span class="progress" aria-label={`${percent}% read`}>
          <span class="progress-fill" style="width: {percent}%"></span>
        </span>
      {/if}
    </button>
    <div class="card-body">
      <button
        class="card-title"
        data-step={key}
        onclick={activate}
        aria-pressed={selecting ? selected : undefined}>{title}</button
      >
      <div class="card-meta">
        <span class="kind">{SHELF_KIND_LABEL[kind]}</span>
        {#if byline}<span class="byline">{byline}</span>{/if}
      </div>
      {#if opening || note}<div class="card-note">{opening ? 'Opening…' : note}</div>{/if}
      <div class="card-chip">
        {#if newConnections > 0}<ConnectionsBadge
            count={newConnections}
          />{/if}{#if watchUpdates > 0}<WatchBadge count={watchUpdates} />{/if}
        {@render doneChip()}
        {@render comesBackChip()}
        {@render saveButton()}
      </div>
      {#if !selecting}
        <div class="card-menu">
          <PopoverMenu items={menuItems} bind:open={menuOpen} />
        </div>
      {/if}
    </div>
  </article>
{:else}
  <article class="row" data-lies={key} class:menu-open={menuOpen} class:selected>
    <button
      class="row-main"
      data-step={key}
      onclick={activate}
      aria-pressed={selecting ? selected : undefined}
    >
      <span class="row-icon" aria-hidden="true">
        {#if selecting}
          <SelectCheck checked={selected} />
        {:else}
          <Icon name={kind === 'article' ? 'file-text' : 'book-open'} size={16} />
        {/if}
      </span>
      <span class="row-text">
        <span class="row-title">{title}</span>
        <span class="row-meta">
          <span class="kind">{SHELF_KIND_LABEL[kind]}</span>
          {#if byline}<span>{byline}</span>{/if}
          {#if opening || note}<span>{opening ? 'Opening…' : note}</span>{/if}
          {#if percent !== null}<span>{percent}% read</span>{/if}
          {#if highlightCount > 0}
            <span class="hl"
              ><Icon name="highlighter" size={11} />
              {highlightCount}</span
            >
          {/if}
          {#if entry.lastActivityAt > 0}
            <span>Opened {formatRelativeTime(entry.lastActivityAt)}</span>
          {/if}
          {#if newConnections > 0}<ConnectionsBadge
              count={newConnections}
            />{/if}{#if watchUpdates > 0}<WatchBadge count={watchUpdates} />{/if}
          {@render doneChip()}
          {@render comesBackChip()}
        </span>
      </span>
    </button>
    {@render saveButton()}
    {#if !selecting}
      <div class="row-menu">
        <PopoverMenu items={menuItems} bind:open={menuOpen} />
      </div>
    {/if}
  </article>
{/if}

<style>
  /* --- Grid --- */
  .shelf-card {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .cover-btn {
    position: relative;
    display: block;
    width: 100%;
    aspect-ratio: 2 / 3;
    padding: 0;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    overflow: hidden;
    background: var(--color-bg-secondary);
    cursor: pointer;
  }

  .cover-btn:focus-visible,
  .card-title:focus-visible,
  .row-main:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .cover-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .cover-type {
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.875rem 0.75rem;
    text-align: left;
    box-sizing: border-box;
  }

  /* A PDF is a printed page: white, like the page it opens to. */
  .cover-type[data-kind='pdf'] {
    background: var(--color-bg);
  }

  /* A book's spine edge: the one quiet cue that this is a book, not a page. */
  .cover-type[data-kind='book'] {
    border-left: 6px solid var(--color-border);
  }

  .cover-title {
    font-family: var(--font-serif);
    font-size: var(--text-lg);
    line-height: var(--leading-tight);
    color: var(--color-text);
    display: -webkit-box;
    -webkit-line-clamp: 6;
    line-clamp: 6;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
    flex-shrink: 0;
  }

  /* With text under it, the title steps down so the page has room to start. */
  .has-excerpt .cover-title {
    font-size: var(--text-md);
    -webkit-line-clamp: 4;
    line-clamp: 4;
  }

  /* The opening of the save's own text, running off the bottom of the page. */
  .cover-excerpt {
    flex: 1 1 0;
    min-height: 0;
    overflow: hidden;
    font-family: var(--font-serif);
    font-size: var(--text-xs);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
    overflow-wrap: anywhere;
    hyphens: auto;
    -webkit-mask-image: linear-gradient(to bottom, #000 55%, transparent);
    mask-image: linear-gradient(to bottom, #000 55%, transparent);
  }

  .cover-author {
    margin-top: auto;
    flex-shrink: 0;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Top right, with the typographic cover's title stepping aside for it. */
  .cover-check {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    z-index: 1;
    display: flex;
  }

  .cover-btn.selecting .cover-type {
    padding-right: 2rem;
  }

  .shelf-card.selected .cover-btn {
    outline: 2px solid var(--color-primary);
    outline-offset: -1px;
  }

  .row.selected {
    background: var(--color-sidebar-active);
  }

  .progress {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 3px;
    background: rgba(0, 0, 0, 0.08);
  }

  .progress-fill {
    display: block;
    height: 100%;
    background: var(--color-primary);
  }

  .card-body {
    position: relative;
    padding: 0.5rem 1.75rem 0 0;
  }

  .card-title {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    padding: 0;
    border: none;
    background: none;
    text-align: left;
    font: inherit;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    line-height: var(--leading-snug);
    color: var(--color-text);
    cursor: pointer;
    overflow-wrap: anywhere;
  }

  .card-meta {
    display: flex;
    gap: 0.375rem;
    margin-top: 0.125rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
    min-width: 0;
  }

  .byline {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .kind {
    flex-shrink: 0;
    font-weight: var(--weight-medium);
  }

  .card-note {
    margin-top: 0.125rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
    overflow-wrap: anywhere;
  }

  .save {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 0.25rem;
    padding: 0.125rem 0.5rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    background: none;
    color: var(--color-primary);
    font: inherit;
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .save:hover:not(:disabled) {
    background: var(--color-bg-secondary);
  }

  .save:disabled {
    cursor: default;
  }

  .save:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  @media (hover: none) and (pointer: coarse) {
    .save {
      padding: 0.375rem 0.75rem;
    }
  }

  .card-chip {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    margin-top: 0.25rem;
  }

  .card-menu {
    position: absolute;
    top: 0.25rem;
    right: -0.25rem;
  }

  /* --- Grid, on the ground: the Queue's cards (feed/SavedCard's tile) --- */
  :global(html.new-design) {
    .shelf-card:has(.card-title:focus-visible) {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }

    .card-title:focus-visible {
      outline: none;
    }

    .shelf-card {
      position: relative;
      height: 17rem;
      border-radius: 14px;
      background: var(--color-bg);
      box-shadow: var(--shadow-ground);
    }

    .shelf-card.menu-open {
      z-index: 2;
    }

    .shelf-card.selected {
      outline: 2px solid var(--color-primary);
    }

    .cover-btn {
      flex: 1;
      min-height: 0;
      aspect-ratio: auto;
      border: none;
      border-radius: 14px 14px 0 0;
      background: none;
      box-shadow: none;
    }

    .shelf-card.selected .cover-btn {
      outline: none;
    }

    .cover-img,
    .cover-type {
      mask-image: linear-gradient(#000 60%, transparent);
    }

    .cover-type {
      padding: 1rem 2.5rem 0 1rem;
      border: none;
    }

    /* The card says both just below. */
    .has-excerpt .cover-title,
    .cover-author {
      display: none;
    }

    .cover-excerpt {
      font-size: var(--text-md);
      color: var(--color-text);
      mask-image: none;
    }

    .progress {
      height: 2px;
    }

    .card-body {
      position: static;
      padding: 0.5rem 1rem 0.875rem;
    }

    .card-title {
      -webkit-line-clamp: 3;
      line-clamp: 3;
      font-weight: var(--weight-semibold);
    }

    .card-menu {
      top: 0.375rem;
      right: 0.375rem;
      border-radius: 8px;
      background: var(--color-bg);
    }
  }

  @media (hover: hover) {
    :global(html.new-design) .shelf-card:not(:hover, :focus-within, .menu-open) .card-menu {
      opacity: 0;
    }
  }

  /* --- List --- */
  .row {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    border-radius: 8px;
    transition: background-color 0.15s;
  }

  .row:hover,
  .row.menu-open {
    background: var(--color-bg-secondary);
  }

  .row-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    padding: 0.75rem 0.5rem;
    border: none;
    background: none;
    text-align: left;
    font: inherit;
    color: inherit;
    cursor: pointer;
    border-radius: 8px;
  }

  .row-icon {
    flex-shrink: 0;
    margin-top: 0.125rem;
    color: var(--color-text-secondary);
  }

  .row-text {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .row-title {
    font-size: var(--text-lg);
    font-weight: var(--weight-medium);
    line-height: var(--leading-snug);
    color: var(--color-text);
    overflow-wrap: anywhere;
  }

  .row-meta {
    display: flex;
    flex-wrap: wrap;
    column-gap: 0.75rem;
    row-gap: 0.125rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .hl {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }

  .row-menu {
    flex-shrink: 0;
    padding-right: 0.25rem;
  }

  @media (prefers-color-scheme: dark) {
    .progress {
      background: rgba(255, 255, 255, 0.12);
    }
  }
</style>
