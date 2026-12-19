/**
 * PDFs drawn as pages (Muse/Allume style): a save's PDF shows on its card as a
 * grid of pages. A click on the card goes into the PDF, like a canvas card: its
 * pages fill their own space. A click on a page there flies onto it and opens
 * it in a reader you can scroll through.
 *
 * pdf.js is loaded only once a PDF card is on screen, so it stays out of the
 * main bundle.
 */

import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { cameraHooks, fillView, flyTo, startDive, view, type Camera } from '../canvas/view.svelte';
import { board, findNode } from '../canvas/store.svelte';
import { hasPassage } from '../sources/passage';

type PdfJs = typeof import('pdfjs-dist');
let lib: Promise<PdfJs> | null = null;

// The legacy build: the same pdf.js with polyfills for the very new built-ins the modern one
// expects (Map.getOrInsertComputed and others), which Safari and older Chrome lack.
function pdfjs(): Promise<PdfJs> {
  lib ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<PdfJs>,
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]).then(([m, worker]) => {
    m.GlobalWorkerOptions.workerSrc = worker.default;
    return m;
  });
  // A failed load (offline) may be tried again later.
  lib.catch(() => (lib = null));
  return lib;
}

/** An open PDF: the document, its page count, and its first page's height over width, which every page cell uses. */
export interface Pdf {
  doc: PDFDocumentProxy;
  pages: number;
  aspect: number;
}

const docs = new Map<string, Promise<Pdf>>();

/** The PDF at a blob: URL (see saveFileUrl), opened once per URL and kept for the session. */
export function openPdf(url: string): Promise<Pdf> {
  let hit = docs.get(url);
  if (!hit) {
    hit = (async () => {
      const m = await pdfjs();
      const data = new Uint8Array(await (await fetch(url)).arrayBuffer());
      // Drawn as pictures only: no XFA forms (pdf.js never runs a PDF's scripts without a viewer that asks).
      // The decoders, character maps and fonts some PDFs need are served from /pdfjs/ (vite.config.ts).
      const doc = await m.getDocument({
        data,
        enableXfa: false,
        wasmUrl: '/pdfjs/wasm/',
        cMapUrl: '/pdfjs/cmaps/',
        standardFontDataUrl: '/pdfjs/standard_fonts/',
        iccUrl: '/pdfjs/iccs/',
      }).promise;
      const first = await doc.getPage(1);
      const vp = first.getViewport({ scale: 1 });
      return { doc, pages: doc.numPages, aspect: vp.height / vp.width };
    })();
    hit.catch(() => docs.delete(url));
    docs.set(url, hit);
  }
  return hit;
}

/** Most pixels in one page's bitmap: under iOS Safari's per-canvas limit (16.7M). */
const MAX_PIXELS = 16_000_000;

/**
 * How many device pixels wide to draw a page `cssWidth` layout pixels wide:
 * big enough to be sharp, never so big a phone runs out of canvas memory.
 */
export function bitmapWidth(cssWidth: number, density: number, aspect: number): number {
  const most = Math.min(4096, Math.floor(Math.sqrt(MAX_PIXELS / Math.max(aspect, 0.01))));
  return Math.min(most, Math.max(1, Math.round(cssWidth * density)));
}

/**
 * Draw page `n` (from 1) into a canvas `cssWidth` layout pixels wide, sharp at
 * `density` device pixels per layout pixel. Returns a cancel function.
 */
export function drawPage(pdf: Pdf, n: number, canvas: HTMLCanvasElement, cssWidth: number, density: number): () => void {
  let task: RenderTask | null = null;
  let cancelled = false;
  pdf.doc.getPage(n).then((page) => {
    if (cancelled) return;
    const base = page.getViewport({ scale: 1 });
    const width = bitmapWidth(cssWidth, density, base.height / base.width);
    const viewport = page.getViewport({ scale: width / base.width });
    // Draw off to the side and swap in, so a redraw at a new size doesn't flash white.
    const off = document.createElement('canvas');
    off.width = Math.round(viewport.width);
    off.height = Math.round(viewport.height);
    task = page.render({ canvas: off, viewport });
    task.promise
      .then(() => {
        if (cancelled) return;
        canvas.width = off.width;
        canvas.height = off.height;
        canvas.getContext('2d')?.drawImage(off, 0, 0);
      })
      .catch(() => {})
      .finally(() => {
        off.width = off.height = 0;
        // Let go of what the page parsed (its fonts and images) until it's drawn again.
        page.cleanup();
      });
  }).catch(() => {
    // A broken page stays blank; the rest still draw.
  });
  return () => {
    cancelled = true;
    task?.cancel();
  };
}

/**
 * Lay page `n`'s text over its picture, as invisible text to select and copy,
 * in a box `cssWidth` × `cssHeight` the page is fitted into (centred, as the
 * canvas's object-fit: contain draws it). Returns a cancel function.
 */
