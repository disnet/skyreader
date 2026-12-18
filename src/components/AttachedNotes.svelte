<script lang="ts">
  /**
   * Notes clipped to a card, like comments on it: stacked beside the card
   * when shown, or folded into a tab on its left edge. A note is resolved
   * rather than deleted (resolved ones show only when asked for); clearing a
   * note's text removes it. They go wherever the card goes.
   */
  import Icon from './Icon.svelte';
  import { ATTACHED_TEXT_MAX, type CanvasNode } from '../lib/canvas/model';
  import {
    attachNote,
    placeAttachedNote,
    removeAttachedNote,
    setNoteResolved,
    setNotesOpen,
    updateAttachedNote,
  } from '../lib/canvas/store.svelte';
  import { ui } from '../lib/ui.svelte';
  import { reducedMotion, view } from '../lib/canvas/view.svelte';
  import { stepFrom } from '../lib/canvas/history.svelte';
  import { fromMarkdown, renderBlocks } from '../lib/sources/articleBody';
  import { backOut, cubicIn, cubicOut } from 'svelte/easing';

  let { node }: { node: CanvasNode } = $props();

  /**
   * A blank note is one being started, or one an undo brought back from
   * before it was written: it isn't saved, so it's only shown while it's
   * being written.
   */
  const notes = $derived((node.notes ?? []).filter((a) => a.text.trim() || ui.editingNote === a.id));
  /** Not yet resolved: what the tab counts. */
  const active = $derived(notes.filter((a) => !a.resolved).length);
  const resolvedCount = $derived(notes.length - active);
  /** Resolved notes are shown only when asked for, here and for now. */
  let showResolved = $state(false);
  const shown = $derived(showResolved ? notes : notes.filter((a) => !a.resolved));
  /** Shown beside the card when asked for and there's something to show; otherwise folded into the tab. */
  const open = $derived(!!node.notesOpen && shown.length > 0);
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

  /** The tab: with notes to show, show them (resolved ones, when they're all there is); otherwise start one. */
  function onTab() {
    if (!notes.length) return add();
    if (!active) showResolved = true;
    setNotesOpen([node.id], true);
  }

  /** Move a note to where position `to` is among the shown notes other than it. */
  function placeAt(id: string, to: number) {
    const others = shown.filter((a) => a.id !== id);
    if (!others.length) return;
    if (to < others.length) placeAttachedNote(node.id, id, { before: others[Math.max(0, to)].id });
    else placeAttachedNote(node.id, id, { after: others[others.length - 1].id });
  }

  /** Grow a note's field with its text. */
  function autosize(el: HTMLTextAreaElement) {
    const id = el.closest<HTMLElement>('[data-att]')?.dataset.att;
    if (id && !startText.has(id)) startText.set(id, el.value);
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    el.addEventListener('input', fit);
    const frame = requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('input', fit);
    };
  }

  /** Set while a note being written moves in the stack: moving it can blur it, which isn't the writer leaving. */
  let moving = false;

  /** What each note said when its writing began, so clearing it to remove it can be undone. */
  const startText = new Map<string, string>();

  function finish(id: string, text: string) {
    if (moving) return;
    if (ui.editingNote === id) ui.editingNote = null;
    const was = startText.get(id) ?? '';
    startText.delete(id);
    if (text.trim()) return;
    // A note left empty goes. One undo brings it back with the text it had, not empty.
    stepFrom(
      (snap) => {
        const a = snap.nodes.find((n) => n.id === node.id)?.notes?.find((x) => x.id === id);
        if (a && was.trim()) a.text = was;
      },
      () => removeAttachedNote(node.id, id),
    );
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
      placeAt(id, index + (e.key === 'ArrowUp' ? -1 : 1));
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
   * Press on a note and move to pick it up. It lifts once it has moved a few
   * pixels, so a plain click still opens it for writing.
   */
  function onNoteDown(e: PointerEvent, id: string) {
    if (e.button !== 0 || !panel || drag) return;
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
      placeAt(id, to);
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
      if (id === drag.id) return `translateY(${drag.dy}px) rotate(1.2deg) scale(1.03)`;
      if (drag.to > drag.from && i > drag.from && i <= drag.to) return `translateY(${-drag.room}px)`;
      if (drag.to < drag.from && i >= drag.to && i < drag.from) return `translateY(${drag.room}px)`;
      return undefined;
    }
    if (settling?.id === id && !settling.go) return `translateY(${settling.dy}px) rotate(1.2deg) scale(1.03)`;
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

  /**
   * Showing: the stack unfolds out of the tab, from the card's top-left
   * corner. Hiding plays it backwards, and the tab slides back out from
   * behind the card as the stack goes.
   */
  function unfold(_el: Element, { out = false } = {}) {
    if (reducedMotion()) return { duration: 0 };
    return {
      duration: out ? 160 : 260,
      easing: out ? cubicIn : backOut,
      css: (t: number) =>
        `opacity: ${Math.min(1, t * 2.5)}; transform-origin: 100% 0; transform: translate(${(1 - t) * 18}px, ${(1 - t) * 8}px) scale(${0.55 + 0.45 * t});`,
    };
  }
  function slideTab(_el: Element) {
    if (reducedMotion()) return { duration: 0 };
    return {
      delay: 90,
      duration: 200,
      easing: cubicOut,
      css: (t: number) => `transform: translateX(${(1 - t) * 14}px) rotate(-2deg);`,
    };
  }
</script>

{#if !open}
  <button
    class="att-tab"
    in:slideTab
    class:empty={!notes.length}
    class:all-resolved={!active && !!resolvedCount}
    title={active ? 'Show attached notes' : resolvedCount ? 'Show resolved notes' : 'Attach a note'}
    aria-label={active
      ? `Show ${active} attached note${active === 1 ? '' : 's'}`
      : resolvedCount
        ? `Show ${resolvedCount} resolved note${resolvedCount === 1 ? '' : 's'}`
        : 'Attach a note'}
    onpointerdown={keepPress}
    onkeydown={keepKeys}
    ondblclick={stop}
    onclick={(e) => {
      e.stopPropagation();
      onTab();
    }}
  >
    {#if active}
      <Icon name="note" size={13} /><span class="count">{active}</span>
    {:else if resolvedCount}
      <Icon name="check" size={13} /><span class="count">{resolvedCount}</span>
    {:else}
      <Icon name="plus" size={13} />
    {/if}
  </button>
{:else}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div class="att-panel" in:unfold out:unfold={{ out: true }} bind:this={panel} onpointerdown={keepPress} onkeydown={keepKeys} ondblclick={stop} role="list" aria-label="Attached notes">
    <button
      class="att-hide"
      onclick={() => {
        showResolved = false;
        setNotesOpen([node.id], false);
      }}
      title="Hide notes"
      aria-label="Hide attached notes"><Icon name="hide" size={12} /></button
    >
    {#each shown as a, i (a.id)}
      <div
        class="att"
        class:resolved={a.resolved}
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
        {#if a.resolved}
          <button class="att-btn" title="Reopen" aria-label="Reopen this note" onclick={() => setNoteResolved(node.id, a.id, false)}
            ><Icon name="undo" size={11} /></button
          >
        {:else}
          <button class="att-btn" title="Resolve" aria-label="Resolve this note" onclick={() => setNoteResolved(node.id, a.id, true)}
            ><Icon name="check" size={12} /></button
          >
        {/if}
        {#if ui.editingNote === a.id}
          <textarea
            class="att-edit"
            rows="1"
            value={a.text}
            maxlength={ATTACHED_TEXT_MAX}
            placeholder="Write a note (clear it to remove)"
            aria-label="Attached note"
            {@attach autosize}
            oninput={(e) => updateAttachedNote(node.id, a.id, e.currentTarget.value)}
            onblur={(e) => finish(a.id, e.currentTarget.value)}
            onkeydown={(e) => onEditKey(e, a.id, i)}
          ></textarea>
        {:else}
          <!-- Its Markdown, built as plain DOM (renderBlocks), never parsed as HTML, as in note
               cards. A press on a link follows it rather than starting a drag or an edit. -->
          {@const blocks = fromMarkdown(a.text, { note: true })}
          <div
            class="att-text md"
            role="button"
            tabindex="0"
            title="Click to edit, or drag to move"
            onpointerdown={(e) => {
              if (e.button === 0 && (e.target as Element).closest?.('a')) return e.stopPropagation();
              onNoteDown(e, a.id);
            }}
            onclick={(e) => {
              const onLink = !!(e.target as Element).closest?.('a');
              // The second click of a double-click doesn't open the link again.
              if (onLink && e.detail > 1) e.preventDefault();
              if (dragged) dragged = false;
              else if (!onLink) ui.editingNote = a.id;
            }}
            onkeydown={(e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                ui.editingNote = a.id;
              }
            }}
            {@attach (el) => el.replaceChildren(blocks.length ? renderBlocks(blocks) : document.createTextNode(a.text || 'Write a note'))}
          ></div>
        {/if}
      </div>
    {/each}
    <div class="att-foot">
      <button class="att-add" onclick={() => add()} title="Attach another note"><Icon name="plus" size={13} /> Note</button>
      {#if resolvedCount}
        <button
          class="att-ctl resolved-toggle"
          aria-pressed={showResolved}
          onclick={() => (showResolved = !showResolved)}
          title={showResolved ? 'Hide resolved notes' : 'Show resolved notes'}
          ><Icon name="check" size={13} /> {resolvedCount} resolved</button
        >
      {/if}
    </div>
  </div>
{/if}

<style>
  /*
   * A sticky-note flag tucked behind the card's left edge, near the top: it
   * sits under the card's body (z-index -1 inside the card), so only its outer
   * part shows. It's there while the notes are folded away, or when there are none.
   */
  .att-tab {
    position: absolute;
    z-index: -1;
    /* Its right part, --tuck wide, is under the card. */
    --tuck: 12px;
    right: calc(100% - var(--tuck));
    top: 14px;
    /* How far in from its right end the card's edge falls: where its shadow lands. */
    --edge: var(--tuck);
    display: flex;
    align-items: center;
    gap: 3px;
    height: 24px;
    padding: 0 calc(var(--tuck) + 4px) 0 6px;
    box-sizing: border-box;
    border: 0;
    border-radius: 4px 0 0 4px;
    /* The shadow the card casts where it covers the flag, over the paper. */
    background:
      linear-gradient(to left, rgb(60 50 10 / 0.09) var(--edge), transparent calc(var(--edge) + 5px)),
      linear-gradient(to right, #fff7c7, #ffeb8f);
    box-shadow:
      -1px 0 0 rgb(120 100 20 / 0.12),
      -2px 0 6px rgb(20 24 40 / 0.08);
    color: #6b5a12;
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    line-height: 14px;
    cursor: pointer;
    transform: rotate(-2deg);
    transform-origin: 100% 50%;
    transition:
      transform 0.15s ease-out,
      opacity 0.1s;
  }
  .att-tab:hover,
  .att-tab:focus-visible {
    transform: translateX(-3px) rotate(-2deg);
    --edge: calc(var(--tuck) + 3px);
  }
  /*
   * With no open notes, a blank paper flag that shows only where handles do: on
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
      linear-gradient(to left, rgb(20 24 40 / 0.07) var(--edge), transparent calc(var(--edge) + 5px)),
      linear-gradient(to right, #ffffff, #f1f2f5);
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
  /* Only resolved notes: a paler flag, still there to get back to them. */
  .att-tab.all-resolved {
    background:
      linear-gradient(to left, rgb(60 50 10 / 0.07) var(--edge), transparent calc(var(--edge) + 5px)),
      linear-gradient(to right, #fdf9e6, #f6efcc);
    color: var(--muted);
  }
  :global(.viewport.diving) .att-tab {
    opacity: 0;
  }
  .count {
    font-variant-numeric: tabular-nums;
  }
  .att-panel {
    position: absolute;
    right: calc(100% + 14px);
    top: 0;
    width: 220px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    cursor: default;
  }
  /* Hide floats on the stack's top corner, next to the card, like a note's resolve button. */
  .att-hide {
    position: absolute;
    z-index: 2;
    top: -7px;
    right: -7px;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 1px solid rgb(20 24 40 / 0.12);
    border-radius: 50%;
    background: var(--paper);
    color: var(--ink-soft);
    box-shadow: var(--shadow-sm);
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .att-panel:hover > .att-hide,
  .att-hide:focus-visible {
    opacity: 1;
  }
  .att-hide:hover {
    color: var(--accent);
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
  /* Resolve (or reopen) sits on the note's outer corner, so its text keeps even margins. */
  .att-btn {
    position: absolute;
    opacity: 0;
    transition: opacity 0.1s;
    top: -7px;
    left: -7px;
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
  .att:hover > .att-btn,
  .att:focus-within > .att-btn,
  .att-btn:focus-visible {
    opacity: 1;
  }
  .att-btn:hover {
    color: #1d8a4e;
  }
  .att.resolved .att-btn:hover {
    color: var(--accent);
  }
  /* Dealt with: still readable, but set back. */
  .att.resolved {
    background: #fbf6dc;
    box-shadow: none;
  }
  .att.resolved .att-text {
    color: var(--muted);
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
    user-select: none;
    outline-offset: -2px;
  }
  .att-edit {
    resize: none;
    outline: none;
    overflow: hidden;
  }
  .att-foot {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .att-ctl {
    display: flex;
    align-items: center;
    height: 22px;
    padding: 0 5px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .resolved-toggle {
    gap: 4px;
  }
  .resolved-toggle[aria-pressed='true'] {
    background: rgb(20 24 40 / 0.07);
    color: var(--ink);
  }
  .att-ctl:hover {
    background: rgb(20 24 40 / 0.06);
    color: var(--ink);
  }
  .att-add {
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
