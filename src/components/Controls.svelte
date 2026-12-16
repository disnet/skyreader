<script lang="ts">
  import Icon from './Icon.svelte';
  import type { CanvasNode } from '../lib/canvas/model';
  import { canRedo, canUndo, redo, undo } from '../lib/canvas/history.svelte';
  import { board } from '../lib/canvas/store.svelte';
  import { fitTo, flyTo, view, zoomBy } from '../lib/canvas/view.svelte';
  import { makeCanvas, makeGroup, newNoteAtCenter, setLibraryOpen, setOutlineOpen, ui } from '../lib/ui.svelte';

  // Clicking these shouldn't take focus from the canvas, whose keys act on the selection.
  function keepFocus(e: MouseEvent) {
    e.preventDefault();
  }

  function fit() {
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

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="island dock" role="toolbar" tabindex="-1" aria-label="Tools" onpointerdown={(e) => e.stopPropagation()} onmousedown={keepFocus}>
  <button class="icon-btn" class:on={ui.libraryOpen} onclick={() => setLibraryOpen(!ui.libraryOpen)} title="Library (L)">
    <Icon name="library" />
    <span class="label">Library</span>
  </button>
  <button class="icon-btn" onclick={newNoteAtCenter} disabled={!board.canvas} title="New note (N, or double-click the canvas)">
    <Icon name="note" />
    <span class="label">Note</span>
  </button>
  <button class="icon-btn" onclick={makeGroup} disabled={!board.canvas} title="Group (G): around the selection, or an empty one">
    <Icon name="group" />
    <span class="label">Group</span>
  </button>
  <button class="icon-btn" onclick={makeCanvas} disabled={!board.canvas} title="Canvas: move the selection into a new canvas inside this one, or start an empty one">
    <Icon name="canvas" />
    <span class="label">Canvas</span>
  </button>
  <button class="icon-btn" class:on={ui.outlineOpen} onclick={() => setOutlineOpen(!ui.outlineOpen)} disabled={!board.canvas} title="Outline (O): the canvas as a list">
    <Icon name="outline" />
    <span class="label">Outline</span>
  </button>
  <button class="icon-btn" onclick={() => (ui.searchOpen = true)} title="Search (/ or ⌘K)">
    <Icon name="search" />
    <span class="label">Search</span>
  </button>
</div>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="island zoom" role="toolbar" tabindex="-1" aria-label="Zoom" onpointerdown={(e) => e.stopPropagation()} onmousedown={keepFocus}>
  <button class="icon-btn" onclick={undo} disabled={!canUndo()} aria-label="Undo" title="Undo (⌘Z)"><Icon name="undo" size={16} /></button>
  <button class="icon-btn" onclick={redo} disabled={!canRedo()} aria-label="Redo" title="Redo (⇧⌘Z)"><Icon name="redo" size={16} /></button>
  <span class="sep"></span>
  <button class="icon-btn" onclick={() => zoomBy(1 / 1.25)} aria-label="Zoom out" title="Zoom out (−)"><Icon name="minus" size={16} /></button>
  <button class="icon-btn pct" onclick={actualSize} title="Reset to 100%">{Math.round(view.zoom * 100)}%</button>
  <button class="icon-btn" onclick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in (+)"><Icon name="plus" size={16} /></button>
  <span class="sep"></span>
  <button class="icon-btn" onclick={fit} aria-label="Fit to screen" title="Fit to screen (⇧1)"><Icon name="fit" size={16} /></button>
</div>

<style>
  .dock {
    position: absolute;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%);
    display: flex;
    gap: 2px;
    padding: 5px;
    z-index: 20;
    border-radius: 14px;
  }
  .dock .icon-btn {
    height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    font-weight: 500;
  }
  .zoom {
    position: absolute;
    right: 12px;
    bottom: 16px;
    display: flex;
    align-items: center;
    gap: 1px;
    padding: 4px;
    z-index: 20;
  }
  .zoom .icon-btn {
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
  @media (max-width: 720px) {
    .dock .label {
      display: none;
    }
    .zoom .pct {
      display: none;
    }
  }
</style>
