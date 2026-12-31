import { getContext, setContext } from 'svelte';
import type { DeskEntry } from '$lib/utils/desk';

// What a reader (`SavedReader`) and what holds it (`ReaderPages`) tell each
// other: there can be two readers open side by side.

/** Where a page lies on the ground, in px from the window's left. */
export interface PagePlace {
  left: number;
  width: number;
  /** Between the page's edge and its text. */
  pad: number;
  /** Where the free ground before it starts: its own edge, with something standing there. */
  notesStart: number;
  /** Where the room for notes beside it ends, or null when it has none. */
  notesEnd: number | null;
  /** The part of the window that scrolls it: its left edge, and px from the right. */
  from: number;
  to: number;
  /** Where the ground starts, under the places bar. */
  top: number;
}

export interface OpenPage {
  place: PagePlace;
  /** The page the reader is in: the one the keys act on. */
  current: boolean;
  /** Whether a key press is this page's to act on. */
  takes: (e: KeyboardEvent) => boolean;
  /** Another page has the whole window. */
  hidden: boolean;
  /** The reader touched this page, or moved the focus into it. */
  enter: () => void;
  /** Only this page, over the whole window. */
  readonly full: boolean;
  setFull: (on: boolean) => void;
  /** Close the page to its spine, leaving it on the Desk. The Desk holds it by now. */
  fold: () => void;
  /** Closed to its spine: the reader is up with only the row in it. */
  readonly folded: boolean;
  /** Leave the reader, from there. */
  leave: () => void;
  /** Going back to where history is now closes the reader, this page with it. */
  leaves: () => boolean;
  /** The page this one was opened from a link in, as a Desk row. */
  source: () => DeskEntry | undefined;
  /** The first page open: it grows from its card. Later ones open in the row. */
  first: () => boolean;
  /** The highlight this piece was opened at, once. */
  headedFor: (keys: string[]) => string | null;
  /** Open another piece: go to its page if that's open, else in this one's place. */
  go: (key: string) => void;
  /** Go to the other of two pages. False when there's only this one. */
  goAcross: () => boolean;
  /** The piece one place along the row from this page, if there is one. */
  along: (by: 1 | -1) => string | undefined;
  /** There's something beside it to be dragged past. */
  readonly movable: boolean;
  /** Pressed on the page's own row: it can be dragged to another place among the open pieces. */
  grab: (e: PointerEvent) => void;
  /** Says it's there; returns how to say it's gone. */
  register: (page: PageHandle) => () => void;
}

export interface PageHandle {
  /** Lies on the ground, rather than having the whole window. */
  readonly grounded: boolean;
  /** The open piece, as a Desk row. */
  readonly entry: DeskEntry;
  /** All the open piece's keys. */
  readonly keys: string[];
  /** What's drawn of it on the ground: the paper, and what scrolls over it. */
  readonly parts: { sheet: HTMLElement; scroller: HTMLElement } | null;
  focus: () => void;
  /** Go to a highlight in it. */
  show: (highlight: string) => void;
  /** Another piece is about to take its place. */
  flush: () => void;
}

const KEY = Symbol('open page');
export const provideOpenPage = (page: OpenPage) => setContext(KEY, page);
export const useOpenPage = () => getContext<OpenPage | undefined>(KEY) ?? ALONE;

/** A reader with nothing holding it (the dev pages). */
const ALONE: OpenPage = {
  place: { left: 0, width: 0, pad: 0, notesStart: 0, notesEnd: null, from: 0, to: 0, top: 0 },
  current: true,
  hidden: false,
  takes: () => true,
  enter: () => {},
  full: false,
  setFull: () => {},
  fold: () => {},
  folded: false,
  leave: () => {},
  leaves: () => false,
  source: () => undefined,
  first: () => true,
  headedFor: () => null,
  go: () => {},
  goAcross: () => false,
  along: () => undefined,
  movable: false,
  grab: () => {},
  register: () => () => {},
};
