<script lang="ts">
  /**
   * Notes clipped to a card: a tab on the card's top edge, and when it's
   * open, the notes stacked beside the card. They go wherever the card goes.
   */
  import Icon from './Icon.svelte';
  import { ATTACHED_TEXT_MAX, type CanvasNode } from '../lib/canvas/model';
  import { attachNote, moveAttachedNote, removeAttachedNote, setNotesOpen, updateAttachedNote } from '../lib/canvas/store.svelte';
  import { ui } from '../lib/ui.svelte';
  import { reducedMotion, view } from '../lib/canvas/view.svelte';

  let { node }: { node: CanvasNode } = $props();

  const notes = $derived(node.notes ?? []);
  const open = $derived(!!node.notesOpen && notes.length > 0);
  let panel: HTMLDivElement | undefined = $state();
  /**
   * A note being dragged to another place in the stack. It follows the
   * pointer, lifted, while the others slide out of its way; the stack is only
   * reordered when it's let go. Distances are in canvas units.
   */
  let drag = $state<{
    id: string;
    /** Where it started in the stack, and where it would land now. */
    from: number;
    to: number;
    /** How far it has been carried from where it started. */
    dy: number;
    /** Its height plus the gap below it: how far the others move aside. */
    room: number;
  } | null>(null);
  /** A note just let go, sliding the last bit into its new place. */
  let settling = $state<{ id: string; dy: number; go: boolean } | null>(null);
  /** The press that started a drag was a drag, so the click that follows it doesn't open the note. */
  let dragged = false;
  const GAP = 8;

  function add(index?: number) {
    const id = attachNote(node.id, index);
    if (id) ui.editingNote = id;
  }

  function onTab() {
    if (!notes.length) add();
    else setNotesOpen([node.id], !node.notesOpen);
  }

  /** Grow a note's field with its text. */
  function autosize(el: HTMLTextAreaElement) {
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    el.addEventListener('input', fit);
    const id = requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => {
      cancelAnimationFrame(id);
      el.removeEventListener('input', fit);
    };
  }

  /** Set while a note being written moves in the stack: moving it can blur it, which isn't the writer leaving. */
  let moving = false;

  function finish(id: string, text: string) {
    if (moving) return;
    if (ui.editingNote === id) ui.editingNote = null;
    // A note left empty wasn't wanted.
    if (!text.trim()) removeAttachedNote(node.id, id);
  }

  function onEditKey(e: KeyboardEvent, id: string, index: number) {
    e.stopPropagation();
    const el = e.currentTarget as HTMLTextAreaElement;
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      el.blur();
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // Move the note up or down the stack, keeping the cursor where it was.
      e.preventDefault();
      const caret = [el.selectionStart, el.selectionEnd] as const;
      moving = true;
      moveAttachedNote(node.id, id, index + (e.key === 'ArrowUp' ? -1 : 1));
      requestAnimationFrame(() => {
        moving = false;
        ui.editingNote = id;
        const moved = panel?.querySelector<HTMLTextAreaElement>(`[data-att="${id}"] textarea`);
        moved?.focus();
        moved?.setSelectionRange(...caret);
      });
    }
  }

  /**
   * Press on a note (its text or its grip) and move to pick it up. A press on
   * the grip lifts it at once; on the text, only once it moves a few pixels,
   * so a plain click still opens it for writing.
   */
  function onNoteDown(e: PointerEvent, id: string, fromGrip: boolean) {
    if (e.button !== 0 || !panel || drag) return;
    if (fromGrip) e.preventDefault();
    dragged = false;
    const z = view.zoom || 1;
    const startY = e.clientY;
    let from = -1;
    let boxes: { mid: number; h: number }[] = [];
    /**
     * Measured when it's picked up, not on the press: the press may have
     * ended the writing of another note, which can resize or remove it.
     * Layout positions (not drawn ones), in canvas units, so a note still
     * settling from the last drop doesn't throw them off.
     */
    const lift = () => {
      const els = [...(panel?.querySelectorAll<HTMLElement>('[data-att]') ?? [])];
      from = els.findIndex((el) => el.dataset.att === id);
      if (from < 0) return false;
      boxes = els.map((el) => ({ mid: el.offsetTop + el.offsetHeight / 2, h: el.offsetHeight }));
      dragged = true;
      settling = null;
      drag = { id, from, to: from, dy: 0, room: boxes[from].h + GAP };
      return true;
    };
    if (fromGrip && !lift()) return;
    const move = (ev: PointerEvent) => {
      const dy = (ev.clientY - startY) / z;
      if (!drag) {
        if (from >= 0 || Math.abs(ev.clientY - startY) < 5 || !lift()) return;
      }
      if (!drag) return;
      // It goes after every other note whose middle its own middle has passed.
      const mid = boxes[from].mid + dy;
      const to = boxes.filter((b, i) => i !== from && b.mid < mid).length;
      drag = { ...drag, dy, to };
    };
    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      // The click that follows a drag isn't a click on the note; any later one is.
      setTimeout(() => (dragged = false));
      if (!drag) return;
      // Taken over by the browser (a touch scroll): put it back where it was.
      if (ev.type === 'pointercancel') {
        drag = null;
        return;
      }
      const { to, dy } = drag;
      // Where it was let go, against where it now belongs: the rest of the way is the settle.
      let landed = 0;
      if (to > from) for (let i = from + 1; i <= to; i++) landed += boxes[i].h + GAP;
      else for (let i = to; i < from; i++) landed -= boxes[i].h + GAP;
      drag = null;
      // Moving the note being written can blur it; that isn't the writer leaving.
      const writing = ui.editingNote;
      moving = true;
      moveAttachedNote(node.id, id, to);
      requestAnimationFrame(() => {
        moving = false;
        if (writing) {
          ui.editingNote = writing;
          panel?.querySelector<HTMLTextAreaElement>(`[data-att="${writing}"] textarea`)?.focus();
        }
      });
      if (reducedMotion()) return;
      settling = { id, dy: dy - landed, go: false };
      // Two frames: the first draws it where it was let go, the second lets it slide home.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (settling?.id === id) settling = { ...settling, go: true };
        }),
      );
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  /** Where a note is drawn while one is dragged or settling: carried, or moved aside, or where it sits. */
  function shift(id: string, i: number): string | undefined {
    if (drag) {
      if (id === drag.id) return `translateY(${drag.dy}px) rotate(-1.2deg) scale(1.03)`;
      if (drag.to > drag.from && i > drag.from && i <= drag.to) return `translateY(${-drag.room}px)`;
      if (drag.to < drag.from && i >= drag.to && i < drag.from) return `translateY(${drag.room}px)`;
      return undefined;
    }
    if (settling?.id === id && !settling.go) return `translateY(${settling.dy}px) rotate(-1.2deg) scale(1.03)`;
    return undefined;
  }

  const stop = (e: Event) => e.stopPropagation();
  /**
   * A press of the main button stays with the notes. Others go on to the card,
   * so right-click opens its menu and right- or middle-drag pans as on any card.
   */
  const keepPress = (e: PointerEvent) => {
    if (e.button === 0) e.stopPropagation();
  };
  /** Keys pressed on the notes' buttons (Delete, Enter, G…) aren't the canvas's. */
  const keepKeys = (e: KeyboardEvent) => e.stopPropagation();
