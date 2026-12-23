<script lang="ts">
  import Icon from './Icon.svelte';
  import type { CanvasNode } from '../lib/canvas/model';
  import { canRedo, canUndo, redo, undo } from '../lib/canvas/history.svelte';
  import { board } from '../lib/canvas/store.svelte';
  import { fitTo, flyTo, view, zoomBy } from '../lib/canvas/view.svelte';
  import { pdfSpace, spaceFit } from '../lib/pdf/pdf.svelte';
  import { ui } from '../lib/ui.svelte';
  import { dismissNotice, notice } from '../lib/notice.svelte';

  // Clicking these shouldn't take focus from the canvas, whose keys act on the selection.
  function keepFocus(e: MouseEvent) {
    e.preventDefault();
  }

  function fit() {
    if (pdfSpace.current) return void flyTo(spaceFit(pdfSpace.current));
    fitTo($state.snapshot(board.canvas?.nodes ?? []) as CanvasNode[], { animate: true });
  }

  function actualSize() {
    const cx = view.insetLeft + (view.width - view.insetLeft - view.insetRight) / 2;
    const cy = view.height / 2;
    const wx = (cx - view.x) / view.zoom;
    const wy = (cy - view.y) / view.zoom;
    flyTo({ zoom: 1, x: cx - wx, y: cy - wy }, 160);
  }
</script>

<!-- Adding things is a click on empty canvas (the insert menu); links typed, pasted or dropped there report here. -->
{#if !pdfSpace.current && (ui.linksPending > 0 || ui.linkError)}
  <!-- Centred on the open canvas, clear of the library and outline panels. -->
  <div class="island link-status" style:left="calc(50% + {(view.insetLeft - view.insetRight) / 2}px)" class:bad={!!ui.linkError && ui.linksPending === 0} role="status">
    {ui.linksPending > 0 ? 'Adding link…' : `Couldn’t add it: ${ui.linkError}`}
  </div>
{/if}

{#if !pdfSpace.current && notice.current && !(ui.linksPending > 0 || ui.linkError)}
  <div class="island link-status notice" style:left="calc(50% + {(view.insetLeft - view.insetRight) / 2}px)" role="status" onpointerdown={(e) => e.stopPropagation()}>
    <span class="text">{notice.current?.text}</span>
    {#if notice.current?.action}
      <button
        class="notice-act"
        onclick={() => {
          const act = notice.current?.action;
          dismissNotice();
          act?.run();
        }}>{notice.current.action.label}</button
      >
    {/if}
  </div>
{/if}

<!-- History and view. Zooming in and out is pinch, ⌘/Ctrl-scroll or + and −. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="island view-bar" class:under-panel={ui.libraryOpen || ui.outlineOpen} role="toolbar" tabindex="-1" aria-label="History and view" onpointerdown={(e) => e.stopPropagation()} onmousedown={keepFocus}>
  {#if !pdfSpace.current}
    <button class="icon-btn" onclick={undo} disabled={!canUndo()} aria-label="Undo" title="Undo (⌘Z)"><Icon name="undo" size={16} /></button>
    <button class="icon-btn" onclick={redo} disabled={!canRedo()} aria-label="Redo" title="Redo (⇧⌘Z)"><Icon name="redo" size={16} /></button>
    <span class="sep"></span>
  {/if}
  <!-- Touch screens have no ⌘-scroll or keys to zoom with. -->
  <button class="icon-btn touch-only" onclick={() => zoomBy(1 / 1.25)} aria-label="Zoom out" title="Zoom out (−)"><Icon name="minus" size={16} /></button>
  <button class="icon-btn touch-only" onclick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in (+)"><Icon name="plus" size={16} /></button>
  <button class="icon-btn" onclick={fit} aria-label="Fit to screen" title="Fit to screen (⇧1)"><Icon name="fit" size={16} /></button>
  <button class="icon-btn pct" onclick={actualSize} title="Zoom: click for 100% (zoom with pinch, ⌘-scroll, + and −)">{Math.round(view.zoom * 100)}%</button>
</div>

<style>
  .view-bar {
    position: absolute;
    right: 12px;
    bottom: 16px;
    display: flex;
    align-items: center;
    gap: 1px;
    padding: 4px;
    z-index: 20;
  }
  .view-bar .icon-btn {
    min-width: 30px;
    height: 30px;
    padding: 0 6px;
  }
  .pct {
    min-width: 52px !important;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .sep {
    width: 1px;
    height: 18px;
    background: var(--line);
    margin: 0 3px;
  }
  .link-status {
    position: absolute;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%);
    z-index: 21;
    border-radius: 12px;
    max-width: calc(100vw - 220px);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .link-status {
    padding: 8px 14px;
    font-size: 13px;
    color: var(--ink-soft);
    white-space: nowrap;
  }
  .notice {
    display: flex;
    align-items: center;
    gap: 12px;
    padding-right: 8px;
  }
  .notice .text {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .notice-act {
    border: 0;
    background: none;
    padding: 2px 6px;
    font: inherit;
    font-weight: 600;
    color: var(--accent);
    cursor: pointer;
    border-radius: 6px;
  }
  .notice-act:hover {
    background: var(--hover);
  }
  .link-status.bad {
    color: var(--danger);
  }
  @media (pointer: coarse) {
    .view-bar .icon-btn {
      min-width: 40px;
      height: 40px;
    }
  }
  @media (max-width: 720px) {
    .view-bar .pct {
      display: none;
    }
    /* The library or outline fills a small screen, and this would sit on its last rows. */
    .view-bar.under-panel {
      display: none;
    }
  }
</style>
