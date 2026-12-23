<script lang="ts">
  import { MAX_ZOOM, MIN_ZOOM, view, wheelZoomFactor, stopFlight, reducedMotion } from '../lib/canvas/view.svelte';
  import { closedAt, drawPage, exitPdf, openPage, reader, spaceBounds, spaceFit, spacePage, type PdfSpace } from '../lib/pdf/pdf.svelte';
  import PdfReader from './PdfReader.svelte';
  import { pinch } from '../lib/pinch';
  import { findNode } from '../lib/canvas/store.svelte';
  import { isRef } from '../lib/canvas/model';
  import { getPlace } from '../lib/places.svelte';

  /**
   * Inside a PDF: its pages laid out as on its card, full size, over the
   * canvas. Drag or scroll to move around, pinch or ⌘/Ctrl-scroll to zoom,
   * click a page to read it. Esc, the trail in the top bar, or pinching out
   * past all the pages goes back out to the canvas.
   */
  let { space }: { space: PdfSpace } = $props();

  let el: HTMLDivElement | undefined = $state();

  /** The page you last read this PDF on, in this browser, to go back to. */
  const lastPage = $derived.by(() => {
    if (reader.current) return null;
    const n = findNode(space.nodeId);
    const p = n && isRef(n.content) ? getPlace(n.content.uri)?.page : undefined;
    return p && p > 1 && p <= space.pdf.pages ? p : null;
  });
  const bounds = $derived(spaceBounds(space));
  const pages = $derived(Array.from({ length: space.pdf.pages }, (_, i) => ({ n: i + 1, box: spacePage(space, i + 1) })));

  /**
   * How sharp to draw: device pixels per page unit, in steps, so zooming redraws
   * only now and then. Held while the reader is open, since the pages are hidden.
   */
  let density = $state(1);
  $effect(() => {
    if (reader.current) return;
    const want = view.zoom * (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    density = Math.min(4, Math.max(0.25, 2 ** Math.ceil(Math.log2(want))));
  });

  /** Zoom about a screen point; a long PDF may zoom out further than the canvas, far enough to see it all and pinch out. */
  function zoomAt(sx: number, sy: number, factor: number) {
    const min = Math.min(MIN_ZOOM, spaceFit(space).zoom * 0.5);
    const next = Math.min(MAX_ZOOM, Math.max(min, view.zoom * factor));
    const wx = (sx - view.x) / view.zoom;
    const wy = (sy - view.y) / view.zoom;
    Object.assign(view, { zoom: next, x: sx - wx * next, y: sy - wy * next });
  }

  // The keys come here on the way in, and again once the reader closes.
  $effect(() => {
    if (!reader.current) el?.focus({ preventScroll: true });
  });

  // Esc goes back out from anywhere but a text field, even when the keys have wandered off (the top bar).
  $effect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== 'Escape' || reader.current || e.defaultPrevented || t?.closest?.('input, textarea, [contenteditable="true"], .menu')) return;
      e.preventDefault();
      void exitPdf();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Moving around: a drag pans; a press that doesn't move is a click on what's under it.
  let drag: { x: number; y: number; vx: number; vy: number; moved: boolean; id: number } | null = null;
  let moving = $state(false);

  function onDown(e: PointerEvent) {
    e.stopPropagation();
    if (e.button !== 0 && e.button !== 1) return;
    // Another finger: a pinch, not a drag of its own.
    if (!e.isPrimary) return;
    stopFlight();
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, id: e.pointerId };
    el?.setPointerCapture(e.pointerId);
  }
  function onMove(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= 3) return;
    drag.moved = moving = true;
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
  }
  function onUp(e: PointerEvent) {
    const d = drag;
    drag = null;
    moving = false;
    if (!d || d.moved || e.type !== 'pointerup') return;
    // Which page the click landed on, from the camera rather than the DOM (the capture retargets it).
    const r = el!.getBoundingClientRect();
    const wx = (e.clientX - r.left - view.x) / view.zoom;
    const wy = (e.clientY - r.top - view.y) / view.zoom;
    const hit = pages.find(({ box }) => wx >= box.x && wx <= box.x + box.w && wy >= box.y && wy <= box.y + box.h);
    if (hit) void openPage(hit.n);
  }

  /** The wheel pans; pinching or ⌘/Ctrl-scrolling zooms, and zooming out well past all the pages goes back out. */
  function wheel(node: HTMLElement) {
    let lastOut = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (reader.current) return;
      stopFlight();
      if (e.ctrlKey || e.metaKey) {
        // The tail of the pinch that closed the reader shouldn't carry on out of the PDF.
        if (performance.now() - closedAt < 400) return;
        const r = node.getBoundingClientRect();
        const fit = spaceFit(space).zoom;
        if (e.deltaY > 0 && view.zoom <= fit * 0.75) {
          if (e.timeStamp - lastOut > 50) void exitPdf();
          lastOut = e.timeStamp;
          return;
        }
        zoomAt(e.clientX - r.left, e.clientY - r.top, wheelZoomFactor(e));
      } else {
        view.x -= e.deltaX;
        view.y -= e.deltaY;
      }
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }

  /** Two fingers zoom and pan; pinched well past all the pages, they go back out to the canvas. */
  let leaving = false;
  const followPinch = pinch({
    start: () => {
      drag = null;
      moving = false;
      leaving = false;
      stopFlight();
    },
    move: (s) => {
      if (leaving) return;
      if (s.factor < 1 && view.zoom <= spaceFit(space).zoom * 0.75) {
        leaving = true;
        void exitPdf();
        return;
      }
      const r = el!.getBoundingClientRect();
      zoomAt(s.x - r.left, s.y - r.top, s.factor);
      view.x += s.dx;
      view.y += s.dy;
    },
  });

  /** Draw a page while it's near the screen, at the sharpness the zoom calls for; let go of it when it's far off. */
  function draw(n: number) {
    return (canvas: HTMLCanvasElement) => {
      const p = space.pdf;
      const root = el;
      if (!root) return;
      let near = false;
      let drawnAt = 0;
      let cancel: (() => void) | null = null;
      let wait = 0;
      const redraw = () => {
        clearTimeout(wait);
        if (!near) return;
        const want = density;
        if (want === drawnAt) return;
        // A beat late, so a zoom or a flight redraws once it settles rather than at every step.
        wait = window.setTimeout(
          () => {
            cancel?.();
            drawnAt = want;
            cancel = drawPage(p, n, canvas, canvas.offsetWidth || 600, want);
          },
          drawnAt ? 180 : 0,
        );
      };
      const io = new IntersectionObserver(
        (entries) => {
          near = entries.some((e) => e.isIntersecting);
          if (near) redraw();
          else if (drawnAt) {
            clearTimeout(wait);
            cancel?.();
            cancel = null;
            drawnAt = 0;
            canvas.width = canvas.height = 0;
          }
        },
        { root, rootMargin: '50%' },
      );
      io.observe(canvas);
      // Sharpness follows the zoom.
      const stop = $effect.root(() => {
        $effect(() => {
          void density;
          redraw();
        });
      });
      return () => {
        stop();
        io.disconnect();
        clearTimeout(wait);
        cancel?.();
      };
    };
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="pdf-space"
  class:moving
  role="application"
  aria-label={space.title}
  tabindex="0"
  bind:this={el}
  {@attach wheel}
  {@attach followPinch}
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={(e) => e.preventDefault()}
>
  <div
    class="space-world"
    class:still={reducedMotion()}
    style:transform="translate({view.x}px, {view.y}px) scale({view.zoom})"
    style:width="{bounds.w}px"
    style:height="{bounds.h}px"
  >
    {#each pages as { n, box } (n)}
      <div class="page" style:left="{box.x}px" style:top="{box.y}px" style:width="{box.w}px" style:height="{box.h}px" data-page={n}>
        <canvas {@attach draw(n)}></canvas>
      </div>
    {/each}
  </div>
</div>
{#if lastPage}
  <button class="island continue" onpointerdown={(e) => e.stopPropagation()} onclick={() => openPage(lastPage)}>Continue on page {lastPage}</button>
{/if}
{#if reader.current}
  {@const r = reader.current}
  {#key r}<PdfReader nodeId={space.nodeId} url={space.url} page={r.page} width={r.width} passage={r.passage} />{/key}
{/if}

<style>
  .pdf-space {
    position: absolute;
    inset: 0;
    z-index: 15;
    overflow: hidden;
    background: var(--canvas);
    outline: none;
    touch-action: none;
    user-select: none;
    cursor: default;
  }
  .continue {
    position: absolute;
    left: 50%;
    bottom: 24px;
    z-index: 16;
    transform: translateX(-50%);
    height: 36px;
    padding: 0 14px;
    border-radius: 18px;
    color: var(--ink);
    font-size: 13px;
    cursor: pointer;
  }
  .continue:hover {
    background: var(--hover);
  }
  .pdf-space.moving {
    cursor: grabbing;
  }
  .space-world {
    position: absolute;
    left: 0;
    top: 0;
    transform-origin: 0 0;
  }
  .page {
    position: absolute;
    background: #fff;
    box-shadow:
      0 0 0 1px var(--line),
      0 2px 10px rgba(0, 0, 0, 0.08);
    border-radius: 2px;
    overflow: hidden;
    cursor: zoom-in;
  }
  .page canvas {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
</style>
