// Going from piece to piece in the reader (the new desktop design): the page left
// closes to its spine, and the one gone to opens out of its own, in the same
// movement, with the rest of the row making way. The page and spines are laid out
// where they end up straight away, and only drawn on their way there, so finding
// the reader's place in the text measures it as it's read.
import { samePiece, type DeskEntry } from './desk';
import { prefersReducedMotion } from './motion';
import { copyPage } from './pageGrow';

const TIMING = { duration: 560, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
/** The text of what closes goes first; that of what opens comes once there's paper under it. */
const TEXT_OUT = { duration: 160, fill: 'forwards' } as const;
const TEXT_IN = { duration: 340, delay: 160, fill: 'backwards' } as const;
const SPINE = 46;
const GAP = 12;

export interface RowPage {
  entry: DeskEntry;
  /** The paper, and what scrolls over it. */
  sheet: HTMLElement;
  scroller: HTMLElement;
}
export interface RowSpine {
  entry: DeskEntry;
  el: HTMLElement;
}
/** Where everything was before a change to the row. */
export interface RowBefore {
  pages: { entry: DeskEntry; rect: DOMRect; shows: number; copy: HTMLElement | null }[];
  spines: { entry: DeskEntry; rect: DOMRect; color: string }[];
}

let running: Animation[] = [];
function animate(el: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions = TIMING) {
  const motion = el.animate(frames, timing);
  running.push(motion);
  return motion;
}

const across = (r: { left: number; width: number }) => ({
  left: `${r.left}px`,
  width: `${r.width}px`,
});

/** Call before the row's changes are drawn. `closing`: the pages that won't be open after. */
export function rowBefore(
  pages: RowPage[],
  spines: RowSpine[],
  closing: (e: DeskEntry) => boolean
): RowBefore | null {
  if (prefersReducedMotion()) return null;
  return {
    pages: pages.map(({ entry, sheet, scroller }) => {
      const content = scroller.querySelector<HTMLElement>('.reader-container');
      const copy = closing(entry) && content ? copyPage(sheet, content) : null;
      const shows = Number(getComputedStyle(scroller).opacity);
      return { entry, rect: sheet.getBoundingClientRect(), shows, copy };
    }),
    spines: spines.map(({ entry, el }) => ({
      entry,
      rect: el.getBoundingClientRect(),
      color: getComputedStyle(el).backgroundColor,
    })),
  };
}

/** Put everything where it ends up. */
export function stopRow() {
  for (const motion of running) motion.cancel();
  running = [];
}

/** Call once they're in the page, before it's painted. */
export function moveRow(before: RowBefore, pages: RowPage[], spines: RowSpine[]) {
  // Cut short, a movement is picked up from where it had got to.
  stopRow();
  // The page gone from may still be growing from its card; one just opened grows on.
  for (const { sheet, scroller } of before.pages.length ? pages : []) {
    for (const motion of [...sheet.getAnimations(), ...scroller.getAnimations()]) motion.cancel();
  }
  const was = <T extends { entry: DeskEntry }>(list: T[], e: DeskEntry) =>
    list.find((o) => samePiece(o.entry, e));

  // Where each ends up, before any of it is on its way.
  const rests = [...spines, ...pages.map(({ entry, sheet }) => ({ entry, el: sheet }))].map(
    ({ entry, el }) => ({ entry, left: el.getBoundingClientRect().left })
  );

  for (const { entry, el } of spines) {
    const to = el.getBoundingClientRect();
    const page = was(before.pages, entry);
    const spine = was(before.spines, entry);
    if (page) {
      animate(el, [{ ...across(page.rect), backgroundColor: 'var(--color-bg)' }, {}]);
      for (const text of el.children) {
        animate(text as HTMLElement, [{ opacity: 0 }, {}], TEXT_IN);
      }
      if (page.copy) closeCopy(page.copy, to, page.shows);
    } else if (!spine) {
      animate(el, [{ opacity: 0, transform: 'translateX(24px)' }, {}]);
    } else if (spine.rect.left !== to.left) {
      animate(el, [{ transform: `translateX(${spine.rect.left - to.left}px)` }, {}]);
    }
  }

  // One with no spine to close to: put away, or no room for it.
  for (const { entry, copy, shows } of before.pages) {
    if (!copy || copy.isConnected || was(pages, entry)) continue;
    document.body.append(copy);
    copy
      .animate([{ opacity: shows }, { opacity: 0, transform: 'translateY(24px)' }], {
        duration: 240,
        easing: TIMING.easing,
      })
      .finished.catch(() => {})
      .finally(() => copy.remove());
  }

  if (!before.pages.length) return;
  for (const { entry, sheet, scroller } of pages) {
    const to = sheet.getBoundingClientRect();
    const page = was(before.pages, entry);
    if (page) {
      if (page.shows < 1) animate(scroller, [{ opacity: page.shows }, {}], { duration: 200 });
      const by = page.rect.left - to.left;
      if (!by && page.rect.width === to.width) continue;
      animate(sheet, [across(page.rect), {}]);
      animate(scroller, [{ translate: `${by}px` }, { translate: '0' }]);
      continue;
    }
    // Out of its spine, or from the edge of the page it was opened over, on the side it's on.
    const spine = was(before.spines, entry);
    const over = before.pages.at(-1)!;
    const first = (was(rests, over.entry)?.left ?? -Infinity) > to.left;
    const edge = first ? over.rect.left - GAP - SPINE : over.rect.right + GAP;
    const from = spine?.rect ?? { left: edge, width: SPINE };
    const cover = spine ? { backgroundColor: spine.color } : {};
    animate(sheet, [{ ...across(from), ...cover }, {}]);
    animate(scroller, [{ translate: `${from.left - to.left}px` }, { translate: '0' }]);
    animate(scroller, [{ opacity: 0 }, { opacity: 1 }], TEXT_IN);
  }
}

/** The page's text goes with its paper as that closes. */
function closeCopy(copy: HTMLElement, to: DOMRect, shows: number) {
  const from = { left: parseFloat(copy.style.left), width: parseFloat(copy.style.width) };
  copy.style.background = 'none';
  copy.style.boxShadow = 'none';
  copy.style.zIndex = '64';
  document.body.append(copy);
  copy.animate([across(from), across(to)], TIMING);
  copy
    .animate([{ opacity: shows }, { opacity: 0 }], TEXT_OUT)
    .finished.catch(() => {})
    .finally(() => copy.remove());
}
