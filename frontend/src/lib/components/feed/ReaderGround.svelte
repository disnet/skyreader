<script lang="ts" module>
  import type { IconName } from '$lib/components/Icon.svelte';

  /** A round button under the page. */
  export interface GroundAction {
    /** Set where the label changes, so the button (and focus on it) stays. */
    id?: string;
    label: string;
    icon?: IconName;
    /** Drawn in place of an icon ("Aa"). */
    glyph?: string;
    count?: number;
    active?: boolean;
    disabled?: boolean;
    onclick: () => void;
  }

  /** A row in one of the ground's lists. */
  export interface GroundRow {
    /** As GroundAction's. */
    id?: string;
    label: string;
    hint?: string;
    icon: IconName;
    /** Set for a switch: whether it's on. */
    on?: boolean;
    danger?: boolean;
    disabled?: boolean;
    onclick?: () => void;
    /** Opens these under it. */
    submenu?: GroundRow[];
  }
</script>

<script lang="ts">
  // What's under the phone reader's page: everything to do with the open piece.
  // Stepped back, the page sits over a row of collections and a row of actions;
  // pulled further it's a thumbnail in the corner and the rest follows as a
  // list. Collections, tags, sharing and appearance open in place, so nothing
  // slides over the page (`useReaderStage` moves between them).
  import { untrack } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import GroundList from '$lib/components/feed/GroundList.svelte';
  import GroundLook from '$lib/components/feed/GroundLook.svelte';
  import type { ReaderDeskHook } from '$lib/hooks/useReaderDesk.svelte';
  import type { ReaderStage } from '$lib/hooks/useReaderStage.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import type { ReaderViewMode } from '$lib/stores/preferences.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import type { ItemTags, SavedItem } from '$lib/types';
  import { STAGE_TOP } from '$lib/utils/readerStage';
  import { pinnedFirst } from '$lib/utils/shelf';

  let {
    stage,
    title,
    source,
    left,
    save,
    onSave,
    itemKey,
    itemType,
    actions,
    rows,
    shareRows,
    publicRows,
    look,
    desk,
  }: {
    stage: ReaderStage;
    title: string;
    source: string;
    /** "6 min left". */
    left: string;
    /** The save to file; without one, collections offer `onSave` instead. */
    save: SavedItem | undefined;
    onSave?: () => void;
    itemKey: string;
    itemType: ItemTags['itemType'];
    actions: GroundAction[];
    rows: GroundRow[];
    shareRows: GroundRow[];
    /** The ways of sharing that anyone can see. */
    publicRows: GroundRow[];
    look: {
      mode: ReaderViewMode;
      onmode: (mode: ReaderViewMode) => void;
      swipe: boolean;
      change: (apply: () => void) => void;
    };
    desk: ReaderDeskHook;
  } = $props();

  // A few collections within reach: the ones it's in, the pinned ones, then the
  // next in the reader's own order. Chosen before the page steps back, so they
  // don't move about under a finger as they're ticked.
  const CHIPS = 6;
  let memberOf = $derived(save ? shelfStore.collectionIdsFor(save) : []);
  let chipIds = $state.raw<string[]>([]);
  let chipsFor = '';
  $effect.pre(() => {
    if (stage.posed && chipsFor === itemKey && untrack(() => chipIds.length > 0)) return;
    chipsFor = itemKey;
    const pinned = pinnedFirst(shelfStore.collections).map((c) => c.id);
    chipIds = [...new Set([...memberOf, ...pinned])].slice(0, Math.max(CHIPS, memberOf.length));
  });
  let chips = $derived(
    [...new Set([...chipIds, ...memberOf])].flatMap(
      (id) => shelfStore.collections.find((c) => c.id === id) ?? []
    )
  );

  let canFile = $derived(Boolean(save) && shelfStore.canWrite);

  // One change at a time: the store undoes a refused one by putting back the
  // lists as they were before it, which would take a later one with it.
  let queue: Promise<unknown> = Promise.resolve();
  function toggleCollection(id: string) {
    const target = save;
    if (!target || !canFile) return;
    queue = queue.then(() =>
      shelfStore.collectionIdsFor(target).includes(id)
        ? shelfStore.removeItem(id, target.rkey)
        : shelfStore.addItems(id, [target])
    );
  }

  async function createCollection(name: string): Promise<boolean> {
    const target = save;
    if (!target) return false;
    await queue;
    const id = await shelfStore.create(name);
    if (id) await shelfStore.addItems(id, [target]);
    return Boolean(id);
  }

  let itemTags = $derived(itemLabelsStore.getTagsForItem(itemKey));

  let opened = $state<string | null>(null);
  $effect(() => {
    if (!stage.posed) opened = null;
  });

  let groundEl = $state<HTMLDivElement>();
  let level = $derived(stage.level);
  // Coming off the page, or opening a list, focus moves to what's now showing.
  let lastPlace = '';
  $effect(() => {
    const place = level === 0 || desk.moving || desk.picking ? '' : `${stage.view}`;
    if (place && place !== lastPlace) {
      groundEl?.querySelector<HTMLElement>('[data-stage-view].at')?.focus({ preventScroll: true });
    }
    lastPlace = place;
  });

  let { p, q } = $derived(stage);
  let shown = $derived(Math.max(0, Math.min(1, p * 1.8 - 0.8)) * (1 - desk.reveal));
  let restShown = $derived(Math.max(0, Math.min(1, q * 1.6 - 0.6)));
