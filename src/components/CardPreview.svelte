<script lang="ts">
  /** The card a hovered row would make (see preview.svelte.ts), beside its panel on whichever side has room. */
  import NodeBody from './NodeBody.svelte';
  import { dropPreview, preview } from '../lib/canvas/preview.svelte';
  import { linkSize, sizeFor } from '../lib/canvas/insert';
  import { LINK, type CanvasNode } from '../lib/canvas/model';
  import { view } from '../lib/canvas/view.svelte';

  const GAP = 12;
  const EDGE = 8;
  /** Below the top bar. */
  const TOP = 64;

  let vw = $state(window.innerWidth);
  let vh = $state(window.innerHeight);

  const shown = $derived.by(() => {
    const p = preview.current;
    if (!p) return null;
    const c = p.content;
    // Sized live: a link card grows once its page has been read.
    const { w, h } = c.$type === LINK ? linkSize(c.url) : sizeFor('uri' in c ? c.uri : '');
    const right = p.panel.right + GAP;
    const left = p.panel.left - GAP - w;
    // Clear of the side panels (library, outline) as well as the window's edges.
    const minX = view.insetLeft + EDGE;
    const maxX = vw - view.insetRight - EDGE;
    const fits = { right: right + w <= maxX, left: left >= minX };
    const other = p.prefer === 'right' ? 'left' : 'right';
    const side = fits[p.prefer] || !fits[other] ? p.prefer : other;
    const x = Math.max(minX, Math.min(side === 'right' ? right : left, maxX - w));
    const y = Math.max(TOP, Math.min(p.rowTop, vh - h - 16));
    const node: CanvasNode = { id: 'preview', x: 0, y: 0, w, h, content: c };
    return { x, y, w, h, node };
  });
</script>

<svelte:window
  onresize={() => {
    vw = window.innerWidth;
    vh = window.innerHeight;
  }}
  onscrollcapture={dropPreview}
/>

{#if shown}
  <div class="preview" aria-hidden="true" style:left="{shown.x}px" style:top="{shown.y}px" style:width="{shown.w}px" style:height="{shown.h}px">
    {#key shown.node.content}<NodeBody node={shown.node} />{/key}
  </div>
{/if}

<style>
  /* Drawn like a card on the canvas, and not to be pressed. */
  .preview {
    position: fixed;
    z-index: 40;
    overflow: hidden;
    background: var(--paper);
    border: 1px solid rgb(20 24 40 / 0.08);
    border-radius: 12px;
    box-shadow: var(--shadow-lg);
    pointer-events: none;
  }
</style>
