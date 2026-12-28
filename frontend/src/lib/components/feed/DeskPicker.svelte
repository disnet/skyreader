<script lang="ts">
  // What the empty place on the Desk opens out into: what was saved lately, or a
  // search of everything saved. Choosing one puts it on the Desk and opens it.
  import { fade } from 'svelte/transition';
  import DeskFind from '$lib/components/feed/DeskFind.svelte';
  import type { ReaderDeskHook } from '$lib/hooks/useReaderDesk.svelte';
  import type { ReaderStage } from '$lib/hooks/useReaderStage.svelte';
  import { STAGE_TOP } from '$lib/utils/readerStage';

  let { stage, desk }: { stage: ReaderStage; desk: ReaderDeskHook } = $props();

  let openKeys = $derived(new Set(desk.row[desk.index]?.progressKeys));
  let el = $state<HTMLDivElement>();
  let input = $state<HTMLInputElement>();
  // Focus comes along, but not to the field: that would bring the keyboard up.
  $effect(() => {
    if (desk.picking) el?.focus({ preventScroll: true });
  });

  /** A swipe back to the right closes it; up and down is the list's. */
  function swipe(node: HTMLElement) {
    let g: { x: number; y: number; at: number; live: boolean } | null = null;
    let swiped = false;
    const down = (e: PointerEvent) => {
      swiped = false;
      if (e.isPrimary && desk.picking) {
        g = { x: e.clientX, y: e.clientY, at: e.timeStamp, live: false };
      }
    };
    const move = (e: PointerEvent) => {
      if (!g || !e.isPrimary) return;
      const dx = e.clientX - g.x;
      const dy = Math.abs(e.clientY - g.y);
      if (!g.live) {
        if (Math.abs(dx) < 8 && dy < 8) return;
        if (dx < dy) return void (g = null);
        g.live = swiped = true;
        node.setPointerCapture(e.pointerId);
        input?.blur();
      }
      desk.along?.drag(dx);
    };
    const up = (e: PointerEvent) => {
      const was = g;
      g = null;
      if (!was?.live) return;
      const dx = e.type === 'pointerup' ? e.clientX - was.x : 0;
      desk.along?.drop(dx, dx / Math.max(1, e.timeStamp - was.at));
    };
    const click = (e: MouseEvent) => {
      if (!swiped) return;
      swiped = false;
      e.stopPropagation();
      e.preventDefault();
    };
    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
    node.addEventListener('click', click, true);
  }
</script>

<div
  class="picker"
  class:still={stage.dragging}
  role="dialog"
  aria-label="Find something to read"
  tabindex="-1"
  inert={!desk.picking}
  style:--stage-top={STAGE_TOP}
  style:--reveal={desk.reveal}
  style:--x={stage.x}
  bind:this={el}
  use:swipe
  ontouchstart={(e) => e.stopPropagation()}
  ontouchmove={(e) => e.stopPropagation()}
  transition:fade={{ duration: 200 }}
>
  <DeskFind {openKeys} bind:input onchoose={desk.choose} onclose={desk.closePicker} />
</div>

<style>
  .picker {
    position: fixed;
    top: var(--stage-top);
    right: 14px;
    bottom: calc(26px + env(safe-area-inset-bottom, 0px));
    left: 46px;
    z-index: 100;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-radius: 26px;
    background: var(--ground-card);
    box-shadow: 0 8px 30px rgba(0, 0, 0, 0.24);
    color: var(--color-text);
    opacity: var(--reveal);
    outline: none;
    touch-action: pan-y;
    transform: translateX(calc((1 + var(--x)) * 59%)) scale(calc(0.62 + 0.38 * var(--reveal)));
    transition:
      opacity 0.24s,
      transform 0.4s cubic-bezier(0.2, 0.8, 0.3, 1);
  }

  .still {
    transition: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .picker {
      transition: none;
    }
  }
</style>
