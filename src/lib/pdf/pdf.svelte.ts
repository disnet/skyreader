/**
 * PDFs drawn as pages (Muse/Allume style): a save's PDF shows on its card as a
 * grid of pages. A click on the card flies the camera onto the grid, a click on
 * a page flies onto that page and opens it in a reader you can scroll through.
 *
 * pdf.js is loaded only once a PDF card is on screen, so it stays out of the
 * main bundle.
 */

import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { fillView, flyTo, view, type Camera } from '../canvas/view.svelte';
import { findNode } from '../canvas/store.svelte';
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
    // Big enough to be sharp, never so big a phone runs out of canvas memory.
    const width = Math.min(4096, Math.max(1, Math.round(cssWidth * density)));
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

/** Cards that show a PDF's pages: a click on one (not yet selected) flies onto its grid. */
export const pdfGrids = new SvelteSet<string>();

/** Cards that hold a PDF, with its blob: URL once loaded (for "Open in new tab"). */
export const pdfCards = new SvelteMap<string, string | null>();

/** PDF cards switched to their article text instead of their pages, from the card menu. Not saved. */
export const pdfAsText = new SvelteSet<string>();

/** The page open in the reader, over the canvas. */
export const reader = $state({
  current: null as null | { nodeId: string; url: string; page: number; width: number; passage?: string },
});

/** When the reader last closed: the rest of the pinch that closed it shouldn't then zoom the canvas. */
export let readerClosedAt = 0;

/** Room left around a page the camera flies onto, and above and below the reader's pages, in screen pixels. */
export const READER_MARGIN = 64;
const visibleWidth = () => view.width - view.insetLeft - view.insetRight;

/** A card's grid of pages, as laid out in the card. */
function gridOf(nodeId: string) {
  return document.querySelector<HTMLElement>(`[data-pdf-grid="${CSS.escape(nodeId)}"]`);
}

/** An element on a card, as a box in world coordinates (the card is drawn scaled by the camera). */
export function worldRect(nodeId: string, el: Element) {
  const n = findNode(nodeId);
  const card = el.closest('.node');
  if (!n || !card) return null;
  const c = card.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const s = view.zoom;
  return { x: n.x + (r.left - c.left) / s, y: n.y + (r.top - c.top) / s, w: r.width / s, h: r.height / s };
}

/** The camera that shows a box whole with a margin. */
function around(r: { x: number; y: number; w: number; h: number }, margin: number): Camera {
  const zoom = Math.min((visibleWidth() - margin * 2) / r.w, (view.height - margin * 2) / r.h);
  const m = margin / zoom;
  return fillView({ x: r.x - m, y: r.y - m, w: r.w + m * 2, h: r.h + m * 2 });
}

/** Fly onto a card's grid of pages. */
export function flyToGrid(nodeId: string) {
  const el = gridOf(nodeId);
  const r = el && worldRect(nodeId, el);
  if (r) void flyTo(around(r, 64), 320);
}

/**
 * "Show in article" for a PDF shown as pages: open the reader on the page with
 * the passage, scrolled to it. False when the PDF's text doesn't have it.
 */
export async function revealInPdf(nodeId: string, url: string, passage: string): Promise<boolean> {
  const pdf = await openPdf(url);
  const page = await pageOfPassage(pdf, passage);
  if (page === null) return false;
  const open = reader.current;
  if (open?.nodeId === nodeId) {
    reader.current = { ...open, page, passage };
    return true;
  }
  reader.current = null;
  // The grid draws its pages once the PDF is open and the card has its size: wait for the page, briefly.
  for (let i = 0; i < 30 && !pageCell(nodeId, page); i++) await new Promise((r) => requestAnimationFrame(r));
  return openPage(nodeId, url, page, passage);
}

/** The page cell for page `n` on a card's grid. */
export function pageCell(nodeId: string, n: number) {
  return gridOf(nodeId)?.querySelector<HTMLElement>(`[data-page="${n}"]`) ?? null;
}

let opening = 0;

/** Fly onto page `n` of a card's grid, then open it in the reader at the same size, to scroll on from there. */
export async function openPage(nodeId: string, url: string, n: number, passage?: string): Promise<boolean> {
  if (reader.current) return false;
  const cell = pageCell(nodeId, n);
  const r = cell && worldRect(nodeId, cell);
  if (!r) return false;
  const to = around(r, READER_MARGIN);
  const id = ++opening;
  await flyTo(to, 340);
  // Only if the camera got there: a pan, zoom or another page clicked on the way stops it.
  const arrived = Math.abs(view.zoom - to.zoom) < 1e-6 && Math.abs(view.x - to.x) < 0.5 && Math.abs(view.y - to.y) < 0.5;
  if (id !== opening || !arrived || reader.current) return false;
  reader.current = { nodeId, url, page: n, width: Math.round(r.w * to.zoom), passage };
  return true;
}

/**
 * Close the reader on page `n`: the camera starts on that page of the grid,
 * where the reader showed it, and pulls back to the whole grid.
 */
export async function closeReader(n: number) {
  const open = reader.current;
  if (!open) return;
  const grid = gridOf(open.nodeId);
  const cell = pageCell(open.nodeId, n);
  // A grid too long for its card scrolls; bring the page into its view first. (The grid is
  // position: relative, so offsetTop is measured from it.)
  if (grid && cell && (cell.offsetTop < grid.scrollTop || cell.offsetTop + cell.offsetHeight > grid.scrollTop + grid.clientHeight)) {
    grid.scrollTop = cell.offsetTop - (grid.clientHeight - cell.offsetHeight) / 2;
  }
  const r = cell && worldRect(open.nodeId, cell);
  if (r) await flyTo(around(r, READER_MARGIN), 0);
  reader.current = null;
  readerClosedAt = performance.now();
  void docs.get(open.url)?.then((p) => p.doc.cleanup(), () => {});
  if (r) flyToGrid(open.nodeId);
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
  const cols = Math.max(1, Math.floor((w + gap) / (minWidth + gap)));
  return { cols, cell: (w - gap * (cols - 1)) / cols, scrolls: true };
}
