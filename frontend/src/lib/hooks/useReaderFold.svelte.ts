import { flushSync, onDestroy } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import { prefersReducedMotion } from '$lib/utils/motion';

// The reader's page folded down to its highlights, or to its headings, in the
// same column. What each view shows is `feed/ReaderFold.svelte`'s; this holds
// which one is up and carries the reader between the two.
//
// The article stays laid out while it's folded away (the host gives its wrapper
// no height and clips it), so its marks can still be measured, nothing in it
// reloads, and unfolding lands exactly where the reader left. Each highlight,
// note and heading travels between its two places while the rest fades.

export type FoldView = 'highlights' | 'contents';

/** Where an unfold goes: a highlight, or the nth heading. Neither: back. */
export type FoldTarget = { highlight: string } | { heading: number };

const FOLD_MS = 440;
const UNFOLD_MS = 400;
/** What travelled gives way to the text it became part of. */
const HAND_OVER_MS = 110;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
/** How far down the screen the reader is taken to be reading. */
const READING_LINE = 0.35;

export interface ReaderFoldOptions {
  /** What scrolls. */
  page: () => HTMLElement | undefined;
  /** The article's text, margin and all: what folds away. */
  text: () => HTMLElement | undefined;
  /** The highlights that are in the text, in reading order. */
  highlights: () => readonly string[];
  marksOf: (id: string) => HTMLElement[];
  headings: () => readonly HTMLElement[];
  /** The text's blocks, to keep the place by when the type changes meanwhile. */
  blocks: () => HTMLElement[];
  /** What the top of the page is covered by, in px. */
  covered: () => number;
  /** The text is about to go: put away what floats over it. */
  onLeave: () => void;
  /** The page was scrolled by a fold or an unfold, not by the reader; to `target`, if to one. */
  onJump: (target?: FoldTarget) => void;
}

export type ReaderFold = ReturnType<typeof useReaderFold>;

