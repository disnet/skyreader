import { expandRange } from './selectionUnits';
import { articleTextWalker, MARGINALIA_ATTR } from './textSelector';

export type Side = 'start' | 'end';
type Point = [node: Node, offset: number];

/** The text position under a point. Older WebKit only has `caretRangeFromPoint`. */
export function caretAt(x: number, y: number): Point | null {
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    return position && [position.offsetNode, position.offset];
  }
  const range = document.caretRangeFromPoint(x, y);
  return range && [range.startContainer, range.startOffset];
}

function textNodes(root: HTMLElement): Text[] {
  const nodes: Text[] = [];
  const walker = articleTextWalker(root);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node as Text).length) nodes.push(node as Text);
  }
  return nodes;
}

/** From the first mark's first letter to the last one's last. */
function boundsOf(marks: readonly HTMLElement[]): Range | null {
  const first = marks.length ? textNodes(marks[0])[0] : undefined;
  const last = marks.length ? textNodes(marks[marks.length - 1]).at(-1) : undefined;
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(last, last.length);
  return range;
}

export interface EndDrag {
  readonly side: Side;
  /** The highlight's bounds as they stand. */
  readonly range: Range;
  /**
   * Move the end to the text under a point, rounded out to a whole word: a fingertip
   * can't land between two letters. `within` keeps the point on a page, past whose
   * edge the nearest text is the next page's.
   */
  moveTo(x: number, y: number, within?: DOMRect): void;
  /** Move the end one character along (1) or back (-1). */
  step(delta: 1 | -1): void;
}

/**
 * Moving one end of a drawn highlight while the other stays put. The article isn't
 * changed, so its marks and text nodes hold for the whole drag. Null when the marks
 * have no text.
 */
export function createEndDrag(
  marks: readonly HTMLElement[],
  side: Side,
  container: HTMLElement
): EndDrag | null {
  const bounds = boundsOf(marks);
  if (!bounds) return null;
  let range = bounds;
  const pivot: Point =
    side === 'start'
      ? [range.endContainer, range.endOffset]
      : [range.startContainer, range.startOffset];

  const edgeOf = (r: Range): Point =>
    side === 'start' ? [r.startContainer, r.startOffset] : [r.endContainer, r.endOffset];

  /** From the end that stays to `point`. Null off the article, or past that end. */
  function rangeTo(point: Point | null): Range | null {
    if (!point || point[0].nodeType !== Node.TEXT_NODE || !container.contains(point[0])) {
      return null;
    }
    if (point[0].parentElement?.closest(`[${MARGINALIA_ATTR}]`)) return null;
    const next = document.createRange();
    try {
      next.setStart(...pivot);
      next.collapse(true);
      if (next.comparePoint(...point) !== (side === 'start' ? -1 : 1)) return null;
      if (side === 'start') next.setStart(...point);
      else next.setEnd(...point);
    } catch {
      // The article was drawn again mid-drag, and the end that stays went with it.
      return null;
    }
    return next.toString().trim() ? next : null;
  }

  /** `point`, `delta` characters along the article's text. */
  function along([node, offset]: Point, delta: number): Point | null {
    const nodes = textNodes(container);
    let index = nodes.indexOf(node as Text);
    if (index < 0) return null;
    let at = offset + delta;
    if (at < 0) {
      if (--index < 0) return null;
      at += nodes[index].length;
    } else if (at > nodes[index].length) {
      at -= nodes[index].length;
      if (++index >= nodes.length) return null;
    }
    return [nodes[index], at];
  }

  return {
    side,
    get range() {
      return range;
    },
    moveTo(x, y, within) {
      if (within) {
        x = Math.max(within.left + 1, Math.min(within.right - 1, x));
        y = Math.max(within.top + 1, Math.min(within.bottom - 1, y));
      }
      const next = rangeTo(caretAt(x, y));
      if (!next) return;
      const words = expandRange(next, 'word', container);
      range = (words && rangeTo(edgeOf(words))) ?? next;
    },
    step(delta) {
      range = rangeTo(along(edgeOf(range), delta)) ?? range;
    },
  };
}
