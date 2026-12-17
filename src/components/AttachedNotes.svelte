<script lang="ts">
  /**
   * Notes clipped to a card: a tab on the card's top edge, and when it's
   * open, the notes stacked beside the card. They go wherever the card goes.
   */
  import Icon from './Icon.svelte';
  import { ATTACHED_TEXT_MAX, type CanvasNode } from '../lib/canvas/model';
  import { attachNote, moveAttachedNote, removeAttachedNote, setNotesOpen, updateAttachedNote } from '../lib/canvas/store.svelte';
  import { ui } from '../lib/ui.svelte';

  let { node }: { node: CanvasNode } = $props();

  const notes = $derived(node.notes ?? []);
  const open = $derived(!!node.notesOpen && notes.length > 0);
  let panel: HTMLDivElement | undefined = $state();
  /** The note being dragged to another place in the stack. */
  let dragging = $state<string | null>(null);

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
   * Drag a note by its grip. The pointer is followed on the window: moving the
   * note in the list can lose a capture held by the grip.
   */
  function onGripDown(e: PointerEvent, id: string) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    dragging = id;
    const move = (ev: PointerEvent) => onGripMove(ev, id);
    const end = () => {
      dragging = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  /** While dragging a note by its grip: it takes the place among the others that the pointer is at. */
  function onGripMove(e: PointerEvent, id: string) {
    if (dragging !== id || !panel) return;
    const others = [...panel.querySelectorAll<HTMLElement>('[data-att]')].filter((el) => el.dataset.att !== id);
    const index = others.filter((el) => {
      const r = el.getBoundingClientRect();
      return e.clientY > r.top + r.height / 2;
    }).length;
    moveAttachedNote(node.id, id, index);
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
      <div class="att" class:dragging={dragging === a.id} data-att={a.id} role="listitem">
        <span
            class="grip"
            title="Drag to reorder (or Alt+↑/↓ while writing)"
            role="presentation"
            onpointerdown={(e) => onGripDown(e, a.id)}><Icon name="grip" size={16} /></span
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
          <button class="att-text" title="Click to edit" onclick={() => (ui.editingNote = a.id)}>{a.text || 'Write a note'}</button>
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
  .att-tab.empty {
    opacity: 0;
    pointer-events: none;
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
  .att.dragging {
    box-shadow: var(--shadow-sm), 0 10px 24px rgb(20 24 40 / 0.16);
    outline: 2px solid var(--accent);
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
    top: 50%;
    transform: translateY(-50%);
    padding: 4px 2px;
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
    cursor: text;
    user-select: text;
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
