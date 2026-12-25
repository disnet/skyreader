<script lang="ts">
  import { createSelector, exceedsSelectorLimit, type TextQuoteSelector } from '../../../shared/reader/textSelector';
  import { createSelectionSteps } from '../../../shared/reader/selectionSteps';
  import { expandRange, SELECTION_UNITS, type SelectionUnit } from '../../../shared/reader/selectionUnits';
  import { highlighting, makeHighlight } from '../lib/highlighting.svelte';
  import { isWebUrl } from '../lib/sources/highlightWrite';

  /**
   * Highlight, or Add note, for text selected in a save's text (`container`):
   * a small bar under the selection, which can also grow it to its sentence or
   * paragraph. It lives on the page itself rather than in
   * the card, so it stays its own size however far the canvas is zoomed.
   */
  let {
    container,
    view = container,
    url,
    title,
    ondone,
    selectorFor,
  }: {
    container: HTMLElement | undefined;
    /** What the text shows through, when that isn't `container` (the Read view's page). */
    view?: HTMLElement;
    url: string | undefined;
    title?: string;
    /** After the bar goes away from a press in it: where the keys go next. */
    ondone?: () => void;
    /** How to quote the selection, when not as a page's text (a PDF's text layer, which has no sentences or paragraphs to grow to). */
    selectorFor?: (range: Range, container: HTMLElement) => TextQuoteSelector | null;
  } = $props();

  /** The selected passage, while there is one in this text. */
  let range = $state.raw<Range | null>(null);
  /** Writing a note on the passage: the selection is kept here, since the note box takes it. */
  let noting = $state(false);
  let note = $state('');
  let tooLong = $state(false);
  let bar: HTMLDivElement | undefined = $state();
  let box: HTMLTextAreaElement | undefined = $state();
  let pos = $state<{ left: number; top: number } | null>(null);

  const UNIT_LABELS: Record<SelectionUnit, string> = { word: 'Words', sentence: 'Sentence', paragraph: 'Paragraph' };
  let unit = $state<SelectionUnit>('word');
  const steps = createSelectionSteps((u) => (unit = u));

  const usable = $derived(isWebUrl(url));

  $effect(() => {
    const el = container;
    if (!el || !usable) return;
    const onChange = () => {
      if (noting) return;
      const sel = getSelection();
      const r = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
      range = r && el.contains(r.commonAncestorContainer) && r.toString().trim() ? r.cloneRange() : null;
      if (range) steps.follow(range);
      else steps.clear();
      tooLong = false;
      highlighting.error = null;
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  });

  // Follow the passage as the canvas pans and zooms or the page turns, each frame it's shown.
  $effect(() => {
    const r = range;
    const b = bar;
    const v = view;
    if (!r || !b || !v) {
      pos = null;
      return;
    }
    let frame = 0;
    let at = '';
    const place = () => {
      // Only the lines in view: a paragraph can run on to the next page.
      const clip = v.getBoundingClientRect();
      const rects = [...r.getClientRects()].filter(
        (x) => (x.width || x.height) && x.right > clip.left && x.left < clip.right && x.bottom > clip.top && x.top < clip.bottom,
      );
      const first = rects[0];
      const last = rects.at(-1);
      if (!first || !last) {
        // A note being written stays where it is.
        if (at && !noting) {
          pos = null;
          at = '';
        }
      } else {
        const w = b.offsetWidth;
        const h = b.offsetHeight;
        const below = last.bottom + 8;
        const top = below + h <= innerHeight - 8 ? below : Math.max(8, first.top - 8 - h);
        const left = Math.max(8, Math.min(last.right - w / 2, innerWidth - w - 8));
        if (at !== `${left},${top}`) {
          at = `${left},${top}`;
          pos = { left, top };
        }
      }
      frame = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(frame);
  });

  $effect(() => {
    if (noting && box) box.focus();
  });

  // A press elsewhere puts away a note box with nothing in it.
  $effect(() => {
    if (!noting) return;
    const away = (e: PointerEvent) => {
      if (!bar?.contains(e.target as Node) && !note.trim()) done();
    };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  });

  function done() {
    range = null;
    noting = false;
    note = '';
    getSelection()?.removeAllRanges();
    ondone?.();
  }

  async function save(withNote: boolean) {
    if (!range || !container || !url || highlighting.busy || (withNote && !note.trim())) return;
    tooLong = false;
    // A selection that ends partway through a word means the word.
    const r = (!selectorFor && expandRange(range, 'word', container)) || range;
    const text = r.toString();
    if (exceedsSelectorLimit(text)) {
      tooLong = true;
      return;
    }
    const selector = selectorFor ? selectorFor(r, container) : createSelector(r, container);
    if (!selector) return;
    const ok = await makeHighlight({ url, title, selector, note: withNote ? note : undefined, createdAt: new Date() });
    if (ok) done();
  }

  function grow(to: SelectionUnit) {
    if (container) tooLong = steps.grow(to, container) === 'too-long';
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      done();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void save(true);
    }
  }

  /** Put the bar on the page itself, outside the canvas's transform. */
  function portal(el: HTMLElement) {
    document.body.appendChild(el);
    return () => el.remove();
  }
</script>

{#if range}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="sel-bar island"
    class:noting
    bind:this={bar}
    {@attach portal}
    style:left={pos ? `${pos.left}px` : '-9999px'}
    style:top={pos ? `${pos.top}px` : '-9999px'}
    role="dialog"
    aria-label="Selected text"
    tabindex="-1"
    onkeydown={onKey}
    onpointerdown={(e) => {
      e.stopPropagation();
      // Pressing a button mustn't drop the selection it acts on.
      if (!noting) e.preventDefault();
    }}
  >
    {#if noting}
      <textarea bind:this={box} bind:value={note} rows="3" placeholder="Your note" aria-label="Note"></textarea>
      <div class="row">
        <button
          class="sel-btn"
          onclick={() => {
            noting = false;
            ondone?.();
          }}>Cancel</button
        >
        <button class="sel-btn primary" disabled={highlighting.busy || !note.trim()} onclick={() => save(true)}>
          {highlighting.busy ? 'Saving…' : 'Save note'}
        </button>
      </div>
    {:else}
      {#if !selectorFor}
        <div class="row steps" role="group" aria-label="Select">
          {#each SELECTION_UNITS as u (u)}
            <button class="sel-btn step" aria-pressed={u === unit} onclick={() => grow(u)}>{UNIT_LABELS[u]}</button>
          {/each}
        </div>
      {/if}
      <div class="row">
        <button class="sel-btn" disabled={highlighting.busy} onclick={() => save(false)}>Highlight</button>
        <button class="sel-btn" disabled={highlighting.busy} onclick={() => (noting = true)}>Add note</button>
      </div>
    {/if}
    {#if tooLong}
      <p class="sel-msg">That’s too long for one highlight. Select less.</p>
    {:else if highlighting.error}
      <p class="sel-msg">{highlighting.error}</p>
    {/if}
  </div>
{/if}

<style>
  .sel-bar {
    position: fixed;
    z-index: 1000;
    padding: 4px;
    max-width: min(320px, calc(100vw - 16px));
    font-size: 13px;
  }
  .sel-bar.noting {
    width: 300px;
    padding: 8px;
  }
  .row {
    display: flex;
    gap: 4px;
    justify-content: flex-end;
  }
  .sel-btn {
    height: 32px;
    padding: 0 12px;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--ink);
    cursor: pointer;
    white-space: nowrap;
  }
  .steps {
    justify-content: space-between;
    margin-bottom: 4px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--line);
  }
  .steps + .row .sel-btn {
    flex: 1;
  }
  .step {
    padding: 0 10px;
    color: var(--ink-soft);
  }
  .step[aria-pressed='true'] {
    color: var(--accent);
    font-weight: 600;
  }
  .sel-btn:hover:not(:disabled) {
    background: var(--hover);
  }
  .sel-btn:disabled {
    color: var(--muted);
    cursor: default;
  }
  .sel-btn.primary {
    background: var(--accent);
    color: white;
  }
  .sel-btn.primary:disabled {
    background: var(--line-strong);
    color: var(--paper);
  }
  textarea {
    display: block;
    width: 100%;
    margin-bottom: 6px;
    padding: 6px 8px;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    font: inherit;
    font-size: 14px;
    resize: vertical;
  }
  .sel-msg {
    margin: 4px 6px 2px;
    color: var(--danger);
    font-size: 12px;
  }
</style>