export function drawText(
  pdf: Pdf,
  n: number,
  container: HTMLElement,
  cssWidth: number,
  cssHeight: number,
  onDrawn?: () => void,
): () => void {
  let layer: { cancel(): void } | null = null;
  let cancelled = false;
  Promise.all([pdfjs(), pdf.doc.getPage(n)])
    .then(([m, page]) => {
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(cssWidth / base.width, cssHeight / base.height);
      const viewport = page.getViewport({ scale });
      container.replaceChildren();
      // pdf.js sizes the layer and its text from these (a page's UserUnit scales it like the picture).
      container.style.setProperty('--total-scale-factor', String(scale * page.userUnit));
      container.style.setProperty('--scale-round-x', '1px');
      container.style.setProperty('--scale-round-y', '1px');
      // Where the page's picture sits in the box (centred), turned or not; the layer's
      // data-main-rotation rule turns it about its top-left corner into that place.
      container.style.left = `${(cssWidth - viewport.width) / 2}px`;
      container.style.top = `${(cssHeight - viewport.height) / 2}px`;
      const text = new m.TextLayer({ textContentSource: page.streamTextContent(), container, viewport });
      layer = text;
      return text.render().then(() => {
        if (cancelled) return;
        // Past the last line: dragging below the text extends the selection to the end, not across the page.
        const end = document.createElement('div');
        end.className = 'endOfContent';
        container.append(end);
        onDrawn?.();
      });
    })
    .catch(() => {
      // No text to select on this page (a scan, or a broken page); its picture still shows.
    });
  return () => {
    cancelled = true;
    layer?.cancel();
    container.replaceChildren();
  };
}

const texts = new WeakMap<Pdf, Map<number, Promise<string>>>();

/**
 * Page `n`'s text, read once, joined as the text layer lays it out (pieces
 * run together, a space at each line end), so a match here is found there too.
 */
function pageText(pdf: Pdf, n: number): Promise<string> {
  let pages = texts.get(pdf);
  if (!pages) texts.set(pdf, (pages = new Map()));
  let hit = pages.get(n);
  if (!hit) {
    hit = pdf.doc
      .getPage(n)
      .then(async (p) => {
        const c = await p.getTextContent();
        p.cleanup();
        return c.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? ' ' : '') : '')).join('');
      })
      .catch(() => '');
    pages.set(n, hit);
  }
  return hit;
}

/** The page (from 1) a highlighted passage is on, or null when the PDF's text doesn't have it. Reads page by page, stopping at the first. */
export async function pageOfPassage(pdf: Pdf, passage: string): Promise<number | null> {
  let next = pdf.pages ? await pageText(pdf, 1) : '';
  for (let i = 1; i <= pdf.pages; i++) {
    const here = next;
    next = i < pdf.pages ? await pageText(pdf, i + 1) : '';
    // A passage may run onto the next page: look across the join too.
    if (hasPassage(here, passage) || (next && hasPassage(`${here} ${next}`, passage) && !hasPassage(next, passage))) return i;
  }
  return null;
}

/** Cards that show a PDF's pages: a click on one goes into the PDF. */
export const pdfGrids = new SvelteSet<string>();

/** Cards that hold a PDF, with its blob: URL once loaded (for "Open in new tab"). */
export const pdfCards = new SvelteMap<string, string | null>();

/** PDF cards switched to their article text instead of their pages, from the card menu. Not saved. */
export const pdfAsText = new SvelteSet<string>();

// --- going into a PDF ----------------------------------------------------------
//
// Like a canvas card, a PDF card can be gone into: the camera dives into the
// card, and the PDF's own space takes over, its pages laid out as on the card
// (same columns, same proportions) at full size, to pan and zoom around. Its
// name joins the trail in the top bar. While inside, the camera (`view`) is the
// PDF space's; the canvas's camera waits in `back` for the way out.

/** How wide a page is in the PDF space's own units. */
export const SPACE_PAGE_W = 600;

export interface PdfSpace {
  nodeId: string;
  url: string;
  title: string;
  pdf: Pdf;
  cols: number;
  /** The gap between pages, in the space's units: the card's gap scaled up with its pages. */
  gap: number;
  /** The canvas's camera when it was gone into, to return to, and which canvas that was. */
  back: Camera;
  rkey: string | null;
}

export const pdfSpace = $state({ current: null as PdfSpace | null });

/** The page open in the reader, over the PDF space. */
export const reader = $state({
  current: null as null | { page: number; width: number; passage?: string },
});

/** When the PDF space or reader last closed: the rest of the pinch that closed it shouldn't then zoom what's under it. */
export let closedAt = 0;

