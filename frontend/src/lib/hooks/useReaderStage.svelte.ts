import { flushSync, onDestroy, tick } from 'svelte';
import {
  landFromLevel,
  landFromReading,
  pageRadius,
  pageTransform,
  pullFromLevel,
  pullFromReading,
  stretches,
  type StageLevel,
} from '$lib/utils/readerStage';
import { prefersReducedMotion } from '$lib/utils/motion';

// The phone reader's page as a card on a ground: reading, stepped back, or up
// in the corner with a list under it (`utils/readerStage.ts` has the geometry,
// `feed/ReaderGround.svelte` draws what's under the page).
//
// The page is the reader's own scroller. While reading, and while the lift is
// showing, nothing here styles it: changing a scroller or what holds it under a
// moving finger can end the scroll (iOS Safari does). Only once the page leaves
// for the ground is it transformed (`posed`), and the transform comes off again
// once it's back, since a transformed scroller also carries its fixed children.

/** What the ground shows: its first view, or one opened from it. */
export type StageView = 'all' | 'look' | 'collections' | 'tags' | 'share';

const SETTLE_MS = 400;
const FLY_MS = 310;
/** Stillness before a pull at the end counts, so a run of flicks doesn't set it off. */
const REST_MS = 600;
/** A second tap within this is a double tap (it marks the paragraph), not two. */
const DOUBLE_TAP_MS = 280;
const DRAG_SLOP = 7;
/** A tap on one of these is its own. */
const TAP_TARGETS =
  'a, button, input, textarea, select, label, summary, video, audio, iframe, img, svg, mark, [role="button"], [tabindex]';

/** A swipe along the Desk: how far the finger has gone, right positive. */
export interface Along {
  drag: (dx: number) => void;
  drop: (dx: number, speed: number) => void;
  /** The page is out of the way beside the picker: up and down do nothing. */
  only: boolean;
}

export interface ReaderStageOptions {
  page: () => HTMLElement | undefined;
  enabled: () => boolean;
  /** Pages turned sideways: a pull up anywhere on the text steps back. */
  pullAnywhere: () => boolean;
  /** Text that scrolls: pulling on at its end steps back. */
  pullAtEnd: () => boolean;
  /** False where two fingers are the content's own (an original PDF's zoom). */
  pinch: () => boolean;
  /** Something floats over the text (a menu, a selection): a tap puts that away. */
  busy: () => boolean;
  onTap: () => void;
  /** The page is about to leave: the last moment to measure it as it's read. */
  onLeave: () => void;
  /** Pulling the strip down puts the lift away. */
  onLower: () => void;
  onArchive: () => (() => void | Promise<void>) | undefined;
  /** Sideways on the strip or the small page, where there's a Desk to move along. */
  along: () => Along | undefined;
}

