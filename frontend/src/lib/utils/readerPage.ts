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

export interface PageLayout {
  left: number;
  width: number;
  /** Between the page's edge and its text. */
  pad: number;
  /** Where the room for notes ends, and the spines begin. */
  notesEnd: number;
  /** How many spines there's room for. */
  spines: number;
}

export function pageLayout(windowWidth: number, others: number): PageLayout {
  const room = windowWidth - 2 * PAGE_EDGE;
  const width = Math.min(PAGE, room - NOTES_MIN);
  const beside = room - width;
  const spines = Math.max(0, Math.min(others, Math.floor((beside - NOTES_MIN) / SPINE)));
  const notes = Math.min(NOTES, beside - spines * SPINE);
  const left = Math.round((windowWidth - width - notes - spines * SPINE) / 2);
  return { left, width, pad: width < 660 ? 40 : 56, notesEnd: left + width + notes, spines };
}