</script>

{#snippet list(items: GroundRow[])}
  {#each items as row (row.id ?? row.label)}
    <button
      type="button"
      class="row"
      class:danger={row.danger}
      role={row.on === undefined ? undefined : 'switch'}
      aria-checked={row.on}
      aria-expanded={row.submenu ? opened === row.label : undefined}
      disabled={row.disabled}
      onclick={() => {
        if (row.submenu) opened = opened === row.label ? null : row.label;
        else row.onclick?.();
      }}
    >
      <Icon name={row.icon} size={20} />
      <span class="row-text">
        {row.label}
        {#if row.hint}<small>{row.hint}</small>{/if}
      </span>
      {#if row.on !== undefined}
        <span class="knob" aria-hidden="true"></span>
      {:else if row.submenu}
        <Icon name={opened === row.label ? 'chevron-up' : 'chevron-down'} size={18} />
      {/if}
    </button>
    {#if row.submenu && opened === row.label}
      <div class="sub">{@render list(row.submenu)}</div>
    {/if}
  {/each}
{/snippet}

{#snippet heading(text: string)}
  <div class="head">
    <button type="button" aria-label="Back to all actions" onclick={() => stage.back()}>
      <Icon name="chevron-left" size={22} />
    </button>
    <h2>{text}</h2>
  </div>
{/snippet}

<div
  class="ground"
  class:still={stage.dragging}
  class:up={level === 2}
  style:--stage-top={STAGE_TOP}
  style:visibility={stage.posed ? undefined : 'hidden'}
  inert={level === 0 || desk.moving || desk.picking}
  bind:this={groundEl}
  use:stage.ground
>
  <div
    class="over"
    style:opacity={shown * Math.max(0, 1 - 3 * q) * Math.max(0, 1 - 2 * Math.abs(stage.x))}
    aria-hidden={level === 2}
  >
    <b>{title}</b>
    {#if left}<span>{left}</span>{/if}
  </div>
  <div class="beside" style:opacity={Math.max(0, 2 * q - 1)} aria-hidden={level !== 2}>
    <b>{title}</b>
    {#if source}<span>{source}</span>{/if}
    {#if left}<span>{left}</span>{/if}
  </div>

  <div class="under" style:--q={q} style:opacity={shown}>
    <div
      class="view"
      class:at={stage.view === 'all'}
      inert={stage.view !== 'all'}
      data-stage-view
      tabindex="-1"
      role="group"
      aria-label="This piece"
    >
      {#if save}
        <div class="chips">
          {#each chips as c (c.id)}
            <button
              type="button"
              class="chip"
              aria-pressed={memberOf.includes(c.id)}
              disabled={!canFile}
              onclick={() => toggleCollection(c.id)}>{c.name}</button
            >
          {/each}
          <button type="button" class="chip" onclick={() => stage.open('collections')}>
            {chips.length > 0 ? 'All collections' : 'Add to a collection'}
          </button>
        </div>
      {:else if onSave}
        <div class="chips">
          <button type="button" class="chip" onclick={onSave}>Save to file it in collections</button
          >
        </div>
      {/if}

      <div class="actions">
        {#each actions as action (action.id ?? action.label)}
          <button
            type="button"
            class:active={action.active}
            disabled={action.disabled}
            aria-label={action.count ? `${action.label}, ${action.count}` : undefined}
            onclick={action.onclick}
          >
            <span class="round" class:glyph={action.glyph}>
              {#if action.icon}<Icon name={action.icon} size={22} />{:else}<span aria-hidden="true"
                  >{action.glyph}</span
                >{/if}
              {#if action.count}<em>{action.count}</em>{/if}
            </span>
            {action.label}
          </button>
        {/each}
      </div>

      <div
        class="rest"
        style:opacity={restShown}
        style:visibility={level === 2 || q > 0 ? undefined : 'hidden'}
        inert={level !== 2}
      >
        {@render list(rows)}
      </div>
    </div>

    <div
      class="view"
      class:at={stage.view === 'look'}
      inert={stage.view !== 'look'}
      data-stage-view
      tabindex="-1"
      role="group"
      aria-label="Appearance"
    >
      {@render heading('Appearance')}
      <GroundLook {...look} />
    </div>

    {#if stage.view === 'collections'}
      <div class="view at" data-stage-view tabindex="-1" role="group" aria-label="Collections">
        {@render heading('Collections')}
        <GroundList
          noun="collection"
          items={pinnedFirst(shelfStore.collections).map((c) => ({
            id: c.id,
            label: c.name,
            hint: String(c.items.length),
            checked: memberOf.includes(c.id),
            pinned: Boolean(c.pinned),
          }))}
          disabled={!canFile || shelfStore.loading}
          note={!canFile
            ? 'Filing needs an account and a connection.'
            : shelfStore.loading
              ? 'Loading your collections…'
              : undefined}
          ontoggle={toggleCollection}
          onpin={(id, pinned) => void shelfStore.setPinned(id, pinned)}
          oncreate={createCollection}
          onescape={() => stage.back()}
        />
      </div>
    {:else if stage.view === 'tags'}
      <div class="view at" data-stage-view tabindex="-1" role="group" aria-label="Tags">
        {@render heading('Tags')}
        <GroundList
          noun="tag"
          items={itemLabelsStore.allTags.map((tag) => ({
            id: tag,
            label: tag,
            checked: itemTags.includes(tag),
          }))}
          ontoggle={(tag) => void itemLabelsStore.toggleTag(itemKey, itemType, tag)}
          oncreate={(tag) => itemLabelsStore.addTag(itemKey, itemType, tag).then(() => true)}
          onescape={() => stage.back()}
        />
      </div>
    {:else if stage.view === 'share'}
      <div class="view at" data-stage-view tabindex="-1" role="group" aria-label="Share">
        {@render heading('Share')}
        {@render list(shareRows)}
        {#if publicRows.length > 0}
          <h3>Public: anyone can see these</h3>
          {@render list(publicRows)}
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .ground {
    position: fixed;
    inset: 0;
    z-index: 100;
    container-type: size;
    overflow: hidden;
    background: var(--ground);
    color: var(--color-text);
    user-select: none;
    -webkit-user-select: none;
    --ease: cubic-bezier(0.2, 0.8, 0.3, 1);
  }

  .over,
  .beside,
  .under {
    position: absolute;
    transition:
      opacity 0.4s var(--ease),
      transform 0.4s var(--ease);
  }

  .still :is(.over, .beside, .under, .rest) {
    transition: none;
  }

  .over {
    top: max(5.2cqh, env(safe-area-inset-top, 0px) + 4px);
    right: 48px;
    left: 48px;
    text-align: center;
  }

  .over b,
  .over span {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .over span,
  .beside span {
    color: var(--ground-dim);
  }

  @container (max-height: 640px) {
    .over span {
      display: none;
    }
  }

  .beside {
    top: var(--stage-top);
    right: 20px;
    left: calc(36px + 15cqw);
    display: grid;
    align-content: center;
    gap: 3px;
    height: 15cqh;
    pointer-events: none;
  }

  .beside b {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    font-size: var(--text-xl);
    line-height: 1.25;
  }

  /* Under the stepped back page, then up beside the small one. */
  .under {
    --from: 68.5cqh;
    --to: calc(var(--stage-top) + 15cqh + 16px);
    top: 0;
    right: 0;
    left: 0;
    height: calc(100cqh - var(--to));
    transform: translateY(calc(var(--from) + var(--q) * (var(--to) - var(--from))));
  }

  .view {
    position: absolute;
    inset: 0;
    visibility: hidden;
    overflow: hidden;
    padding: 0 20px calc(24px + env(safe-area-inset-bottom, 0px));
    outline: none;
    opacity: 0;
    overscroll-behavior: contain;
    scrollbar-width: none;
    touch-action: pan-x;
    transition:
      opacity 0.2s,
      visibility 0.2s;
  }

  .view.at {
    visibility: inherit;
    opacity: 1;
    /* Visible at once: a view still counted as hidden can't take focus. */
    transition: opacity 0.2s;
  }

  .up .view {
    overflow-y: auto;
    touch-action: pan-x pan-y;
  }

  button {
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .chips {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    margin: 0 -20px;
    padding: 4px 20px;
    scrollbar-width: none;
    touch-action: pan-x;
  }

  .chip {
    flex: none;
    height: 40px;
    padding: 0 15px;
    border-radius: 20px;
    background: var(--ground-card);
    white-space: nowrap;
  }

  .chip[aria-pressed='true'] {
    background: var(--color-primary);
    color: var(--ground-on-primary);
    font-weight: var(--weight-semibold);
  }

  .actions {
    display: flex;
    justify-content: space-between;
    margin: 12px -6px 0;
  }

  .actions button {
    display: grid;
    flex: 1 1 0;
    justify-items: center;
    gap: 6px;
    min-width: 0;
    padding: 0;
    border-radius: 12px;
    font-size: var(--text-xs);
    white-space: nowrap;
  }

  .round {
    position: relative;
    display: grid;
    place-items: center;
    width: 54px;
    height: 54px;
    border-radius: 27px;
    background: var(--ground-card);
  }

  .round.glyph {
    font-family: var(--font-serif);
    font-size: 1.1875rem;
    font-weight: var(--weight-semibold);
  }

  .active .round {
    background: var(--color-primary);
    color: var(--ground-on-primary);
  }

  .round em {
    position: absolute;
    top: -3px;
    right: -3px;
    min-width: 21px;
    padding: 0 5px;
    border-radius: 11px;
    background: var(--color-primary);
    color: var(--ground-on-primary);
    font-style: normal;
    font-weight: var(--weight-semibold);
    font-variant-numeric: tabular-nums;
    line-height: 21px;
  }

  .rest {
    margin-top: 18px;
    transition: opacity 0.4s var(--ease);
  }

  .row {
    display: flex;
    align-items: center;
    gap: 14px;
    width: 100%;
    min-height: 52px;
    padding: 7px 0;
    border-top: 1px solid var(--ground-rule);
    text-align: left;
  }

  .row > :global(.icon) {
    flex: none;
    color: var(--ground-dim);
  }

  .row-text {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .row small {
    display: block;
    color: var(--ground-dim);
    font-size: var(--text-sm);
  }

  .row.danger,
  .row.danger > :global(.icon) {
    color: var(--ground-danger);
  }

  .sub {
    padding-left: 34px;
  }

  .knob {
    position: relative;
    flex: none;
    width: 46px;
    height: 28px;
    border-radius: 14px;
    background: color-mix(in srgb, var(--ground-dim) 65%, var(--ground));
  }

  .knob::after {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 22px;
    height: 22px;
    border-radius: 11px;
    background: #fff;
    transition: transform 0.18s;
  }

  [aria-checked='true'] > .knob {
    background: var(--color-primary);
  }

  [aria-checked='true'] > .knob::after {
    transform: translateX(18px);
  }

  .head {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 44px;
    margin-left: -12px;
  }

  .head button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
  }

  .head h2 {
    margin: 0;
    font-size: var(--text-xl);
    font-weight: var(--weight-bold, 700);
  }

  h3 {
    margin: 0;
    padding: 18px 0 6px;
    color: var(--ground-dim);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  @media (prefers-reduced-motion: reduce) {
    .over,
    .beside,
    .under,
    .view,
    .rest,
    .knob::after {
      transition: none;
    }
  }
</style>
