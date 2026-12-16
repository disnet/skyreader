<script lang="ts">
  import type { NodeColor } from '../lib/canvas/model';
  import { listingFor, MAP_PAD, preview } from '../lib/canvas/nested.svelte';
  import { board } from '../lib/canvas/store.svelte';

  // Just a map of what's inside; its name sits above the card (Canvas.svelte), and a double-click goes in.
  let { rkey }: { rkey: string } = $props();

  const entry = $derived(listingFor(rkey));
  const self = $derived(rkey === board.rkey);
  const p = $derived(entry && !self ? preview(rkey) : null);
  const sketch = $derived(p?.state === 'ok' ? p.preview : null);

  const FILL: Record<NodeColor, string> = {
    yellow: '#f5e27a',
    blue: '#a9cdf5',
    green: '#ade3b2',
    pink: '#f5b3cc',
    purple: '#cdb8f3',
    gray: '#d5d9e0',
  };
</script>

<div class="map" title={entry && !self ? 'Double-click to go inside' : undefined}>
  {#if self}
    <span class="note">This canvas</span>
  {:else if !entry}
    <span class="note">{board.listLoaded ? 'This canvas was deleted, or isn’t yours.' : ''}</span>
  {:else if p?.state === 'error'}
    <span class="note err">Couldn’t load it: {p.message}</span>
  {:else if sketch?.bounds}
    {@const b = sketch.bounds}
    {@const pad = Math.max(b.w, b.h) * MAP_PAD}
    <svg viewBox="{b.x - pad} {b.y - pad} {b.w + pad * 2} {b.h + pad * 2}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {#each sketch.boxes as box}
        <rect
          x={box.x}
          y={box.y}
          width={box.w}
          height={box.h}
          rx={Math.min(box.w, box.h) * 0.08}
          class:frame={box.frame}
          style:fill={box.frame ? 'none' : box.color ? FILL[box.color] : undefined}
          vector-effect="non-scaling-stroke"
        />
      {/each}
    </svg>
  {/if}
</div>

<style>
  .map {
    height: 100%;
    box-sizing: border-box;
    padding: 8px;
    /* Lighter than the canvas around it, so the card stands out from it. */
    background-color: color-mix(in srgb, var(--canvas) 30%, white);
    background-image: radial-gradient(circle, color-mix(in srgb, var(--dot) 60%, white) 1px, transparent 1.2px);
    background-size: 12px 12px;
    display: grid;
    place-items: center;
    overflow: hidden;
  }
  svg {
    width: 100%;
    height: 100%;
  }
  rect {
    fill: var(--paper);
    stroke: var(--line-strong);
    stroke-width: 1;
  }
  rect.frame {
    stroke: var(--frame);
    stroke-dasharray: 3 2;
  }
  .note {
    color: var(--muted);
    font-size: 12px;
    padding: 0 10px;
    text-align: center;
  }
  .err {
    color: var(--danger);
  }
</style>