</script>

<button
  class="att-tab"
  class:empty={!notes.length}
  class:open
  title={!notes.length ? 'Attach a note' : open ? 'Hide attached notes' : 'Show attached notes'}
  aria-label={!notes.length ? 'Attach a note' : open ? 'Hide attached notes' : `Show ${notes.length} attached note${notes.length === 1 ? '' : 's'}`}
  aria-expanded={notes.length ? open : undefined}
  onpointerdown={keepPress}
  onkeydown={keepKeys}
  ondblclick={stop}
  onclick={(e) => {
    e.stopPropagation();
    onTab();
  }}
>
  {#if notes.length}
    <Icon name="note" size={13} /><span class="count">{notes.length}</span>
  {:else}
    <Icon name="plus" size={13} />
  {/if}
</button>

{#if open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div class="att-panel" bind:this={panel} onpointerdown={keepPress} onkeydown={keepKeys} ondblclick={stop} role="list" aria-label="Attached notes">
    {#each notes as a, i (a.id)}
      <div
        class="att"
        class:dragging={drag?.id === a.id}
        class:shifting={!!drag && drag.id !== a.id}
        class:settling={settling?.id === a.id && settling.go}
        style:transform={shift(a.id, i)}
        ontransitionend={(e) => {
          if (e.target === e.currentTarget && e.propertyName === 'transform' && settling?.id === a.id && settling.go) settling = null;
        }}
        data-att={a.id}
        role="listitem"
      >
        <span
            class="grip"
            title="Drag to reorder (or Alt+↑/↓ while writing)"
            role="presentation"
            onpointerdown={(e) => onNoteDown(e, a.id, true)}><Icon name="grip" size={16} /></span
          >
          <button class="att-btn" title="Remove this note" aria-label="Remove this note" onclick={() => removeAttachedNote(node.id, a.id)}
            ><Icon name="close" size={11} /></button
          >
        {#if ui.editingNote === a.id}
          <textarea
            class="att-edit"
            rows="1"
            value={a.text}
            maxlength={ATTACHED_TEXT_MAX}
            placeholder="Write a note"
            aria-label="Attached note"
            {@attach autosize}
            oninput={(e) => updateAttachedNote(node.id, a.id, e.currentTarget.value)}
            onblur={(e) => finish(a.id, e.currentTarget.value)}
            onkeydown={(e) => onEditKey(e, a.id, i)}
          ></textarea>
        {:else}
          <button
            class="att-text"
            title="Click to edit, or drag to move"
            onpointerdown={(e) => onNoteDown(e, a.id, false)}
            onclick={() => {
              if (dragged) dragged = false;
              else ui.editingNote = a.id;
            }}
          >{a.text || 'Write a note'}</button>
        {/if}
      </div>
    {/each}
    <button class="att-add" onclick={() => add()} title="Attach another note"><Icon name="plus" size={13} /> Note</button>
  </div>
{/if}

<style>
  /*
   * A sticky-note flag tucked behind the card: it sits under the card's body
   * (z-index -1 inside the card), so only its top peeks out above the edge.
   */
  .att-tab {
    position: absolute;
    z-index: -1;
    right: 16px;
    top: -19px;
    /* How far down the flag the card's edge falls: where its shadow lands. */
    --edge: 19px;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    gap: 3px;
    height: 32px;
    min-width: 30px;
    padding: 3px 7px 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 4px 4px 0 0;
    /* The shadow the card casts where it covers the flag, over the paper. */
    background:
      linear-gradient(to bottom, transparent calc(var(--edge) - 5px), rgb(60 50 10 / 0.09) var(--edge)),
      linear-gradient(to bottom, #fff7c7, #ffeb8f);
    box-shadow:
      0 -1px 0 rgb(120 100 20 / 0.12),
      0 -2px 6px rgb(20 24 40 / 0.08);
    color: #6b5a12;
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    line-height: 14px;
    cursor: pointer;
    transform: rotate(-2deg);
    transform-origin: 50% 100%;
    transition:
      transform 0.15s ease-out,
      opacity 0.1s;
  }
  .att-tab:hover,
  .att-tab:focus-visible {
    transform: translateY(-3px) rotate(-2deg);
    --edge: 22px;
  }
  /* Pulled up a little further while its notes are out. */
  .att-tab.open {
    transform: translateY(-4px) rotate(0deg);
    --edge: 23px;
    background:
      linear-gradient(to bottom, transparent calc(var(--edge) - 5px), rgb(60 50 10 / 0.09) var(--edge)),
      linear-gradient(to bottom, #ffef9e, #ffe56b);
  }
  /* With no notes yet, a blank paper flag that shows only where handles do: on hover or when selected. */
  /*
   * With no notes yet, a blank paper flag that shows only where handles do: on
   * hover or when selected. It lingers a moment after the pointer leaves the
   * card, so it can still be reached on the way to it.
   */
  .att-tab.empty {
    opacity: 0;
    pointer-events: none;
    transition:
      transform 0.15s ease-out,
      opacity 0.2s ease-in 0.6s,
      pointer-events 0s linear 0.8s;
    transition-behavior: allow-discrete;
    background:
      linear-gradient(to bottom, transparent calc(var(--edge) - 5px), rgb(20 24 40 / 0.07) var(--edge)),
      linear-gradient(to bottom, #ffffff, #f1f2f5);
    color: var(--ink-soft);
  }
  :global(.node:hover) > .att-tab.empty,
  :global(.node.selected) > .att-tab.empty,
  .att-tab.empty:focus-visible {
    opacity: 1;
    pointer-events: auto;
    transition:
      transform 0.15s ease-out,
      opacity 0.1s,
      pointer-events 0s;
  }
  @media (prefers-reduced-motion: reduce) {
    .att-tab {
      transition: opacity 0.1s;
    }
  }
  :global(.viewport.diving) .att-tab {
    opacity: 0;
  }
  .count {
    font-variant-numeric: tabular-nums;
  }
  .att-panel {
    position: absolute;
    left: calc(100% + 14px);
    top: 0;
    width: 220px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    cursor: default;
  }
  .att {
    position: relative;
    background: #fff4b8;
    border: 1px solid rgb(20 24 40 / 0.08);
    border-radius: 10px;
    box-shadow: var(--shadow-sm), 0 4px 12px rgb(20 24 40 / 0.06);
  }
  /* Picked up: above the others, with the shadow of something held off the page. */
  .att.dragging {
    z-index: 1;
    cursor: grabbing;
    box-shadow:
      0 2px 4px rgb(20 24 40 / 0.08),
      0 14px 30px rgb(20 24 40 / 0.2);
  }
  .att.dragging .att-text {
    cursor: grabbing;
  }
  .att.dragging > .att-btn {
    opacity: 0;
  }
  /* The others make room for it. */
  .att.shifting {
    transition: transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  /* Let go: it drops into place with a little give. */
  .att.settling {
    z-index: 1;
    transition:
      transform 0.28s cubic-bezier(0.3, 1.35, 0.5, 1),
      box-shadow 0.28s ease-out;
  }
  @media (prefers-reduced-motion: reduce) {
    .att.shifting,
    .att.settling {
      transition: none;
    }
  }
  /* The grip and × sit just outside the note, so its text keeps even margins. */
  .grip,
  .att-btn {
    position: absolute;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .att:hover > .grip,
  .att:hover > .att-btn,
  .att.dragging > .grip,
  .att:focus-within > .att-btn,
  .att-btn:focus-visible {
    opacity: 1;
  }
  .grip {
    left: 100%;
    top: 7px;
    padding: 2px;
    color: var(--ink-soft);
    cursor: grab;
    touch-action: none;
  }
  .att.dragging .grip {
    cursor: grabbing;
  }
  .att-btn {
    top: -7px;
    right: -7px;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 1px solid rgb(20 24 40 / 0.12);
    border-radius: 50%;
    background: var(--paper);
    color: var(--ink-soft);
    box-shadow: var(--shadow-sm);
    cursor: pointer;
  }
  .att-btn:hover {
    color: var(--danger);
  }
  .att-text,
  .att-edit {
    display: block;
    width: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
    border: 0;
    background: transparent;
    font: inherit;
    font-size: 13.5px;
    line-height: 1.35;
    color: var(--ink);
    text-align: left;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .att-text {
    cursor: grab;
    touch-action: none;
  }
  .att-edit {
    resize: none;
    outline: none;
    overflow: hidden;
  }
  .att-add {
    align-self: flex-start;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 3px 9px;
    border: 1px dashed rgb(20 24 40 / 0.2);
    border-radius: 999px;
    background: rgb(255 255 255 / 0.7);
    color: var(--ink-soft);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .att-add:hover {
    color: var(--accent);
    border-color: var(--accent);
  }
</style>