/** Room left around a page the camera flies onto, and above and below the reader's pages, in screen pixels. */
export const READER_MARGIN = 64;
const visibleWidth = () => view.width - view.insetLeft - view.insetRight;
const ENTER_MS = 380;

type Box = { x: number; y: number; w: number; h: number };

/** Page `n`'s box (from 1) in the PDF space. */
export function spacePage(sp: Pick<PdfSpace, 'pdf' | 'cols' | 'gap'>, n: number): Box {
  const h = SPACE_PAGE_W * sp.pdf.aspect;
  const i = n - 1;
  return { x: (i % sp.cols) * (SPACE_PAGE_W + sp.gap), y: Math.floor(i / sp.cols) * (h + sp.gap), w: SPACE_PAGE_W, h };
}

/** All the pages of the PDF space, as one box. */
export function spaceBounds(sp: Pick<PdfSpace, 'pdf' | 'cols' | 'gap'>): Box {
  const rows = Math.ceil(sp.pdf.pages / sp.cols);
  const cols = Math.min(sp.cols, sp.pdf.pages);
  return { x: 0, y: 0, w: cols * SPACE_PAGE_W + (cols - 1) * sp.gap, h: rows * SPACE_PAGE_W * sp.pdf.aspect + (rows - 1) * sp.gap };
}

/** The camera that shows a box whole with a margin. */
function around(r: Box, margin: number): Camera {
  const zoom = Math.min((visibleWidth() - margin * 2) / r.w, (view.height - margin * 2) / r.h);
  const m = margin / zoom;
  return fillView({ x: r.x - m, y: r.y - m, w: r.w + m * 2, h: r.h + m * 2 });
}

/** The camera that shows the whole PDF space. */
export function spaceFit(sp: PdfSpace): Camera {
  return around(spaceBounds(sp), 64);
}

/** A card's grid of pages, as laid out in the card. */
function gridOf(nodeId: string) {
  return document.querySelector<HTMLElement>(`[data-pdf-grid="${CSS.escape(nodeId)}"] .pages`);
}

/** An element on a card, as a box in world coordinates (the card is drawn scaled by the camera). */
function worldRect(nodeId: string, el: Element) {
  const n = findNode(nodeId);
  const card = el.closest('.node');
  if (!n || !card) return null;
  const c = card.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const s = view.zoom;
  return { x: n.x + (r.left - c.left) / s, y: n.y + (r.top - c.top) / s, w: r.width / s, h: r.height / s };
}

/**
 * Where a passage on page `n` (at `frac` of its height) sits on the PDF's card,
 * as a distance below the card's top in canvas units, for placing a highlight
 * popped out beside it.
 */
export function cardOffset(nodeId: string, n: number, frac: number): number {
  const node = findNode(nodeId);
  const cell = gridOf(nodeId)?.querySelector(`[data-page="${n}"]`);
  const r = cell && worldRect(nodeId, cell);
  if (!node || !r) return 0;
  return Math.max(0, Math.min(node.h, r.y - node.y + Math.max(0, Math.min(1, frac)) * r.h));
}

// Anything that goes to a card or places one at the middle of the view (search, the library…) leaves the PDF first.
cameraHooks.leave = () => {
  if (pdfSpace.current) void exitPdf(false);
};

let entering = false;
/** Going back out is a flight too; going in again waits for it to land. */
let leaving = false;

/**
 * Go into the PDF on a card: dive into the card, then carry on in the PDF's own
 * space from exactly where its pages were drawn on the card, and settle to
 * show them all. False if it can't (no PDF yet, already going in).
 */
export async function enterPdf(nodeId: string): Promise<boolean> {
  const n = findNode(nodeId);
  const url = pdfCards.get(nodeId);
  if (!n || !url || entering || leaving || pdfSpace.current) return false;
  entering = true;
  const endDive = startDive();
  const back = { x: view.x, y: view.y, zoom: view.zoom };
  try {
    const pdf = await openPdf(url);
    board.selected = [];
    await flyTo(fillView(n), ENTER_MS);
    const grid = gridOf(nodeId);
    const viewport = grid?.closest('.viewport');
    if (!grid || !viewport) {
      void flyTo(back, ENTER_MS);
      return false;
    }
    const cols = Number(grid.dataset.cols) || 1;
    const cell = Number(grid.dataset.cell) || 1;
    const gap = (Number(grid.dataset.gap) || 8) * (SPACE_PAGE_W / cell);
    const sp: PdfSpace = { nodeId, url, title: grid.dataset.title || 'PDF', pdf, cols, gap, back, rkey: board.rkey };
    // The space starts where the card drew its pages, so nothing jumps.
    const r = grid.getBoundingClientRect();
    const v = viewport.getBoundingClientRect();
    const zoom = r.width / spaceBounds(sp).w;
    Object.assign(view, { zoom, x: r.left - v.left, y: r.top - v.top });
    pdfSpace.current = sp;
    void flyTo(spaceFit(sp), ENTER_MS);
    return true;
  } catch {
    return false;
  } finally {
    entering = false;
    endDive();
  }
}

