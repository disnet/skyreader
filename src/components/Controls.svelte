<script lang="ts">
  import Icon from './Icon.svelte';
  import type { CanvasNode } from '../lib/canvas/model';
  import { canRedo, canUndo, redo, undo } from '../lib/canvas/history.svelte';
  import { board } from '../lib/canvas/store.svelte';
  import { fitTo, flyTo, view, zoomBy } from '../lib/canvas/view.svelte';
  import { pdfSpace, spaceFit } from '../lib/pdf/pdf.svelte';
  import { addLink, focusCanvas, makeCanvas, makeGroup, newNoteAtCenter, ui } from '../lib/ui.svelte';

  let linkText = $state('');
  let linkInput: HTMLInputElement | undefined = $state();
  let linkForm: HTMLFormElement | undefined = $state();
  let linkButton: HTMLButtonElement | undefined = $state();

  $effect(() => {
    if (ui.addLinkOpen) linkInput?.focus();
  });

  async function submitLink(e: SubmitEvent) {
    e.preventDefault();
    if (!linkText.trim()) return;
    try {
      await addLink(linkText);
      linkText = '';
      ui.addLinkOpen = false;
      focusCanvas();
    } catch {
      // Shown under the box from ui.linkError.
    }
  }

  // The box closes like a popover: Escape from anywhere, or a press anywhere outside it.
  // The Link button toggles it itself. What was typed stays for next time.
  function closeLink() {
    if (!ui.addLinkOpen) return;
    // Focus was in the box: hand the keys back to the canvas. A press elsewhere that
    // takes focus still gets it, since its default runs after this.
    const hadFocus = !!linkForm?.contains(document.activeElement);
    ui.addLinkOpen = false;
    if (hadFocus) focusCanvas();
  }

  function onWindowDown(e: PointerEvent) {
    if (!ui.addLinkOpen) return;
    const t = e.target as Node | null;
    if (t && (linkForm?.contains(t) || linkButton?.contains(t))) return;
    closeLink();
  }

  // Captured, so one Escape closes the box and nothing else (not the selection too).
  function onWindowKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !ui.addLinkOpen || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    closeLink();
  }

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

<svelte:window onpointerdowncapture={onWindowDown} onkeydowncapture={onWindowKey} />

<!-- Inside a PDF there's nothing to add to, and nothing to undo. -->
{#if !pdfSpace.current}
<!-- Making things: what goes on the canvas. Panels and search are in the top bar. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="island dock" role="toolbar" tabindex="-1" aria-label="Add" onpointerdown={(e) => e.stopPropagation()} onmousedown={keepFocus}>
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
  <button
    class="icon-btn"
    bind:this={linkButton}
    class:on={ui.addLinkOpen}
    onclick={() => (ui.addLinkOpen = !ui.addLinkOpen)}
    disabled={!board.canvas}
    aria-expanded={ui.addLinkOpen}
    title="Link: any web page or atproto record (or paste a link onto the canvas)"
  >
    <Icon name="link" />
    <span class="label">Link</span>
  </button>
</div>

{#if ui.addLinkOpen && board.canvas}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <form class="island add-link" bind:this={linkForm} onsubmit={submitLink} onpointerdown={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
    <input
      bind:this={linkInput}
      bind:value={linkText}
      placeholder="example.com, a Bluesky post, or an at:// address"
      aria-label="Link or at:// address"
      inputmode="url"
      autocapitalize="off"
      autocomplete="off"
      spellcheck="false"
      data-1p-ignore
      data-lpignore="true"
      data-bwignore
      data-form-type="other"
    />
    <button type="submit" disabled={ui.linksPending > 0 || !linkText.trim()}>{ui.linksPending > 0 ? 'Adding…' : 'Add'}</button>
    {#if ui.linkError}<p class="link-error">{ui.linkError}</p>{/if}
  </form>
{:else if ui.linksPending > 0 || ui.linkError}
  <div class="island link-status" class:bad={!!ui.linkError && ui.linksPending === 0} role="status">
    {ui.linksPending > 0 ? 'Adding link…' : `Couldn’t add it: ${ui.linkError}`}
  </div>
{/if}
{/if}

<!-- History and view. Zooming in and out is pinch, ⌘/Ctrl-scroll or + and −. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="island view-bar" role="toolbar" tabindex="-1" aria-label="History and view" onpointerdown={(e) => e.stopPropagation()} onmousedown={keepFocus}>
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
  .dock .icon-btn.on {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .add-link,
  .link-status {
    position: absolute;
    left: 50%;
    bottom: 76px;
    transform: translateX(-50%);
    z-index: 21;
    border-radius: 12px;
  }
  .add-link {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 6px;
    width: min(440px, calc(100vw - 24px));
    box-sizing: border-box;
  }
  .add-link input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 14px;
    padding: 7px 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--paper);
    color: var(--ink);
    outline: none;
  }
  .add-link input:focus {
    border-color: var(--accent);
  }
  .add-link button {
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    padding: 0 14px;
    border: 0;
    border-radius: 8px;
    background: var(--accent);
    color: white;
    cursor: pointer;
  }
  .add-link button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .link-error {
    flex-basis: 100%;
    margin: 0 4px 2px;
    font-size: 12px;
    color: var(--danger);
  }
  .link-status {
    padding: 8px 14px;
    font-size: 13px;
    color: var(--ink-soft);
    white-space: nowrap;
  }
  .link-status.bad {
    color: var(--danger);
  }
  @media not (pointer: coarse) {
    .touch-only {
      display: none !important;
    }
  }
  @media (max-width: 720px) {
    .dock .label {
      display: none;
    }
    .view-bar .pct {
      display: none;
    }
  }
</style>
