// Where the reader's page lies on the ground (the new desktop design): the page,
// room beside it for notes, then a spine for each other piece on the Desk, all
// centred together. Pixels.

/** From the window's edges, and from its bottom. */
export const PAGE_EDGE = 24;
const PAGE = 736;
/** A spine, with the gap before it. */
const SPINE = 58;
/** Room for notes: what they'd like, and what they can do with. */
const NOTES = 270;
const NOTES_MIN = 180;
/** A place beside the page, with the gap after it, and the narrowest page it goes beside. */
export const LIST = 300;
const LIST_GAP = 20;
const PAGE_MIN = 540;

export interface PageLayout {
  left: number;
  /** Where the list beside it starts, if there is one. */
  listLeft: number;
  width: number;
  /** Between the page's edge and its text. */
  pad: number;
  /** Where the room for notes ends, and the spines begin. */
  notesEnd: number;
  /** How many spines there's room for. */
  spines: number;
}

/** Whether there's room for a place beside the page. */
export function listFits(windowWidth: number): boolean {
  return windowWidth >= 2 * PAGE_EDGE + LIST + LIST_GAP + PAGE_MIN + NOTES_MIN;
}

export function pageLayout(windowWidth: number, others: number, withList = false): PageLayout {
  const list = withList ? LIST + LIST_GAP : 0;
  const room = windowWidth - 2 * PAGE_EDGE - list;
  const width = Math.min(PAGE, room - NOTES_MIN);
  const beside = room - width;
  const spines = Math.max(0, Math.min(others, Math.floor((beside - NOTES_MIN) / SPINE)));
  const notes = Math.min(NOTES, beside - spines * SPINE);
  const listLeft = Math.round((windowWidth - list - width - notes - spines * SPINE) / 2);
  const left = listLeft + list;
  return {
    left,
    listLeft,
    width,
    pad: width < 660 ? 40 : 56,
    notesEnd: left + width + notes,
    spines,
  };
}
