/**
 * Two fingers on a touch screen: moving them apart or together zooms, and moving them along pans.
 *
 * Read from touch events rather than pointer events, since each one lists every finger that's down,
 * and holding the browser off (preventDefault) keeps it from taking the pinch over to scroll a card's text.
 */

/** Where the fingers are, in client coordinates: their middle, and how far apart (0 for one finger). */
export interface Fingers {
  x: number;
  y: number;
  apart: number;
}

/** What changed between two moments of a pinch: zoom by `factor` about where the middle was, then move by `dx`, `dy`. */
export interface PinchStep {
  x: number;
  y: number;
  factor: number;
  dx: number;
  dy: number;
}

export function measure(points: { clientX: number; clientY: number }[]): Fingers {
  const [a, b = a] = points;
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    apart: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  };
}

export function pinchStep(from: Fingers, to: Fingers): PinchStep {
  return { x: from.x, y: from.y, factor: from.apart && to.apart ? to.apart / from.apart : 1, dx: to.x - from.x, dy: to.y - from.y };
}

/**
 * An attachment that follows pinches on an element. Once one starts it lasts until every finger lifts,
 * so the finger that lifts last goes on panning instead of starting something of its own.
 */
export function pinch(on: { start: () => void; move: (step: PinchStep) => void; within?: (target: Node) => boolean }) {
  return (el: HTMLElement) => {
    let last: Fingers | null = null;
    const fingers = (e: TouchEvent) =>
      [...e.touches].filter((t) => el.contains(t.target as Node) && (!on.within || on.within(t.target as Node))).slice(0, 2);
    const hold = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    const onStart = (e: TouchEvent) => {
      // A first finger is never part of a pinch, even if the last one's end went unseen.
      if (e.touches.length === 1) last = null;
      const down = fingers(e);
      if (down.length < 2) return;
      hold(e);
      if (!last) on.start();
      last = measure(down);
    };
    const onMove = (e: TouchEvent) => {
      if (!last) return;
      hold(e);
      const down = fingers(e);
      if (!down.length) return;
      const now = measure(down);
      const step = pinchStep(last, now);
      last = now;
      on.move(step);
    };
    const onEnd = (e: TouchEvent) => {
      if (!last) return;
      // No click for the fingers that made it.
      hold(e);
      const down = fingers(e);
      last = down.length ? measure(down) : null;
    };
    el.addEventListener('touchstart', onStart, { passive: false });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd, { passive: false });
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  };
}

/** Whether a finger is the main way to point here, for words that say "tap" rather than "click". */
export const coarsePointer = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
