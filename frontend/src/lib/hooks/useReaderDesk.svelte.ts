import { onDestroy, untrack } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { deskLeaf, deskPlaceIn, type Leaf } from '$lib/services/deskPageText';
import { deskEntryForSave, deskStore, isArchived } from '$lib/stores/desk.svelte';
import { syncStore } from '$lib/stores/sync.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { SavedItem } from '$lib/types';
import { samePiece, type DeskEntry } from '$lib/utils/desk';
import { prefersReducedMotion } from '$lib/utils/motion';
import { READ_PARAM } from '$lib/utils/readerLink';
import { deskStep, landAlong } from '$lib/utils/readerStage';
import type { Along, ReaderStage } from './useReaderStage.svelte';

// The phone reader's page among the others on the Desk, to either side of it:
// moving along them (`useReaderStage` has the gestures and the geometry), the
// empty place past the last one, which opens out into a picker, and a link's
// piece coming in beside the page it was in.
//
// There is one reader, so only the middle is a real page and the rest are cards
// (`feed/DeskCards.svelte`). A move brings a card to the middle, has the reader
// swap to its piece underneath, and lifts the card off once the text is there.

const SLIDE_MS = 420;
/** The page steps back before it makes room for a link's piece. */
const STEP_BACK_MS = 260;
const PICKER_MS = 240;
/** The longest a card stands in for a piece that's still loading. */
const COVER_MS = 2500;
/** How long the reader gets to swap to a piece it may have to fetch. */
const SWAP_MS = 10_000;

export interface ReaderDeskOptions {
  stage: ReaderStage;
  enabled: () => boolean;
  /** The open piece, as a Desk row. */
  current: () => DeskEntry;
  /** Have the reader open another: over the open one, or in its place. */
  go: (key: string, over: boolean) => void;
  /** It never came: stop waiting for it, and stay on the open one. */
  stay: () => void;
  /** The open piece's text is there, at the reader's place in it. */
  ready: () => boolean;
  /** What's on the page now, for its card to look like it. */
  onScreen: () => Leaf | undefined;
  /** The page is lifted, or further: there may be a move along. */
  lifted: () => boolean;
  /** Articles are read in pages. */
  paged: () => boolean;
  /** It opens as an original PDF, which isn't drawn. */
  printed: (entry: DeskEntry) => boolean;
}

