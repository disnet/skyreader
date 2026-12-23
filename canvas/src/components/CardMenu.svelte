<script lang="ts">
  import Icon from './Icon.svelte';
  import { ATTACHED_MAX, openNotes, CANVAS_REF, GROUP, isCollectionRef, isFrame, NOTE, withMembers, type CanvasNode, type NodeColor } from '../lib/canvas/model';
  import {
    addToCollection,
    isBusy,
    collectable,
    collectionMembers,
    copyAsGroup,
    refreshCollection,
    removeFromCollection,
    yourCollections,
    yourCollectionsOf,
  } from '../lib/canvas/collections.svelte';
  import { yourCardsOf } from '../lib/sources/sembleCollections';
  import { library } from '../lib/library.svelte';
  import { auth } from '../lib/atproto/auth.svelte';
  import { enterCanvas } from '../lib/canvas/nested.svelte';
  import { attachNote, board, type CanvasListing, bringToFront, dragGroup, findNode, removeNodes, sendToBack, setNotesOpen, updateNode } from '../lib/canvas/store.svelte';
  import { canTidy, focusCanvas, makeCanvas, makeGroup, moveToCanvas, noteToCard, tidySelection, ui } from '../lib/ui.svelte';
  import { isLinkLike } from '../lib/atproto/fromUrl';
  import { COLORS, SWATCH } from '../lib/canvas/colors';
  import { presetKind } from '../lib/canvas/presets.svelte';
  import PresetPicker from './PresetPicker.svelte';
  import { nodeSubjects } from '../lib/canvas/backlinks.svelte';
  import { enterPdf, pdfAsText, pdfCards, pdfGrids } from '../lib/pdf/pdf.svelte';

  let {
    x,
    y,
    onclose,
    onconnect,
    onbacklinks,
    onpick,
    oncantopen,
  }: {
    /** Where it was asked for, in viewport pixels. */
    x: number;
    y: number;
    onclose: () => void;
    /** Start connecting from this card, as a click on its dot does. */
    onconnect: (id: string) => void;
    /** Show this card's backlinks beside it. */
    onbacklinks: (id: string) => void;
    /** Start picking more cards by tapping them. */
    onpick: () => void;
    oncantopen: (err: unknown) => void;
  } = $props();

  let el: HTMLDivElement | undefined = $state();
  let w = $state(0);
  let h = $state(0);

  // The menu acts on the selection, which a right-click on a card makes sure includes it.
  const cards = $derived(board.selected.map((id) => findNode(id)).filter((n): n is CanvasNode => !!n));
  const single = $derived(cards.length === 1 ? cards[0] : undefined);
  const isGroup = $derived(single?.content.$type === GROUP);
  /** Selected cards with attached notes, and whether any of those are folded away. */
  const withNotes = $derived(cards.filter((n) => openNotes(n).length));
  const anyFolded = $derived(withNotes.some((n) => !n.notesOpen));
  /** The selected cards size presets apply to. */
  const sizable = $derived(cards.filter((n) => presetKind(n)));
  /** A Semble collection, Popfeed list or Skyboard board card: its address. */
  const listing = $derived(single && isCollectionRef(single.content) ? single.content.uri : null);
  /** A card Semble can collect, and your collections that hold it already. */
  const collecting = $derived(single && !isFrame(single) && collectable(single) ? single : undefined);
  const mine = $derived(collecting ? yourCollections() : []);
  const holding = $derived(collecting ? yourCollectionsOf(collecting) : []);
  /** Your cards of the page, for taking it out of a collection. */
  function yourCardsFor(n: CanvasNode): string[] {
    const s = auth.current;
    const what = collectable(n);
    if (s.status !== 'signedIn' || !what || !library.semble) return [];
    return yourCardsOf(library.semble.cards, { cardUri: what.cardUri, url: what.page?.url }, s);
  }
  const sharedColor = $derived(cards.length && cards.every((n) => n.color === cards[0].color) ? (cards[0].color ?? null) : undefined);

  // Kept inside the canvas: flipped left or up near the far edges, and never off any side.
  function place(at: number, size: number, room: number) {
    const p = at + size > room - 8 ? at - size : at;
    return Math.max(8, Math.min(p, room - size - 8));
  }
  const left = $derived(place(x, w, el?.parentElement?.clientWidth ?? Infinity));
  const top = $derived(place(y, h, el?.parentElement?.clientHeight ?? Infinity));
  /** In stacking order, bottom first, so moving several keeps them in order among themselves. */
  const stacked = $derived.by(() => {
    const order = new Map((board.canvas?.nodes ?? []).map((n, i) => [n.id, i]));
    return [...cards].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  });

  /** The canvases the selection can move to: not this one, nor one a card being moved opens (it would hold itself). */
  const targets = $derived.by(() => {
    const nodes = board.canvas?.nodes ?? [];
    const moving = withMembers(board.selected, nodes);
    const opens = new Set(nodes.filter((n) => moving.has(n.id) && n.content.$type === CANVAS_REF).map((n) => (n.content as { rkey: string }).rkey));
    return board.list.filter((c) => c.rkey !== board.rkey && !opens.has(c.rkey));
  });
  /** Split into the canvases with a card on this one, and the rest. */
  const inside = $derived.by(() => {
    const here = new Set((board.canvas?.nodes ?? []).flatMap((n) => (n.content.$type === CANVAS_REF ? [n.content.rkey] : [])));
    return targets.filter((c) => here.has(c.rkey));
  });
  const others = $derived(targets.filter((c) => !inside.includes(c)));

  // "Move to canvas" and "Add to collection" each open a submenu beside the menu: on the right, or
  // on the left if there's no room. One at a time.
  type Sub = 'canvas' | 'collection';
  let subOpen = $state<Sub | null>(null);
  let subEl: HTMLDivElement | undefined = $state();
  const hosts: Partial<Record<Sub, HTMLDivElement>> = $state({});
  const subHost = $derived(subOpen ? hosts[subOpen] : undefined);
  let subW = $state(0);
  let subH = $state(0);
  const subLeft = $derived(left + w + subW + 8 > (el?.parentElement?.clientWidth ?? Infinity));
  /** Moved up from the item it opens beside, to stay inside the canvas at the bottom. */
  const subShift = $derived.by(() => {
    const room = el?.parentElement?.clientHeight ?? Infinity;
    const at = top + (subOpen && subHost ? subHost.offsetTop : 0) - 6;
    return Math.min(0, room - 8 - (at + subH));
  });

  function openSub(which: Sub, focusFirst: boolean) {
    subOpen = which;
    if (focusFirst) queueMicrotask(() => subEl?.querySelector<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')?.focus());
  }

  function closeSub() {
    const host = subHost;
    subOpen = null;
    host?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }

  /** Close, and if the keys were with the menu, give them back to the canvas. */
  function close() {
    if (el?.contains(document.activeElement)) focusCanvas();
    onclose();
  }

  $effect(() => {
    // The menu takes the keys (arrows, Esc) without marking an item until an arrow is pressed.
    el?.focus({ preventScroll: true });
  });

  // Nothing selected any more (deleted, undone, another canvas): nothing to act on.
  $effect(() => {
    if (!cards.length) onclose();
  });

  /** Run a menu action, then close, handing the keys back to the canvas. */
  function run(fn: () => unknown) {
    return () => {
      onclose();
      focusCanvas();
      fn();
    };
  }

  function setColor(c: NodeColor | undefined) {
    for (const n of cards) updateNode(n.id, { color: c });
  }

  function onKey(e: KeyboardEvent) {
    e.stopPropagation();
    const inSub = !!subEl?.contains(document.activeElement);
    if (e.key === 'Escape' || (inSub && e.key === 'ArrowLeft')) {
      e.preventDefault();
      if (inSub) closeSub();
      else close();
      return;
    }
    const onHost = (Object.keys(hosts) as Sub[]).find((k) => hosts[k]?.querySelector('[role="menuitem"]') === document.activeElement);
    if (e.key === 'ArrowRight' && !inSub && onHost) {
      e.preventDefault();
      openSub(onHost, true);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...el!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)')].filter((x) => !!subEl?.contains(x) === inSub);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = i < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  }
</script>

{#snippet target(c: CanvasListing)}
  {@const { rkey, visibility } = c}
  <button
    role="menuitem"
    class="menu-item"
    title={c.name}
    onclick={run(() => moveToCanvas(rkey, visibility))}
  >
    <span class="vis" title={visibility}><Icon name={visibility === 'private' ? 'lock' : 'people'} size={14} /></span>
    <span class="grow name">{c.name}</span>
  </button>
{/snippet}

<svelte:window
  onpointerdowncapture={(e) => {
    if (!el?.contains(e.target as Node)) {
      ui.dismissedPress = e.timeStamp;
      close();
    }
  }}
  onblur={onclose}
/>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="menu card-menu"
  role="menu"
  tabindex="-1"
  aria-label={single ? 'Card' : `${cards.length} cards`}
  bind:this={el}
  bind:clientWidth={w}
  bind:clientHeight={h}
  style:left="{left}px"
  style:top="{top}px"
  onpointerdown={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={(e) => e.preventDefault()}
  onkeydown={onKey}
  onfocusout={(e) => {
    // Tabbing away closes it.
    if (e.relatedTarget && !el?.contains(e.relatedTarget as Node)) onclose();
  }}
>
  {#if !single}<div class="menu-label">{cards.length} selected</div>{/if}

  {#if single?.content.$type === CANVAS_REF}
    {@const rkey = single.content.rkey}
    <button role="menuitem" class="menu-item" onclick={run(() => enterCanvas(rkey).catch(oncantopen))}>
      <Icon name="canvas" size={15} /><span class="grow">Open canvas</span><kbd>↵</kbd>
    </button>
  {:else if single?.content.$type === NOTE}
    <button role="menuitem" class="menu-item" onclick={run(() => (ui.editing = single.id))}>
      <Icon name="note" size={15} /><span class="grow">Edit text</span><kbd>↵</kbd>
    </button>
    {#if isLinkLike(single.content.text)}
      {@const id = single.id}
      <button role="menuitem" class="menu-item" onclick={run(() => noteToCard(id))}>
        <Icon name="link" size={15} /><span class="grow">Make link card</span>
      </button>
    {/if}
  {:else if isGroup && single}
    <button role="menuitem" class="menu-item" onclick={run(() => (ui.editing = single.id))}>
      <Icon name="note" size={15} /><span class="grow">Rename</span><kbd>↵</kbd>
    </button>
  {:else if single && pdfCards.has(single.id)}
    {@const id = single.id}
    {@const url = pdfCards.get(id)}
    {#if pdfGrids.has(id)}
      <button role="menuitem" class="menu-item" onclick={run(() => enterPdf(id))}>
        <Icon name="canvas" size={15} /><span class="grow">Open PDF</span><kbd>↵</kbd>
      </button>
    {/if}
    {#if pdfAsText.has(id)}
      <button role="menuitem" class="menu-item" onclick={run(() => pdfAsText.delete(id))}>
        <Icon name="canvas" size={15} /><span class="grow">Show PDF pages</span>
      </button>
    {:else}
      <button role="menuitem" class="menu-item" onclick={run(() => pdfAsText.add(id))}>
        <Icon name="note" size={15} /><span class="grow">Show article text</span>
      </button>
    {/if}
    {#if url}
      <a role="menuitem" class="menu-item plain" href={url} target="_blank" rel="noreferrer" onclick={() => onclose()}>
        <Icon name="link" size={15} /><span class="grow">Open PDF in new tab</span>
      </a>
    {/if}
  {:else if single && listing}
    {@const id = single.id}
    {@const uri = listing}
    <button role="menuitem" class="menu-item" disabled={collectionMembers(uri).state !== 'ok'} onclick={run(() => copyAsGroup(id))}>
      <Icon name="group" size={15} /><span class="grow">Copy as group</span>
    </button>
    <button role="menuitem" class="menu-item" onclick={run(() => refreshCollection(uri))}>
      <Icon name="refresh" size={15} /><span class="grow">Read it again</span>
    </button>
  {/if}

  <div class="swatches" role="group" aria-label="Color">
    {#each COLORS as c}
      <button class="swatch" class:on={sharedColor === c} style:background={SWATCH[c]} title={c} aria-label="Color {c}" onclick={() => setColor(c)}></button>
    {/each}
    <button class="swatch none" class:on={sharedColor === null} title="No color" aria-label="No color" onclick={() => setColor(undefined)}></button>
  </div>
  {#if sizable.length}
    <div class="sizes">
      <span class="grow">Size</span>
      <PresetPicker cards={sizable} />
    </div>
  {/if}
  <div class="menu-sep"></div>

  {#if single && !isFrame(single) && (single.notes?.length ?? 0) < ATTACHED_MAX}
    {@const id = single.id}
    <button
      role="menuitem"
      class="menu-item"
      onclick={() => {
        onclose();
        const note = attachNote(id);
        if (note) ui.editingNote = note;
      }}
    >
      <Icon name="note" size={15} /><span class="grow">Attach a note</span>
    </button>
  {/if}
  {#if withNotes.length}
    <button role="menuitem" class="menu-item" onclick={run(() => setNotesOpen(withNotes.map((n) => n.id), anyFolded))}>
      <Icon name={anyFolded ? 'chevron' : 'minus'} size={15} /><span class="grow">{anyFolded ? 'Show attached notes' : 'Hide attached notes'}</span>
    </button>
  {/if}
  {#if single}
    {@const id = single.id}
    <button role="menuitem" class="menu-item" onclick={run(() => onconnect(id))}>
      <Icon name="link" size={15} /><span class="grow">Connect to…</span>
    </button>
    {#if !isFrame(single) && nodeSubjects(single)}
      <button role="menuitem" class="menu-item" onclick={run(() => onbacklinks(id))}>
        <Icon name="backlinks" size={15} /><span class="grow">Backlinks</span>
      </button>
    {/if}
  {/if}
  <button role="menuitem" class="menu-item touch-only" onclick={run(onpick)}>
    <Icon name="check" size={15} /><span class="grow">Select more</span>
  </button>
  {#if isGroup && single}
    {@const id = single.id}
    <button role="menuitem" class="menu-item" onclick={run(() => removeNodes([id]))}>
      <Icon name="ungroup" size={15} /><span class="grow">Ungroup</span><kbd>Del</kbd>
    </button>
  {:else}
    <button role="menuitem" class="menu-item" onclick={run(makeGroup)}>
      <Icon name="group" size={15} /><span class="grow">Group</span><kbd>G</kbd>
    </button>
  {/if}
  {#if canTidy()}
    <button role="menuitem" class="menu-item" onclick={run(tidySelection)}>
      <Icon name="tidy" size={15} /><span class="grow">Tidy up</span><kbd>T</kbd>
    </button>
  {/if}
  <div
    class="sub-host"
    role="none"
    bind:this={hosts.canvas}
    onpointerenter={(e) => {
      if (e.pointerType === 'mouse') openSub('canvas', false);
    }}
    onpointerleave={(e) => {
      // Not while the keys are in it: closing would drop them on the page.
      if (e.pointerType === 'mouse' && subOpen === 'canvas' && !subEl?.contains(document.activeElement)) subOpen = null;
    }}
  >
    <button
      role="menuitem"
      class="menu-item"
      class:open={subOpen === 'canvas'}
      aria-haspopup="menu"
      aria-expanded={subOpen === 'canvas'}
      onclick={(e) => openSub('canvas', e.detail === 0)}
    >
      <Icon name="canvas" size={15} /><span class="grow">Move to canvas</span><span class="more"><Icon name="chevron" size={13} /></span>
    </button>
    {#if subOpen === 'canvas'}
      <div
        class="menu submenu"
        class:flip={subLeft}
        role="menu"
        aria-label="Move to canvas"
        data-scrollable
        bind:this={subEl}
        bind:clientWidth={subW}
        bind:clientHeight={subH}
        style:top="{subShift - 6}px"
      >
        <button role="menuitem" class="menu-item" onclick={run(makeCanvas)}>
          <Icon name="plus" size={15} /><span class="grow">New canvas</span>
        </button>
        {#if targets.length}
          <div class="menu-sep"></div>
          <div class="scroll">
            {#if inside.length}
              <div class="menu-label">Inside this canvas</div>
              {#each inside as c (c.visibility + c.rkey)}{@render target(c)}{/each}
            {/if}
            {#if others.length}
              {#if inside.length}<div class="menu-label">Other canvases</div>{/if}
              {#each others as c (c.visibility + c.rkey)}{@render target(c)}{/each}
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>

  {#if collecting}
    <div
      class="sub-host"
      role="none"
      bind:this={hosts.collection}
      onpointerenter={(e) => {
        if (e.pointerType === 'mouse') openSub('collection', false);
      }}
      onpointerleave={(e) => {
        if (e.pointerType === 'mouse' && subOpen === 'collection' && !subEl?.contains(document.activeElement)) subOpen = null;
      }}
    >
      <button
        role="menuitem"
        class="menu-item"
        class:open={subOpen === 'collection'}
        aria-haspopup="menu"
        aria-expanded={subOpen === 'collection'}
        onclick={(e) => openSub('collection', e.detail === 0)}
      >
        <Icon name="semble" size={15} /><span class="grow">Add to collection</span><span class="more"><Icon name="chevron" size={13} /></span>
      </button>
      {#if subOpen === 'collection'}
        <div
          class="menu submenu"
          class:flip={subLeft}
          role="menu"
          aria-label="Your Semble collections"
          data-scrollable
          bind:this={subEl}
          bind:clientWidth={subW}
          bind:clientHeight={subH}
          style:top="{subShift - 6}px"
        >
          <div class="menu-label">Your Semble collections · public</div>
          {#if !mine.length}
            <div class="menu-note">{library.sembleLoading ? 'Reading them…' : library.sembleError ? library.sembleError : 'You have none yet. Make one in Semble.'}</div>
          {:else}
            <div class="scroll">
              {#each mine as c (c.uri)}
                {@const id = collecting.id}
                {@const holds = holding.some((h) => h.uri === c.uri)}
                {@const cardUris = holds ? yourCardsFor(collecting) : []}
                <button
                  role="menuitemcheckbox"
                  aria-checked={holds}
                  class="menu-item"
                  title={holds ? `In “${c.name}”: take it out` : `Put it in “${c.name}”`}
                  disabled={isBusy(c.uri)}
                  onclick={run(() => (holds ? removeFromCollection(c.uri, cardUris) : addToCollection(c.uri, id)))}
                >
                  <span class="check">{#if holds}<Icon name="check" size={14} />{/if}</span><span class="grow name">{c.name}</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
  {#if !isGroup}
    <div class="menu-sep"></div>
    <button role="menuitem" class="menu-item" onclick={run(() => stacked.forEach((n) => bringToFront(n.id)))}>
      <Icon name="front" size={15} /><span class="grow">Bring to front</span>
    </button>
    <button role="menuitem" class="menu-item" onclick={run(() => [...stacked].reverse().forEach((n) => sendToBack(n.id)))}>
      <Icon name="back" size={15} /><span class="grow">Send to back</span>
    </button>
  {/if}

  <div class="menu-sep"></div>
  {#if isGroup}
    <button role="menuitem" class="menu-item danger" onclick={run(() => removeNodes(dragGroup(cards.map((n) => n.id))))}>
      <Icon name="trash" size={15} /><span class="grow">Remove group and what's in it</span>
    </button>
  {:else}
    <button role="menuitem" class="menu-item danger" onclick={run(() => removeNodes(cards.map((n) => n.id)))}>
      <Icon name="trash" size={15} /><span class="grow">Remove from canvas</span><kbd>Del</kbd>
    </button>
  {/if}
</div>

<style>
  a.menu-item.plain {
    color: inherit;
    text-decoration: none;
    box-sizing: border-box;
  }
  .card-menu {
    min-width: 220px;
    outline: none;
    z-index: 40;
  }
  .grow {
    flex: 1;
  }
  .sub-host {
    position: relative;
  }
  .menu-item.open {
    background: var(--hover);
  }
  .more {
    display: flex;
    color: var(--muted);
    transform: rotate(-90deg);
  }
  .submenu {
    left: calc(100% + 10px);
    min-width: 200px;
    max-width: 280px;
  }
  .submenu.flip {
    left: auto;
    right: calc(100% + 10px);
  }
  /* Bridges the gap to the item it opens from, so the pointer can cross without closing it. */
  .submenu::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: -12px;
    width: 12px;
  }
  .submenu.flip::before {
    left: auto;
    right: -12px;
  }
  .submenu .scroll {
    max-height: 280px;
    overflow-y: auto;
  }
  .submenu .vis {
    display: flex;
    color: var(--muted);
  }
  .submenu .check {
    display: flex;
    width: 15px;
    color: var(--accent);
  }
  .menu-note {
    padding: 4px 9px 6px;
    font-size: 12px;
    color: var(--muted);
    max-width: 240px;
  }
  .submenu .name {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .menu-item kbd {
    margin-left: 12px;
  }
  .swatches {
    display: flex;
    gap: 4px;
    padding: 6px 8px 4px;
  }
  .sizes {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 2px 4px 2px 9px;
    font-size: 13px;
  }
  .swatch {
    width: 20px;
    height: 20px;
    padding: 0;
    border: 1px solid rgb(0 0 0 / 0.1);
    border-radius: 50%;
    cursor: pointer;
  }
  .swatch.none {
    background: linear-gradient(135deg, var(--paper) 45%, var(--danger) 45% 55%, var(--paper) 55%);
  }
  .swatch.on {
    box-shadow: 0 0 0 2px var(--paper), 0 0 0 4px var(--accent);
  }
  @media (pointer: coarse) {
    .swatches {
      gap: 8px;
    }
    .swatch {
      width: 28px;
      height: 28px;
    }
  }
  /* No room beside the menu: what opens from an item unfolds under it, and the whole menu scrolls. */
  @media (max-width: 720px) {
    .card-menu {
      max-height: calc(100% - 16px);
      overflow-y: auto;
      overscroll-behavior: contain;
      touch-action: pan-y;
    }
    .submenu,
    .submenu.flip {
      position: static;
      min-width: 0;
      padding: 0 0 0 14px;
      border: 0;
      box-shadow: none;
    }
    .submenu::before {
      display: none;
    }
    .menu-item.open .more {
      transform: none;
    }
  }
</style>
