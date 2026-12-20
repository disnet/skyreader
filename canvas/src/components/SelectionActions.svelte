<script lang="ts">
  import { createSelector, exceedsSelectorLimit, type TextQuoteSelector } from '../../../shared/reader/textSelector';
  import { highlighting, makeHighlight } from '../lib/highlighting.svelte';
  import { isWebUrl } from '../lib/sources/highlightWrite';

  /**
   * Highlight, or Add note, for text selected in a save's text (`container`):
   * a small bar under the selection. It lives on the page itself rather than in
   * the card, so it stays its own size however far the canvas is zoomed.
   */
  let {
    container,
    url,
    title,
    ondone,
    selectorFor,
  }: {
    container: HTMLElement | undefined;
    url: string | undefined;
    title?: string;
    /** After the bar goes away from a press in it: where the keys go next. */
    ondone?: () => void;
    /** How to quote the selection, when not as a page's text (a PDF's text layer). */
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

  const usable = $derived(isWebUrl(url));

  $effect(() => {
    const el = container;
    if (!el || !usable) return;
    const onChange = () => {
      if (noting) return;
      const sel = getSelection();
      const r = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
      range = r && el.contains(r.commonAncestorContainer) && r.toString().trim() ? r.cloneRange() : null;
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
    if (!r || !b) {
      pos = null;
      return;
    }
    let frame = 0;
    let at = '';
    const place = () => {
      const rects = [...r.getClientRects()].filter((x) => x.width || x.height);
      const first = rects[0];
      const last = rects.at(-1);
      if (!first || !last) {
        if (at) pos = null;
        at = '';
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
    const r = range;
    if (!r || !container || !url || highlighting.busy || (withNote && !note.trim())) return;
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