export function useReaderDesk(options: ReaderDeskOptions) {
  const { stage } = options;
  let picking = $state(false);
  let moving = $state(false);
  // The piece whose card stands over the page, and whether its text is still coming.
  let over = $state.raw<DeskEntry | null>(null);
  let loading = $state(false);
  let ghost = $state.raw<{ title: string; from: DOMRect } | null>(null);
  const leaves = new SvelteMap<string, Leaf>();
  // Pieces whose page can't be drawn, at the place it was tried for.
  const undrawn = new SvelteSet<string>();
  let expecting: DeskEntry | null = null;
  let arrived: Promise<void> | undefined;
  let closed = false;

  // The open piece comes first while it isn't on the Desk itself.
  let onDesk = $derived(deskStore.entries.findIndex((e) => samePiece(e, options.current())));
  let row = $derived(onDesk < 0 ? [options.current(), ...deskStore.entries] : deskStore.entries);
  let index = $derived(Math.max(0, onDesk));

  const wait = (ms: number) =>
    new Promise((done) => setTimeout(done, prefersReducedMotion() ? 0 : ms));
  const frame = () => new Promise((done) => requestAnimationFrame(done));

  /** What's a place along: a piece, the empty place, or nothing. */
  function beside(dir: 1 | -1): 'piece' | 'free' | null {
    if (row[index + dir]) return 'piece';
    return dir === 1 ? 'free' : null;
  }

  function reset() {
    expecting = over = null;
    picking = moving = loading = false;
  }

  /** Moving on from a piece to `key` keeps it on the Desk, so there's a way back to it. */
  function join(key: string) {
    const open = options.current();
    if (onDesk >= 0) deskStore.goOn(open, key);
    else if (!isArchived(open)) deskStore.place(open, 0, false);
  }

  // Before the page is drawn as the new piece: its card is in the middle now, so
  // the page takes that place without anything seeming to move.
  $effect.pre(() => {
    const open = options.current();
    untrack(() => {
      if (!expecting || !samePiece(open, expecting)) return;
      // It may be there as its save now, under another key.
      const leaf = leaves.get(expecting.key);
      if (leaf) leaves.set(open.key, leaf);
      expecting = null;
      loading = true;
      arrived = stage.arrive();
    });
  });

  async function swapped(entry: DeskEntry): Promise<boolean> {
    const until = performance.now() + SWAP_MS;
    let refusedAt = 0;
    while (expecting === entry) {
      if (closed) return false;
      if (performance.now() > until) {
        options.stay();
        toastStore.update(toastStore.add(''), 'error', 'Article unavailable');
        return false;
      }
      // The reader puts the address back when it can't find the piece. It also
      // does so for a moment on its way back to one it was opened over.
      if (new URL(location.href).searchParams.get(READ_PARAM) === entry.key) refusedAt = 0;
      else if (!refusedAt) refusedAt = performance.now();
      else if (performance.now() - refusedAt > 600) return false;
      await frame();
    }
    return !closed && samePiece(options.current(), entry);
  }

  /** `entry`'s card is in the middle: make it the open piece. */
  async function arriveAt(entry: DeskEntry, asLink = false): Promise<boolean> {
    if (closed) return false;
    over = expecting = entry;
    options.go(entry.key, asLink);
    if (!(await swapped(entry))) {
      expecting = over = null;
      loading = false;
      if (!closed) stage.slide(0);
      return false;
    }
    await arrived;
    void uncover(entry);
    return true;
  }

  async function uncover(entry: DeskEntry) {
    const until = performance.now() + COVER_MS;
    await frame();
    // A card on its way up to read gets there first: the page is only full size.
    const growing = () => stage.posed && stage.level === 0;
    while ((!options.ready() || growing()) && performance.now() < until) {
      if (closed || over !== entry) return;
      await frame();
    }
    if (closed || over !== entry) return;
    loading = false;
    await frame();
    await frame();
    if (over === entry) over = null;
    // Once the card has faded: from here on the page moves away from what it showed.
    const leaf = leaves.get(entry.key);
    await wait(200);
    if (leaf && leaves.get(entry.key) === leaf) leaves.delete(entry.key);
  }

  /** Run one move, with everything else held still. */
  async function move(steps: () => Promise<boolean>): Promise<boolean> {
    if (moving) return false;
    moving = true;
    const from = options.current().key;
    // Still under its card: what's there isn't at its place yet.
    const leaf = loading ? undefined : options.onScreen();
    if (leaf) leaves.set(from, leaf);
    else if (!loading) leaves.delete(from);
    const done = await steps();
    moving = false;
    // Something else opened meanwhile (Back, a notification): start over on it.
    if (!done && !closed && options.current().key !== from) void stage.close();
    return done;
  }

  /** Along to the piece beside it; `read` opens it out, rather than leave it small. */
  function step(dir: 1 | -1, read = false): Promise<boolean> {
    const to = row[index + dir];
    if (!to) return Promise.resolve(false);
    return move(async () => {
      const from = options.current().key;
      stage.slide(-dir);
      await wait(SLIDE_MS);
      if (closed || options.current().key !== from) return false;
      join(to.key);
      if (!(await arriveAt(to))) return false;
      if (read) stage.settle(0);
      return true;
    });
  }

  function openPicker() {
    if (moving || row[index + 1]) return;
    picking = true;
    if (stage.level !== 1) stage.settle(1);
    stage.slide(-1);
  }

  function closePicker() {
    if (!picking || moving) return;
    picking = false;
    stage.slide(0);
  }

  /** The picker's choice: it's in its place beside the page already, under the picker. */
  function choose(save: SavedItem) {
    const entry = deskStore.entryForSave(save) ?? deskEntryForSave(save);
    // A pasted link can lead back to the open piece.
    if (samePiece(entry, options.current())) {
      closePicker();
      stage.settle(0);
      return;
    }
    void move(async () => {
      // One from before the open piece: that shifts along.
      const was = deskStore.entries.findIndex((e) => samePiece(e, entry));
      join(entry.key);
      deskStore.place(entry, was >= 0 && was < onDesk ? onDesk : onDesk + 1);
      over = entry;
      picking = false;
      await wait(PICKER_MS);
      if (!(await arriveAt(entry))) return false;
      stage.settle(0);
      return true;
    });
  }

  /** A link's piece: this page moves along, and the new one comes in beside it and up to read. */
  function openLink(save: SavedItem) {
    const entry = deskStore.entryForSave(save) ?? deskEntryForSave(save);
    const { entries } = deskStore;
    // No Desk here: it opens over the page, as it would anywhere.
    if (moving || !options.enabled()) {
      options.go(entry.key, true);
      return;
    }
    void move(async () => {
      const from = options.current().key;
      const open = options.current();
      join(entry.key);
      deskStore.follow(entry, open);
      // Where it was may have been before the open piece: that shifts along.
      const was = entries.findIndex((e) => e.key === entry.key);
      if (was < 0 || entries[was].loose) {
        deskStore.remove(entry.key);
        deskStore.lay(entry, open);
      } else deskStore.place(entry, was < onDesk ? onDesk : onDesk + 1);
      stage.settle(1);
      await wait(STEP_BACK_MS);
      stage.slide(-1);
      await wait(SLIDE_MS);
      if (closed || options.current().key !== from) return false;
      if (!(await arriveAt(entry, true))) return false;
      stage.settle(0);
      return true;
    });
  }

  const share = (dx: number) => dx / (window.innerWidth * deskStep(stage.p));

  /** How far along a drag has it: less than the finger where there's nothing to go to. */
  function reach(dx: number): number {
    if (picking) return Math.max(-1, Math.min(0, share(dx) - 1));
    const to = beside(dx < 0 ? 1 : -1);
    const give = to === 'piece' ? 1 : to === 'free' ? 0.75 : 0.2;
    return Math.max(-1, Math.min(1, share(dx) * give));
  }

  const along: Along = {
    get only() {
      return picking;
    },
    drag: (dx) => stage.slide(reach(dx), true),
    drop: (dx, speed) => {
      if (picking) {
        if (dx > 70 || speed > 0.35) closePicker();
        else stage.slide(-1);
        return;
      }
      const dir = dx < 0 ? 1 : -1;
      const to = beside(dir);
      if (!to || !landAlong(share(dx), speed)) stage.slide(0);
      else if (to === 'piece') void step(dir);
      else openPicker();
    },
  };

  // Another piece is open, however it came to be: the picker was the last one's,
  // and what a card remembers of this one is about to be out of date.
  $effect(() => {
    const open = options.current();
    const { key } = open;
    untrack(() => {
      if (moving || (over && samePiece(open, over))) return;
      picking = false;
      leaves.delete(key);
    });
  });
  // Text that scrolls and text in pages lie differently.
  $effect(() => {
    void options.paged();
    untrack(() => leaves.clear());
  });
  // The pages to either side are drawn before they're gone to, the nearest first and
  // one at a time, each in a pause of its own. One left here has its own copy, unless
  // it has been read further somewhere else since.
  $effect(() => {
    if (!options.enabled() || !options.lifted() || loading || !options.ready()) return;
    const online = syncStore.isOnline;
    for (const at of [1, -1, 2, -2]) {
      const entry = row[index + at];
      if (!entry || options.printed(entry)) continue;
      const place = deskPlaceIn(entry.progressKeys);
      // Its text may be there once there's a connection.
      const tried = `${entry.key}\n${place}\n${online}`;
      if (place === null || leaves.get(entry.key)?.place === place || undrawn.has(tried)) continue;
      let gone = false;
      const timer = setTimeout(async () => {
        const leaf = await deskLeaf(entry, place).catch(() => null);
        if (gone) return;
        if (leaf) leaves.set(entry.key, leaf);
        else undrawn.add(tried);
      }, 50);
      return () => {
        gone = true;
        clearTimeout(timer);
      };
    }
  });
  // Off the phone layout, or folded down: there's no Desk around the page.
  $effect(() => {
    if (!options.enabled()) untrack(reset);
  });
  onDestroy(() => {
    closed = true;
  });

  return {
    get enabled() {
      return options.enabled();
    },
    get row() {
      return row;
    },
    get index() {
      return index;
    },
    get onDesk() {
      return onDesk >= 0;
    },
    get picking() {
      return picking;
    },
    get moving() {
      return moving;
    },
    get over() {
      return over;
    },
    isOver: (entry: DeskEntry) => over !== null && samePiece(entry, over),
    /** The page is the new piece's, still being put at its place under the card. */
    get loading() {
      return loading;
    },
    /** 0–1: how far the picker has come in. */
    get reveal() {
      if (picking) return 1;
      if (row[index + 1]) return 0;
      return Math.max(0, Math.min(1, (-stage.x - 0.35) / 0.65));
    },
    get ghost() {
      return ghost;
    },
    leafOf: (key: string) => leaves.get(key),
    /** A small card goes from a link to the Desk while reading goes on. */
    fly(title: string, from: DOMRect) {
      if (options.enabled() && !prefersReducedMotion()) ghost = { title, from };
    },
    landed: () => (ghost = null),
    get along() {
      return options.enabled() && !moving ? along : undefined;
    },
    /** The piece that comes to the middle when this one leaves the Desk. */
    get next(): 1 | -1 | undefined {
      if (onDesk < 0) return undefined;
      return row[index + 1] ? 1 : row[index - 1] ? -1 : undefined;
    },
    step,
    openPicker,
    closePicker,
    choose,
    openLink,
  };
}

export type ReaderDeskHook = ReturnType<typeof useReaderDesk>;