export function useReaderFold(options: ReaderFoldOptions) {
  let view = $state<FoldView | null>(null);
  /** The view on its way out, while the text comes back over it. */
  let leaving = $state<FoldView | null>(null);
  /** The highlights still ahead when the page was folded: "you are here" comes before them. */
  let ahead = $state.raw<ReadonlySet<string>>(new Set());
  /** The section being read when the page was folded. */
  let section = $state(-1);
  const selected = new SvelteSet<string>();
  /** On a phone, ticking is a mode of its own. */
  let selecting = $state(false);
  /** The highlight whose note is being written. */
  let editing = $state<string | null>(null);
  let foldEl: HTMLElement | null = null;
  let lastPicked: string | null = null;
  let back: { top: number; height: number; block?: HTMLElement; offset: number } | null = null;

  let running: Animation[] = [];
  let finish: (() => void) | null = null;

  const topOf = (el: Element) => el.getBoundingClientRect().top;

  /** Jump to the end of whatever is still moving. */
  function settle() {
    const done = finish;
    finish = null;
    for (const a of running) a.cancel();
    running = [];
    done?.();
  }

  function animate(
    el: Element | null | undefined,
    frames: Keyframe[],
    o: KeyframeAnimationOptions
  ) {
    if (!el) return;
    running.push(el.animate(frames, { easing: EASE, fill: 'both', ...o }));
  }

  /** Call `done` when everything set going has stopped, or is cut short. */
  function whenStill(done: () => void) {
    finish = done;
    const mine = running;
    void Promise.allSettled(mine.map((a) => a.finished)).then(() => {
      if (running === mine) settle();
    });
  }

  /** Where each thing that travels is on screen, by what it is. */
  function places(of: FoldView | 'text'): Map<string, number> {
    const at = new Map<string, number>();
    if (of !== 'text') {
      for (const el of foldEl?.querySelectorAll<HTMLElement>('[data-travels]') ?? []) {
        at.set(el.dataset.travels!, topOf(el));
      }
      return at;
    }
    const text = options.text();
    if (!text) return at;
    for (const id of options.highlights()) {
      const mark = options.marksOf(id)[0];
      const rect = mark?.getClientRects()[0];
      if (!rect) continue;
      // From the top of its line, as a folded one is measured.
      const line = parseFloat(getComputedStyle(mark.parentElement!).lineHeight) || rect.height;
      at.set(`highlight:${id}`, rect.top - (line - rect.height) / 2);
    }
    for (const el of text.querySelectorAll<HTMLElement>('[data-note]')) {
      at.set(`note:${el.dataset.note}`, topOf(el));
    }
    options.headings().forEach((el, i) => at.set(`heading:${i}`, topOf(el)));
    return at;
  }

  const travellers = () => [...(foldEl?.querySelectorAll<HTMLElement>('[data-travels]') ?? [])];
  const others = () => foldEl?.querySelectorAll<HTMLElement>('[data-fades]') ?? [];

  /** How far to travel, or null when it's out of sight at both ends. */
  function distance(from: number | undefined, to: number | undefined): number | null {
    if (from === undefined || to === undefined) return null;
    const h = window.innerHeight;
    const seen = (y: number) => y > -h / 2 && y < h * 1.5;
    if (!seen(from) && !seen(to)) return null;
    return Math.max(-h, Math.min(h, to - from));
  }

  function rememberPlace(page: HTMLElement, text: HTMLElement) {
    const top = topOf(page);
    const block = options.blocks().find((el) => el.getBoundingClientRect().bottom > top + 4);
    back = {
      top: page.scrollTop,
      height: text.offsetHeight,
      block,
      offset: block ? topOf(block) - top : 0,
    };
  }

  function returnToPlace(page: HTMLElement, text: HTMLElement) {
    if (!back) return;
    page.scrollTop = back.top;
    // Set differently since (its type, the window): go by the text instead.
    if (back.block?.isConnected && Math.abs(text.offsetHeight - back.height) > 1) {
      page.scrollTop += topOf(back.block) - topOf(page) - back.offset;
    }
  }

  function fold(to: FoldView) {
    const page = options.page();
    const text = options.text();
    if (!page || !text) return;
    settle();
    if (view === to) return;
    const from = view;
    const was = places(from ?? 'text');
    const h = window.innerHeight;
    let nearest: string | null = null;
    if (!from) {
      options.onLeave();
      rememberPlace(page, text);
      const line = topOf(page) + h * READING_LINE;
      const y = (id: string) => was.get(`highlight:${id}`)!;
      const ids = options.highlights().filter((id) => was.has(`highlight:${id}`));
      ahead = new Set(ids.filter((id) => y(id) > line));
      section = options.headings().filter((_, i) => was.get(`heading:${i}`)! <= line).length - 1;
      for (const id of ids) {
        if (nearest === null || Math.abs(y(id) - h * 0.4) < Math.abs(y(nearest) - h * 0.4)) {
          nearest = id;
        }
      }
    }
    clearSelection();
    editing = null;
    last = null;
    const textWas = topOf(text);
    flushSync(() => (view = to));
    if (!foldEl) return;

    page.scrollTop = 0;
    let now = places(to);
    if (to === 'highlights' && nearest) {
      const min = topOf(page) + options.covered() + 72;
      const y = Math.max(min, Math.min(h * 0.6, was.get(`highlight:${nearest}`)!));
      page.scrollTop = now.get(`highlight:${nearest}`)! - y;
    } else if (to === 'contents' && section >= 0) {
      const y = now.get(`heading:${section}`)!;
      if (y > h * 0.7) page.scrollTop = y - h * 0.4;
    }
    options.onJump();
    const focus =
      to === 'highlights'
        ? itemFor(nearest ? `highlight:${nearest}` : null)
        : itemFor(section >= 0 ? `heading:${section}` : null);
    focus?.focus({ preventScroll: true });
    if (prefersReducedMotion()) return;

    now = places(to);
    for (const el of travellers()) {
      const key = el.dataset.travels!;
      const d = distance(now.get(key), was.get(key));
      if (d !== null) {
        animate(el, [{ transform: `translateY(${d}px)` }, { transform: 'none' }], {
          duration: FOLD_MS,
        });
      } else animate(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: 140 });
    }
    for (const el of others()) {
      animate(el, [{ opacity: 0 }, { opacity: 1 }], {
        duration: 240,
        delay: 190,
        easing: 'ease-out',
      });
    }
    if (!from) {
      // The text fades where it was, from under what travels.
      const shift = `translateY(${textWas - topOf(text)}px)`;
      text.dataset.folding = `out-${to}`;
      animate(
        text,
        [
          { opacity: 1, transform: shift },
          { opacity: 0, transform: shift },
        ],
        { duration: 190, easing: 'ease-out' }
      );
    }
    whenStill(() => delete text.dataset.folding);
  }

  function unfold(target?: FoldTarget) {
    const page = options.page();
    const text = options.text();
    settle();
    if (!view) return;
    const kind = view;
    const was = places(kind);
    const el = foldEl;
    const foldWas = el ? topOf(el) : 0;
    clearSelection();
    flushSync(() => {
      view = null;
      leaving = kind;
    });
    if (!page || !text) {
      leaving = null;
      return;
    }

    let now = places('text');
    const key = target
      ? 'highlight' in target
        ? `highlight:${target.highlight}`
        : `heading:${target.heading}`
      : null;
    const land = key ? now.get(key) : undefined;
    if (key && land !== undefined) {
      // The line stays level with where it was picked, clear of the bar.
      const h = window.innerHeight;
      const top = topOf(page) + options.covered() + 24;
      const lowest = kind === 'contents' ? h * 0.3 : h * 0.86;
      page.scrollTop += land - Math.max(top, Math.min(lowest, was.get(key) ?? top));
    } else returnToPlace(page, text);
    options.onJump(target);
    if (el?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();

    if (!el || prefersReducedMotion()) {
      flushSync(() => (leaving = null));
      return;
    }
    now = places('text');
    el.style.top = '0px';
    el.style.top = `${foldWas - topOf(el)}px`;
    for (const item of travellers()) {
      const id = item.dataset.travels!;
      const d = distance(was.get(id), now.get(id));
      if (d !== null) {
        const there = `translateY(${d}px)`;
        animate(
          item,
          [
            { transform: 'none', opacity: 1, easing: EASE },
            {
              transform: there,
              opacity: 1,
              offset: UNFOLD_MS / (UNFOLD_MS + HAND_OVER_MS),
              easing: 'linear',
            },
            { transform: there, opacity: 0 },
          ],
          { duration: UNFOLD_MS + HAND_OVER_MS, easing: 'linear' }
        );
      } else animate(item, [{ opacity: 1 }, { opacity: 0 }], { duration: 190 });
    }
    for (const item of others()) animate(item, [{ opacity: 1 }, { opacity: 0 }], { duration: 190 });
    text.dataset.folding = `in-${kind}`;
    const handOver = setTimeout(() => delete text.dataset.folding, UNFOLD_MS);
    animate(text, [{ opacity: 0 }, { opacity: 1 }], {
      duration: 320,
      delay: 90,
      easing: 'ease-out',
    });
    whenStill(() => {
      clearTimeout(handOver);
      delete text.dataset.folding;
      leaving = null;
    });
  }

  /** Back to the text at once: it isn't there to unfold to (another piece, pages). */
  function drop() {
    if (!view && !leaving) return;
    settle();
    clearSelection();
    view = null;
    leaving = null;
  }

  // --- The rows: moving among them, and ticking highlights.

  const items = () => [...(foldEl?.querySelectorAll<HTMLElement>('[data-item]') ?? [])];
  const itemFor = (key: string | null) =>
    items().find((el) => el.dataset.item === key) ?? items()[0] ?? null;

  // Where the keys go from: the row last in use, or the gap (a half) it left when
  // it was removed, or that an opened crease is in.
  let last: { el: HTMLElement; at: number } | null = null;
  function onFocusIn(e: FocusEvent) {
    const target = e.target as HTMLElement;
    const all = items();
    const at = all.findIndex((el) => el.contains(target));
    if (at >= 0) last = { el: all[at], at };
    else if (target.closest('.crease')) {
      const after = all.filter(
        (el) => el.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING
      );
      last = { el: target, at: after.length - 0.5 };
    }
  }
  function lastAt(all: HTMLElement[]): number {
    if (last) return last.el.isConnected ? last.at : last.at - 0.5;
    // Nothing used yet: from the top of what's on screen.
    const page = options.page();
    const top = (page ? topOf(page) : 0) + options.covered() + 64;
    const seen = all.findIndex((el) => el.getBoundingClientRect().top >= top);
    return (seen < 0 ? all.length : seen) - 0.5;
  }

  /** After the row with focus is gone, the one now in its place has it. */
  function refocus() {
    if (!view || document.activeElement !== document.body) return;
    const all = items();
    all[Math.min(all.length - 1, Math.max(0, Math.ceil(lastAt(all))))]?.focus({
      preventScroll: true,
    });
  }

  function step(by: 1 | -1) {
    const page = options.page();
    const all = items();
    if (!page || !all.length) return;
    const from = lastAt(all);
    const to = by > 0 ? Math.floor(from + 1) : Math.ceil(from - 1);
    const next = all[Math.max(0, Math.min(all.length - 1, to))];
    next.focus({ preventScroll: true });
    const rect = next.getBoundingClientRect();
    if (rect.top < topOf(page) + options.covered() + 64 || rect.bottom > window.innerHeight - 40) {
      page.scrollBy({
        top: rect.top - window.innerHeight * READING_LINE,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  }

  function clearSelection() {
    selected.clear();
    selecting = false;
    lastPicked = null;
  }

  /** Tick one, or everything from the last one ticked. */
  function pick(id: string, range = false) {
    const ids = items().flatMap((el) => el.dataset.item?.match(/^highlight:(.*)$/s)?.[1] ?? []);
    const from = lastPicked === null ? -1 : ids.indexOf(lastPicked);
    if (range && from >= 0) {
      const to = ids.indexOf(id);
      for (const x of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(x);
    } else if (!selected.delete(id)) selected.add(id);
    lastPicked = id;
  }

  /** A key while the page is folded. True when it was one of the fold's. */
  function key(e: KeyboardEvent): boolean {
    if (!view) return false;
    const row = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>(
      '[data-item]'
    );
    const id = row?.dataset.item?.match(/^highlight:(.*)$/s)?.[1];
    switch (e.key) {
      case 'Escape':
        if (selected.size || selecting) clearSelection();
        else unfold();
        return true;
      case 'j':
      case 'ArrowDown':
        step(1);
        return true;
      case 'k':
      case 'ArrowUp':
        step(-1);
        return true;
      case 'n':
        if (id) editing = id;
        return true;
      case 'x':
        if (id) pick(id);
        return true;
      // Marks the paragraph being read, and there isn't one.
      case 'h':
        return true;
      case 'Enter':
        // On a button or a link inside the row, it's theirs.
        if (!id || document.activeElement !== row || !row?.dataset.found) return false;
        unfold({ highlight: id });
        return true;
    }
    return false;
  }

  onDestroy(settle);

  return {
    /** What the page is folded down to; null while the text is up. */
    get view() {
      return view;
    },
    /** What to draw: the view, or the one still on its way out. */
    get shown() {
      return view ?? leaving;
    },
    get ahead() {
      return ahead;
    },
    get section() {
      return section;
    },
    selected,
    get selecting() {
      return selecting;
    },
    select: () => (selecting = true),
    clearSelection,
    pick,
    get editing() {
      return editing;
    },
    edit: (id: string | null) => (editing = id),
    fold,
    unfold,
    drop,
    refocus,
    key,
    page(node: HTMLElement) {
      foldEl = node;
      node.addEventListener('focusin', onFocusIn);
      return {
        destroy() {
          node.removeEventListener('focusin', onFocusIn);
          if (foldEl === node) foldEl = null;
        },
      };
    },
  };
}
