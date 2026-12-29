// How the Desk lies on Home (the new desktop design): open pages from the left, and
// what there's no room for closed to its spine after them. With more, the spines get
// thinner, and then they scroll in a stretch of their own. Pixels.

export const PIECE = 320;
export const GAP = 24;
export const SPINE = 46;
/** A title still reads at this. */
const THINNEST = 28;
export const SPINE_GAP = 6;
/** What two pages have to leave for spines; with less, only one stays open. */
const SPINES_MIN = 150;

export interface HomeDeskLayout {
  /** How many lie open. */
  open: number;
  /** How wide each spine is. */
  spine: number;
  /** How wide the stretch they scroll in is, when they don't all fit. */
  scroll: number | null;
}

export function homeDeskLayout(width: number, count: number, withEmpty: boolean): HomeDeskLayout {
  const room = width - (withEmpty ? SPINE + GAP : 0);
  const pages = (n: number) => n * (PIECE + GAP);
  if (pages(count) - GAP <= room) return { open: count, spine: SPINE, scroll: null };
  const spines = (n: number, each: number) => n * (each + SPINE_GAP) - SPINE_GAP;

  const least = pages(2) + SPINES_MIN <= room ? 2 : 1;
  let open = Math.max(least, Math.min(count - 1, Math.floor(room / (PIECE + GAP))));
  while (open > least && pages(open) + spines(count - open, SPINE) > room) open--;

  const left = Math.max(0, room - pages(open));
  const each = Math.floor((left + SPINE_GAP) / (count - open)) - SPINE_GAP;
  if (each >= THINNEST) return { open, spine: Math.min(SPINE, each), scroll: null };
  // The last in sight is cut in half, so it's seen to go on.
  const step = THINNEST + SPINE_GAP;
  const halves = Math.max(1, Math.floor(left / step - 0.5));
  return { open, spine: THINNEST, scroll: halves * step + THINNEST / 2 };
}
