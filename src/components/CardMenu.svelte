<script lang="ts">
  import Icon from './Icon.svelte';
  import { ATTACHED_MAX, openNotes, CANVAS_REF, GROUP, isFrame, NOTE, withMembers, type CanvasNode, type NodeColor } from '../lib/canvas/model';
  import { enterCanvas } from '../lib/canvas/nested.svelte';
  import { attachNote, board, type CanvasListing, bringToFront, dragGroup, findNode, removeNodes, sendToBack, setNotesOpen, updateNode } from '../lib/canvas/store.svelte';
  import { canTidy, focusCanvas, makeCanvas, makeGroup, moveToCanvas, noteToCard, tidySelection, ui } from '../lib/ui.svelte';
  import { isLinkLike } from '../lib/atproto/fromUrl';
  import { COLORS, SWATCH } from '../lib/canvas/colors';
  import { presetKind } from '../lib/canvas/presets.svelte';
  import PresetPicker from './PresetPicker.svelte';
  import { nodeUrl } from '../lib/canvas/sembleLinks.svelte';
  import { enterPdf, pdfAsText, pdfCards, pdfGrids } from '../lib/pdf/pdf.svelte';

  let {
    x,
    y,
    onclose,
    onconnect,
    onsemble,
    oncantopen,
  }: {
    /** Where it was asked for, in viewport pixels. */
    x: number;
    y: number;
    onclose: () => void;
    /** Start connecting from this card, as a click on its dot does. */
    onconnect: (id: string) => void;
    /** Show this card's connections on Semble beside it. */
    onsemble: (id: string) => void;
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

  // "Move to canvas" opens a submenu beside the menu: on the right, or on the left if there's no room.
  let subOpen = $state(false);
  let subEl: HTMLDivElement | undefined = $state();
  let subHost: HTMLDivElement | undefined = $state();
  let subW = $state(0);
  let subH = $state(0);
  const subLeft = $derived(left + w + subW + 8 > (el?.parentElement?.clientWidth ?? Infinity));
  /** Moved up from the item it opens beside, to stay inside the canvas at the bottom. */
  const subShift = $derived.by(() => {
    const room = el?.parentElement?.clientHeight ?? Infinity;
    const at = top + (subOpen && subHost ? subHost.offsetTop : 0) - 6;
    return Math.min(0, room - 8 - (at + subH));
  });

  function openSub(focusFirst: boolean) {
    subOpen = true;
    if (focusFirst) queueMicrotask(() => subEl?.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
  }

  function closeSub() {
    subOpen = false;
    subHost?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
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
    if (e.key === 'ArrowRight' && !inSub && subHost?.contains(document.activeElement)) {
      e.preventDefault();
      openSub(true);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...el!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')].filter((x) => !!subEl?.contains(x) === inSub);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = i < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  }
</script>

{#snippet target(c: CanvasListing)}
  {@const { rkey, visibility } = c}
  {@const goesPublic = visibility === 'public' && board.visibility === 'private'}
  <button
    role="menuitem"
    class="menu-item"
    title={goesPublic ? `${c.name}: public, anyone can read what you move there` : c.name}
    onclick={run(() => moveToCanvas(rkey, visibility))}
  >
    <span class="vis" title={visibility}><Icon name={visibility === 'private' ? 'lock' : 'globe'} size={14} /></span>
    <span class="grow name">{c.name}</span>
    {#if goesPublic}<span class="pub">Public</span>{/if}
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
    {#if !isFrame(single) && nodeUrl(single)}
      <button role="menuitem" class="menu-item" onclick={run(() => onsemble(id))}>
        <Icon name="semble" size={15} /><span class="grow">Connections on Semble</span>
      </button>
    {/if}
  {/if}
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
    bind:this={subHost}
    onpointerenter={(e) => {
      if (e.pointerType === 'mouse') openSub(false);
    }}
    onpointerleave={(e) => {
      // Not while the keys are in it: closing would drop them on the page.
      if (e.pointerType === 'mouse' && !subEl?.contains(document.activeElement)) subOpen = false;
    }}
  >
    <button
      role="menuitem"
      class="menu-item"
      class:open={subOpen}
      aria-haspopup="menu"
      aria-expanded={subOpen}
      onclick={(e) => openSub(e.detail === 0)}
    >
      <Icon name="canvas" size={15} /><span class="grow">Move to canvas</span><span class="more"><Icon name="chevron" size={13} /></span>
    </button>
    {#if subOpen}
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
  .submenu .pub {
    font-size: 11px;
    color: var(--muted);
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
</style>