export function useReaderStage(options: ReaderStageOptions) {
  let level = $state<StageLevel>(0);
  let view = $state<StageView>('all');
  let posed = $state(false);
  let dragging = $state(false);
  let p = $state(0);
  let q = $state(0);
  let y = $state(0);
  // Along the Desk, in places: -1 has the next piece in the middle.
  let x = $state(0);
  // Moving along at full size, still lifted.
  let sliding = $state(false);
  let flying = $state(false);
  // Where a view was opened from, so its Back goes there.
  let openedFrom: StageLevel = 1;
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let flyTimer: ReturnType<typeof setTimeout> | undefined;
  // Clicks the browser still sends after a drag aren't taps.
  let ignoreClicksUntil = 0;

  const height = () => options.page()?.clientHeight || window.innerHeight;

  function pose() {
    clearTimeout(restTimer);
    if (posed) return;
    options.onLeave();
    posed = true;
    p = q = y = x = 0;
  }

  /** Follow the finger. */
  function live(v: number) {
    pose();
    dragging = true;
    ({ p, q } = stretches(v));
  }

  function settle(next: StageLevel, nextView?: StageView) {
    if (next === 0 && !posed) return;
    if (!posed) {
      // Drawn in place first, so there's somewhere to move from.
      pose();
      flushSync();
      void options.page()?.offsetHeight;
    }
    dragging = false;
    if (next > 0) sliding = false;
    level = next;
    ({ p, q } = stretches(next));
    // Appearance belongs beside the small page, so it lasts through a pull;
    // the lists need the room, so stepping down from them closes them.
    view = nextView ?? (next === 2 || (next === 1 && view === 'look') ? view : 'all');
    clearTimeout(restTimer);
    if (next === 0) restTimer = setTimeout(rest, prefersReducedMotion() ? 0 : SETTLE_MS);
  }

  /** Back to an ordinary scroller. */
  function rest() {
    clearTimeout(restTimer);
    clearTimeout(flyTimer);
    level = 0;
    view = 'all';
    posed = dragging = flying = sliding = false;
    p = q = y = x = 0;
  }

  /** Move along the Desk; `held` while a finger has it. */
  function slide(to: number, held = false) {
    clearTimeout(restTimer);
    clearTimeout(flyTimer);
    if (!posed) {
      pose();
      if (!held) {
        flushSync();
        void options.page()?.offsetHeight;
      }
    }
    if (level === 0) sliding = true;
    dragging = held;
    x = to;
    if (!held && to === 0 && level === 0)
      restTimer = setTimeout(rest, prefersReducedMotion() ? 0 : SETTLE_MS);
  }

  /** The piece slid to is the open one now: the same picture, from its own place. */
  async function arrive() {
    clearTimeout(restTimer);
    clearTimeout(flyTimer);
    x = y = 0;
    flying = false;
    dragging = true;
    // Drawn once without moving, before anything else may.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    dragging = false;
    if (level === 0) rest();
  }

  function open(next: StageView) {
    openedFrom = level === 2 ? 2 : 1;
    settle(next === 'look' && level < 2 ? 1 : 2, next);
  }

  /** One step toward reading. False when already there. */
  function back(): boolean {
    if (level === 0) return false;
    if (view !== 'all') settle(openedFrom, 'all');
    else settle(level === 2 ? 1 : 0);
    return true;
  }

  /** The page goes up and off, then the host archives it. */
  function archive() {
    const act = options.onArchive();
    if (!act || flying) return;
    const steppedBack = level === 1;
    settle(1);
    flying = true;
    clearTimeout(flyTimer);
    const off = () => {
      y = -height();
      flyTimer = setTimeout(
        async () => {
          await act();
          // The host closes the reader, or has the next piece in this one's
          // place; if it did neither, the page comes back.
          if (flying) flyTimer = setTimeout(rest, 700);
        },
        prefersReducedMotion() ? 0 : FLY_MS
      );
    };
    flyTimer = setTimeout(off, steppedBack || prefersReducedMotion() ? 0 : SETTLE_MS - 20);
  }

  // ── Gestures ──────────────────────────────────────────────────────────────

  const noClicks = (ms = 80) => (ignoreClicksUntil = performance.now() + ms);
  function swallowClick(e: MouseEvent) {
    if (performance.now() >= ignoreClicksUntil) return;
    e.stopPropagation();
    e.preventDefault();
  }
  const stop = (e: Event) => e.stopPropagation();

  function listen(node: HTMLElement, handlers: Record<string, (e: never) => void>, active = false) {
    const list = Object.entries(handlers) as [string, EventListener][];
    for (const [name, fn] of list) node.addEventListener(name, fn, { passive: !active });
    return () => list.forEach(([name, fn]) => node.removeEventListener(name, fn));
  }

  /** The text: a tap, a pinch, and a pull on past its end. */
  function pageGestures(node: HTMLElement) {
    let g:
      | { kind: 'pinch'; gap: number; live: boolean }
      | { kind: 'pull'; x: number; y: number; at: number; live: boolean }
      | null = null;
    let scrolledAt = 0;
    let liftedAt = 0;
    let moved = false;
    let wasBusy = false;
    let tapTimer: ReturnType<typeof setTimeout> | undefined;

    const gapOf = (e: TouchEvent) =>
      Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
    const selecting = () => window.getSelection()?.isCollapsed === false;

    function touchstart(e: TouchEvent) {
      if (level > 0) return;
      if (g?.live) {
        // Another finger joined a pull or a pinch: it's neither any more.
        g = null;
        noClicks();
        return settle(0);
      }
      if (e.touches.length === 2 && options.pinch()) {
        g = { kind: 'pinch', gap: gapOf(e), live: false };
        moved = true;
        return;
      }
      if (e.touches.length !== 1) return void (g = null);
      moved = false;
      const still = performance.now() - Math.max(scrolledAt, liftedAt) > REST_MS;
      const atEnd = node.scrollTop >= node.scrollHeight - node.clientHeight - 2;
      const pulls = options.pullAnywhere() || (options.pullAtEnd() && atEnd && still);
      const { clientX: x, clientY } = e.touches[0];
      g =
        pulls && !options.busy() && !selecting()
          ? { kind: 'pull', x, y: clientY, at: e.timeStamp, live: false }
          : null;
    }

    function touchmove(e: TouchEvent) {
      if (!g) return;
      if (g.kind === 'pinch') {
        if (e.touches.length !== 2) return;
        if (e.cancelable) e.preventDefault();
        const together = 1 - gapOf(e) / g.gap;
        if (!g.live && together < 0.04) return;
        g.live = true;
        live(Math.min(1, Math.max(0, together / 0.45)));
        return;
      }
      if (e.touches.length !== 1) return;
      const up = g.y - e.touches[0].clientY;
      if (!g.live) {
        const across = Math.abs(e.touches[0].clientX - g.x);
        // Down, sideways or a selection being dragged: not this gesture.
        if (up < -4 || (across > 6 && across > up) || selecting()) return void (g = null);
        if (up <= 0) return;
        if (e.cancelable) e.preventDefault();
        if (up <= 6) return;
        g.live = true;
      }
      if (e.cancelable) e.preventDefault();
      moved = true;
      live(pullFromReading(up, height()));
    }

    function touchend(e: TouchEvent) {
      if (e.touches.length === 0) liftedAt = performance.now();
      const was = g;
      if (!was || (was.kind === 'pinch' && e.touches.length > 1)) return;
      g = null;
      if (!was.live) return;
      noClicks();
      if (e.type === 'touchcancel') return settle(0);
      if (was.kind === 'pinch') return settle(p > 0.35 ? 1 : 0);
      const up = was.y - e.changedTouches[0].clientY;
      settle(landFromReading(p + q, up / Math.max(1, e.timeStamp - was.at)));
    }

    function pointerdown() {
      wasBusy = options.busy() || selecting();
      // The second of a double tap: neither is a tap of ours.
      if (tapTimer) wasBusy = true;
      clearTimeout(tapTimer);
      tapTimer = undefined;
    }

    function click(e: MouseEvent) {
      if (!options.enabled() || level > 0 || posed || moved || wasBusy) return;
      if (e.defaultPrevented || selecting()) return;
      const own = (e.target as Element | null)?.closest(TAP_TARGETS);
      if (own && own !== node && node.contains(own)) return;
      tapTimer = setTimeout(() => {
        tapTimer = undefined;
        if (level === 0 && !options.busy() && !selecting()) options.onTap();
      }, DOUBLE_TAP_MS);
    }

    const offs = [
      listen(node, { touchstart, touchend, touchcancel: touchend, click }),
      listen(node, { touchmove }, true),
      listen(node, { scroll: () => (scrolledAt = performance.now()) }),
      // iOS Safari pinches the browser's own zoom through this one.
      listen(node, { gesturestart: (e: Event) => options.pinch() && e.preventDefault() }, true),
    ];
    // On the way down: what the tap is about to put away is still there.
    node.addEventListener('pointerdown', pointerdown, true);
    return () => {
      clearTimeout(tapTimer);
      node.removeEventListener('pointerdown', pointerdown, true);
      offs.forEach((off) => off());
    };
  }

  $effect(() => {
    const node = options.page();
    if (!node || !options.enabled()) return;
    return pageGestures(node);
  });
  // Off the phone layout (a rotation, a resize) there's no ground to be on.
  $effect(() => {
    if (!options.enabled()) rest();
  });

  function dropAlong(along: Along, from: { x: number; at: number }, e: PointerEvent) {
    if (e.type === 'pointercancel') return along.drop(0, 0);
    const dx = e.clientX - from.x;
    along.drop(dx, dx / Math.max(1, e.timeStamp - from.at));
  }

  /** The strip under the lifted page: pull it up to step back, down to put it away. */
  function strip(node: HTMLElement) {
    let g: { x: number; y: number; at: number; live: boolean; along?: Along } | null = null;
    const off = listen(node, {
      touchstart: stop,
      touchmove: stop,
      touchend: stop,
      pointerdown: (e: PointerEvent) => {
        if (e.isPrimary && e.button === 0 && !flying && level === 0)
          g = { x: e.clientX, y: e.clientY, at: e.timeStamp, live: false };
      },
      pointermove: (e: PointerEvent) => {
        if (!g || !e.isPrimary) return;
        const up = g.y - e.clientY;
        if (!g.live) {
          const across = Math.abs(e.clientX - g.x);
          if (Math.abs(up) < DRAG_SLOP && across < DRAG_SLOP) return;
          if (across > Math.abs(up)) {
            g.along = options.along();
            if (!g.along) return void (g = null);
          } else if (up < 0) {
            if (up > -14) return;
            g = null;
            noClicks(400);
            options.onLower();
            return;
          }
          g.live = true;
          node.setPointerCapture(e.pointerId);
        }
        if (g.along) return g.along.drag(e.clientX - g.x);
        live(pullFromReading(up, height()));
      },
      pointerup: end,
      pointercancel: end,
    });
    function end(e: PointerEvent) {
      const was = g;
      g = null;
      if (!was?.live) return;
      noClicks();
      if (was.along) return dropAlong(was.along, was, e);
      if (e.type === 'pointercancel') return settle(0);
      settle(landFromReading(p + q, (was.y - e.clientY) / Math.max(1, e.timeStamp - was.at)));
    }
    // It can come up under a trackpad's pointer partway through a scroll.
    const wheel = (e: WheelEvent) => options.page()?.scrollBy({ top: e.deltaY });
    const offWheel = listen(node, { wheel });
    node.addEventListener('click', swallowClick, true);
    return {
      destroy() {
        off();
        offWheel();
        node.removeEventListener('click', swallowClick, true);
      },
    };
  }

  /** The ground: pull it up for more, down to go back a step. Its lists scroll. */
  function ground(node: HTMLElement) {
    let g: { x: number; y: number; at: number; from: 1 | 2; atTop: boolean; live: boolean } | null =
      null;
    const start = (x: number, y: number, at: number) => {
      if (level === 0 || flying) return;
      const list = node.querySelector('[data-stage-view].at');
      g = { x, y, at, from: level, atTop: (list?.scrollTop ?? 0) <= 0, live: false };
    };
    const move = (x: number, at: number, e: Event) => {
      if (!g) return;
      if (!g.live) {
        const up = g.y - at;
        const across = Math.abs(x - g.x);
        if (Math.abs(up) < DRAG_SLOP && across < DRAG_SLOP) return;
        if (across > Math.abs(up) || (g.from === 2 && (up > 0 || !g.atTop))) return void (g = null);
        g.live = true;
        g.y = at;
        const field = document.activeElement;
        if (field instanceof HTMLInputElement) field.blur();
      }
      if (e.cancelable) e.preventDefault();
      const v = pullFromLevel(g.from, g.y - at, height());
      live(g.from === 2 ? Math.max(1, v) : v);
    };
    const end = (at: number, e: Event) => {
      const was = g;
      g = null;
      if (!was?.live) return;
      noClicks();
      if (e.type.endsWith('cancel')) return settle(was.from);
      settle(landFromLevel(was.from, p + q, (was.y - at) / Math.max(1, e.timeStamp - was.at)));
    };
    const offs = [
      listen(
        node,
        {
          touchstart: (e: TouchEvent) => {
            stop(e);
            if (e.touches.length === 1)
              start(e.touches[0].clientX, e.touches[0].clientY, e.timeStamp);
          },
          touchmove: (e: TouchEvent) => {
            stop(e);
            if (e.touches.length === 1) move(e.touches[0].clientX, e.touches[0].clientY, e);
          },
        },
        true
      ),
      listen(node, {
        touchend: (e: TouchEvent) => (stop(e), end(e.changedTouches[0].clientY, e)),
        touchcancel: (e: TouchEvent) => (stop(e), end(e.changedTouches[0].clientY, e)),
        pointerdown: (e: PointerEvent) => {
          if (e.pointerType === 'mouse' && !(e.target instanceof HTMLInputElement))
            start(e.clientX, e.clientY, e.timeStamp);
        },
      }),
    ];
    const mousemove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') move(e.clientX, e.clientY, e);
    };
    const mouseup = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') end(e.clientY, e);
    };
    window.addEventListener('pointermove', mousemove);
    window.addEventListener('pointerup', mouseup);
    node.addEventListener('click', swallowClick, true);
    return {
      destroy() {
        offs.forEach((off) => off());
        window.removeEventListener('pointermove', mousemove);
        window.removeEventListener('pointerup', mouseup);
        node.removeEventListener('click', swallowClick, true);
      },
    };
  }

  /**
   * The small page: a tap or a pull down reads on, a flick up archives it, and
   * sideways goes along the Desk. A card `beside` it only does the last.
   */
  function card(node: HTMLElement, beside = false) {
    let g: {
      x: number;
      y: number;
      at: number;
      from: 1 | 2;
      live: boolean;
      along?: Along;
    } | null = null;
    const off = listen(node, {
      touchstart: stop,
      touchmove: stop,
      touchend: stop,
      pointerdown: (e: PointerEvent) => {
        if (!e.isPrimary || e.button !== 0 || level === 0 || flying) return;
        g = { x: e.clientX, y: e.clientY, at: e.timeStamp, from: level, live: false };
        node.setPointerCapture(e.pointerId);
      },
      pointermove: (e: PointerEvent) => {
        if (!g || !e.isPrimary) return;
        const up = g.y - e.clientY;
        const dx = e.clientX - g.x;
        if (!g.live) {
          if (Math.abs(up) < DRAG_SLOP && Math.abs(dx) < DRAG_SLOP) return;
          if (g.from === 1 && Math.abs(dx) > Math.abs(up)) g.along = options.along();
          if (!g.along && (beside || options.along()?.only)) return void (g = null);
          g.live = true;
        }
        if (g.along) return g.along.drag(dx);
        if (g.from === 2) return live(Math.max(1, pullFromLevel(2, up, height())));
        live(up > 0 ? 1 : pullFromLevel(1, up, height()));
        // With nothing to archive, it only gives a little.
        y = up > 0 ? -(options.onArchive() ? up : up * 0.15) : 0;
      },
      pointerup: end,
      pointercancel: end,
    });
    function end(e: PointerEvent) {
      const was = g;
      g = null;
      if (!was?.live) return;
      noClicks();
      if (was.along) return dropAlong(was.along, was, e);
      if (e.type === 'pointercancel') {
        y = 0;
        return settle(was.from);
      }
      const up = was.y - e.clientY;
      const speed = up / Math.max(1, e.timeStamp - was.at);
      if (was.from === 1 && up > 0) {
        if (options.onArchive() && (up > 120 || (up > 30 && speed > 0.5))) return archive();
        y = 0;
        return settle(1);
      }
      settle(landFromLevel(was.from, p + q, speed));
    }
    node.addEventListener('click', swallowClick, true);
    return {
      destroy() {
        off();
        node.removeEventListener('click', swallowClick, true);
      },
    };
  }

  onDestroy(() => {
    clearTimeout(restTimer);
    clearTimeout(flyTimer);
  });

  return {
    get level() {
      return level;
    },
    get view() {
      return view;
    },
    /** The page has left its place, or is on its way back to it. */
    get posed() {
      return posed;
    },
    get dragging() {
      return dragging;
    },
    /** On its way off, moving. */
    get flying() {
      return flying && y !== 0;
    },
    /** From the choice to archive until the host has been told. */
    get archiving() {
      return flying;
    },
    get p() {
      return p;
    },
    get q() {
      return q;
    },
    /** The page's transform and corners; undefined while it's in its own place. */
    get transform() {
      return posed ? pageTransform(p, q, y, x) : undefined;
    },
    get radius() {
      return posed ? pageRadius(p, q) : undefined;
    },
    get x() {
      return x;
    },
    get sliding() {
      return sliding;
    },
    slide,
    arrive,
    settle,
    open,
    back,
    archive,
    /** Straight back to reading, to go somewhere in the text or open a sheet. */
    async close() {
      rest();
      await tick();
    },
    strip,
    ground,
    card,
  };
}

export type ReaderStage = ReturnType<typeof useReaderStage>;
