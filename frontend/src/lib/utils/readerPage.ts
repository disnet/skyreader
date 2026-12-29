// Where the reader's page lies on the ground (the new desktop design): the page,
// room beside it for notes, and a spine for each other piece on the Desk on the side
// it stands, all centred together. Pixels.

/** From the window's edges, and from its bottom. */
export const PAGE_EDGE = 24;
const PAGE = 736;
/** A spine, with the gap before it. */
const SPINE = 58;
/** Thinner when there are many, down to where a title still reads. */
const SPINE_THIN = 36;
const SPINE_GAP = 12;
const THINNEST = 28;
/** Room for notes: what they'd like, and what they can do with. */
const NOTES = 270;
const NOTES_MIN = 180;
/** A place beside the page, with the gap after it, and the narrowest page it goes beside. */
export const LIST = 300;
const LIST_GAP = 20;
const PAGE_MIN = 540;
/** Each of two pages side by side, and the gap between them. Their notes go under the text. */
const PAIR = 640;
const PAIR_MIN = 520;
const PAIR_GAP = 16;
/** From this wide, the last two pages opened stay open; narrower, only a link's page and its source. */
const KEEPS_TWO = 1700;

export interface PageLayout {
  left: number;
  /** Where the page beside it starts, if there is one. */
  second: number | null;
  /** Where the list beside it starts, if there is one. */
  listLeft: number;
  width: number;
  /** Between the page's edge and its text. */
  pad: number;
  /** Where the room for notes ends, and the spines after the page begin. */
  notesEnd: number;
  /** How many spines there's room for, and how far apart they stand. */
  spines: number;
  pitch: number;
}

/** How many of `others` stand in `room`, thinner when they don't all fit. */
function shelve(others: number, room: number): { spines: number; pitch: number } {
  const pitch = Math.max(SPINE_THIN, Math.min(SPINE, Math.floor(room / Math.max(1, others))));
  return { spines: Math.max(0, Math.min(others, Math.floor(room / pitch))), pitch };
}

/** How wide a spine is, with the next one `pitch` along. */
export function spineWidth(pitch: number): number {
  return Math.max(THINNEST, pitch - SPINE_GAP);
}

/** Whether there's room for a place beside the page. */
export function listFits(windowWidth: number): boolean {
  return windowWidth >= 2 * PAGE_EDGE + LIST + LIST_GAP + PAGE_MIN + NOTES_MIN;
}

/** Whether there's room for two pages. */
export function pairFits(windowWidth: number, withList: boolean): boolean {
  const list = withList ? LIST + LIST_GAP : 0;
  return windowWidth >= 2 * PAGE_EDGE + list + 2 * PAIR_MIN + PAIR_GAP;
}

/** Whether a page just opened stands beside the one before it, whatever it was opened from. */
export function keepsTwo(windowWidth: number): boolean {
  return windowWidth >= KEEPS_TWO;
}

export function pageLayout(
  windowWidth: number,
  others: number,
  withList = false,
  pair = false
): PageLayout {
  const list = withList ? LIST + LIST_GAP : 0;
  const room = windowWidth - 2 * PAGE_EDGE - list;
  if (pair) {
    const width = Math.min(PAIR, Math.floor((room - PAIR_GAP) / 2));
    const pages = 2 * width + PAIR_GAP;
    const { spines, pitch } = shelve(others, room - pages);
    const listLeft = Math.round((windowWidth - list - pages - spines * pitch) / 2);
    const left = listLeft + list;
    return {
      left,
      second: left + width + PAIR_GAP,
      listLeft,
      width,
      pad: 40,
      notesEnd: left + pages,
      spines,
      pitch,
    };
  }
  const width = Math.min(PAGE, room - NOTES_MIN);
  const beside = room - width;
  const { spines, pitch } = shelve(others, beside - NOTES_MIN);
  const notes = Math.min(NOTES, beside - spines * pitch);
  const listLeft = Math.round((windowWidth - list - width - notes - spines * pitch) / 2);
  const left = listLeft + list;
  return {
    left,
    second: null,
    listLeft,
    width,
    pad: width < 660 ? 40 : 56,
    notesEnd: left + width + notes,
    spines,
    pitch,
  };
}

/** The same with `before` of the spines standing before the page, and `between` between two. */
export function withSpinesBefore(layout: PageLayout, before: number, between = 0): PageLayout {
  const by = before * layout.pitch;
  return {
    ...layout,
    left: layout.left + by,
    second: layout.second === null ? null : layout.second + by + between * layout.pitch,
    notesEnd: layout.notesEnd + by + between * layout.pitch,
  };
}

/** The open page closed to its spine: only the row, starting where it did with the page in it. */
export function foldedLayout(windowWidth: number, others: number, withList = false): PageLayout {
  const open = pageLayout(windowWidth, others - 1, withList);
  // As if a page ended a gap before the first of them. It keeps its width, out of sight:
  // its text doesn't reflow.
  const row = shelve(others, windowWidth - PAGE_EDGE - open.left);
  return { ...open, notesEnd: open.left - SPINE_GAP, ...row };
}

/** Full screen: the page in the middle of the window, where that leaves its notes room. */
export function fullLayout(windowWidth: number): PageLayout {
  const bare = pageLayout(windowWidth, 0);
  const left = Math.round((windowWidth - bare.width) / 2);
  const end = Math.min(left + bare.width + NOTES, windowWidth - PAGE_EDGE);
  if (end - left - bare.width < NOTES_MIN) return bare;
  return { ...bare, left, listLeft: left, notesEnd: end };
}