/**
 * Come back out to the canvas: it starts zoomed into the card so its pages sit
 * where the space's were, and pulls back to where the canvas was.
 */
export async function exitPdf(animate = true) {
  const sp = pdfSpace.current;
  if (!sp) return;
  reader.current = null;
  closedAt = performance.now();
  const grid = gridOf(sp.nodeId);
  const R = grid && worldRect(sp.nodeId, grid);
  if (R && animate) {
    const z = (spaceBounds(sp).w * view.zoom) / R.w;
    Object.assign(view, { zoom: z, x: view.x - R.x * z, y: view.y - R.y * z });
  }
  pdfSpace.current = null;
  void docs.get(sp.url)?.then((p) => p.doc.cleanup(), () => {});
  if (!R || !animate) {
    // Another canvas opened meanwhile has its own camera; only the one gone in from gets this back.
    if (board.rkey === sp.rkey) Object.assign(view, sp.back);
    return;
  }
  const endDive = startDive();
  leaving = true;
  try {
    await flyTo(sp.back, ENTER_MS);
  } finally {
    leaving = false;
    endDive();
  }
}

let opening = 0;

/** Fly onto page `n` of the PDF space, then open it in the reader at the same size, to scroll on from there. */
export async function openPage(n: number, passage?: string): Promise<boolean> {
  const sp = pdfSpace.current;
  if (!sp || reader.current) return false;
  const r = spacePage(sp, n);
  const to = around(r, READER_MARGIN);
  const id = ++opening;
  await flyTo(to, 340);
  // Only if the camera got there: a pan, zoom or another page clicked on the way stops it.
  const arrived = Math.abs(view.zoom - to.zoom) < 1e-6 && Math.abs(view.x - to.x) < 0.5 && Math.abs(view.y - to.y) < 0.5;
  if (id !== opening || !arrived || reader.current || pdfSpace.current !== sp) return false;
  reader.current = { page: n, width: Math.round(r.w * to.zoom), passage };
  return true;
}

/**
 * Close the reader on page `n`: the camera starts on that page in the PDF
 * space, where the reader showed it, and pulls back to all the pages.
 */
export async function closeReader(n: number) {
  const sp = pdfSpace.current;
  if (!reader.current || !sp) return;
  await flyTo(around(spacePage(sp, n), READER_MARGIN), 0);
  reader.current = null;
  closedAt = performance.now();
  void flyTo(spaceFit(sp), 340);
}

/**
 * "Show in article" for a PDF shown as pages: go into it and open the reader
 * on the page with the passage, scrolled to it. False when the PDF's text
 * doesn't have it, or it couldn't be opened.
 */
export async function revealInPdf(nodeId: string, url: string, passage: string): Promise<boolean> {
  const pdf = await openPdf(url);
  const page = await pageOfPassage(pdf, passage);
  if (page === null) return false;
  if (pdfSpace.current?.nodeId === nodeId && reader.current) {
    reader.current = { ...reader.current, page, passage };
    return true;
  }
  if (pdfSpace.current && pdfSpace.current.nodeId !== nodeId) await exitPdf(false);
  // The card draws its pages once the PDF is open and the card has its size: wait for them, briefly.
  for (let i = 0; i < 30 && !pdfSpace.current && !gridOf(nodeId); i++) await new Promise((r) => requestAnimationFrame(r));
  if (!pdfSpace.current && !(await enterPdf(nodeId))) return false;
  return openPage(page, passage);
}

/**
 * How many columns lay out `count` cells of height `aspect` × width in a box
 * `w` × `h` with `gap` between them so each is as big as it can be, and how
 * wide they are then. Past `minWidth` it stops shrinking and the grid scrolls.
 */
export function gridLayout(count: number, aspect: number, w: number, h: number, gap: number, minWidth: number) {
  let best = { cols: 1, cell: 0, scrolls: false };
  if (count < 1 || w <= 0) return best;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const byWidth = (w - gap * (cols - 1)) / cols;
    const byHeight = h > 0 ? (h - gap * (rows - 1)) / rows / aspect : byWidth;
    const cell = Math.min(byWidth, byHeight);
    if (cell > best.cell) best = { cols, cell, scrolls: false };
  }
  if (best.cell >= minWidth) return best;
  // Too small to read as pages: fill the width at the smallest size, and scroll.
  const cols = Math.min(count, Math.max(1, Math.floor((w + gap) / (minWidth + gap))));
  return { cols, cell: (w - gap * (cols - 1)) / cols, scrolls: true };
}
