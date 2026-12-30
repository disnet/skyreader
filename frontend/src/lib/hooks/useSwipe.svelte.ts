/** What a swipe each way does, for a row that can be swiped. A way with nothing to do doesn't move. */
export interface Swipes {
  left?: () => void;
  right?: () => void;
}

/** How far it takes, letting go. */
const THRESHOLD = 64;
/** How far the row follows. */
const FURTHEST = 120;

/** A row swiped sideways by touch. The page scrolls as ever when the finger goes up or down. */
export function useSwipe(swipes: () => Swipes) {
  let offset = $state(0);
  let settling = $state(false);
  let from: { x: number; y: number } | null = null;
  let sideways: boolean | null = null;

  function start(e: TouchEvent) {
    from = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    sideways = null;
    settling = false;
    offset = 0;
  }

  function move(e: TouchEvent) {
    if (!from) return;
    const { left, right } = swipes();
    if (!left && !right) return;
    const dx = e.touches[0].clientX - from.x;
    const dy = e.touches[0].clientY - from.y;
    if (sideways === null && Math.max(Math.abs(dx), Math.abs(dy)) > 10) {
      sideways = Math.abs(dx) > Math.abs(dy);
    }
    // From the first move that leans sideways: iOS won't stop a scroll that has begun.
    if ((sideways ?? Math.abs(dx) > Math.abs(dy)) && e.cancelable) e.preventDefault();
    if (sideways) offset = Math.max(left ? -FURTHEST : 0, Math.min(right ? FURTHEST : 0, dx));
  }

  function end(e: TouchEvent) {
    const swiped = from !== null && e.type === 'touchend' ? offset : 0;
    from = null;
    settling = true;
    offset = 0;
    if (swiped > THRESHOLD) swipes().right?.();
    else if (swiped < -THRESHOLD) swipes().left?.();
  }

  return {
    get offset() {
      return offset;
    },
    /** Letting go now would do it. */
    get ready() {
      return Math.abs(offset) > THRESHOLD;
    },
    /** On its way back. */
    get settling() {
      return settling;
    },
    row(node: HTMLElement) {
      // Not Svelte's own: its touchmove is passive, which can't stop a scroll.
      node.addEventListener('touchstart', start, { passive: true });
      node.addEventListener('touchmove', move, { passive: false });
      node.addEventListener('touchend', end);
      node.addEventListener('touchcancel', end);
      return {
        destroy() {
          node.removeEventListener('touchstart', start);
          node.removeEventListener('touchmove', move);
          node.removeEventListener('touchend', end);
          node.removeEventListener('touchcancel', end);
        },
      };
    },
  };
}
