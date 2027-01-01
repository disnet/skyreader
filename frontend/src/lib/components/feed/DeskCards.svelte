<script lang="ts">
  // The rest of the Desk on either side of the phone reader's page: a card for
  // each piece near it, and an empty place past the last (`useReaderDesk`).
  // Drawn at the page's own size and scaled with it, so a card brought to the
  // middle is just where the page will be. Over the small page's foot is its pin.
  import type { Snippet } from 'svelte';
  import { fade } from 'svelte/transition';
  import Icon from '$lib/components/Icon.svelte';
  import DeskPicker from '$lib/components/feed/DeskPicker.svelte';
  import type { ReaderDeskHook } from '$lib/hooks/useReaderDesk.svelte';
  import type { ReaderStage } from '$lib/hooks/useReaderStage.svelte';
  import { deskProgress } from '$lib/stores/desk.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import type { Leaf } from '$lib/services/deskPageText';
  import type { DeskEntry } from '$lib/utils/desk';
  import { PLACE_ATTR } from '$lib/utils/deskPage';
  import { STAGE_TOP, pageTransform } from '$lib/utils/readerStage';

  let {
    stage,
    desk,
    lifted,
    paged,
    page,
    pinned,
    onpin,
  }: {
    stage: ReaderStage;
    desk: ReaderDeskHook;
    /** The page is lifted when it isn't small, so the cards are drawn that way too. */
    lifted: boolean;
    /** Articles are read in pages. */
    paged: boolean;
    /** A piece's page, drawn as the reader draws it. */
    page: Snippet<[Leaf, DeskEntry]>;
    /** The open piece stays on the Desk. */
    pinned: boolean;
    /** Not for one that can't lie there. */
    onpin?: () => void;
  } = $props();

  // Off to the side there's no telling two from three; the page itself is in the middle.
  let near = $derived(
    desk.row
      .map((entry, i) => ({ entry, at: i - desk.index }))
      .filter(({ entry, at }) => Math.abs(at) <= 2 && (at !== 0 || desk.isOver(entry)))
  );
  let shown = $derived(stage.posed || desk.over !== null);
  let slotAt = $derived(desk.row.length - desk.index);
  // Up in the corner with a list under it, the page is on its own.
  let alone = $derived(Math.max(0, 1 - 3 * stage.q));

  function look(at: number): string {
    const off = Math.min(1, Math.abs(at + stage.x));
    return `transform: ${pageTransform(stage.p, stage.q, 0, at + stage.x)}; opacity: ${alone * (1 - 0.3 * Math.min(1, stage.p) * off)}`;
  }

  const excerpt = (entry: DeskEntry) =>
    entry.progressKeys.map((k) => savesStore.find(k)?.description).find(Boolean);

  // Only while the small page is at rest, so it needn't move with it.
  let canPin = $derived(
    stage.level === 1 &&
      !stage.dragging &&
      !stage.sliding &&
      !stage.archiving &&
      !desk.moving &&
      !desk.picking
  );

  const usable = (at: number) => stage.level === 1 && !desk.moving && Math.abs(at) === 1;

  /** About what the pager takes under a page (PagedView). */
  const PAGER = 64;

  /**
   * Puts the page where it was left: its marked paragraph at `leaf.top`, or in the
   * middle, where the reader opens a saved place. In Pages that's the last paragraph
   * on its page, so it goes at the end of the screen. The reader then goes to where the
   * card has it (SavedReader's `matchCard`), so that's kept on the leaf.
   */
  function placed(node: HTMLElement, leaf: Leaf) {
    const middle = leaf.top === undefined;
    const put = () => {
      const mark = node.querySelector<HTMLElement>(`[${PLACE_ATTR}]`);
      let y = 0;
      for (
        let el: HTMLElement | null = mark;
        el && el !== node;
        el = el.offsetParent as HTMLElement | null
      ) {
        y += el.offsetTop;
      }
      if (middle && mark) {
        const room = node.closest<HTMLElement>('.card')!.offsetHeight - mark.offsetHeight;
        const top = paged ? room - PAGER : room / 2;
        leaf.top = leaf.fromTop && (leaf.first === 0 || top >= y) ? undefined : top;
      }
      const sheet = node.firstElementChild as HTMLElement;
      sheet.style.transform = `translateY(${mark && leaf.top !== undefined ? leaf.top - y : 0}px)`;
    };
    put();
    // Again as pictures come in.
    const sizes = new ResizeObserver(put);
    sizes.observe(node.firstElementChild!);
    return { destroy: () => sizes.disconnect() };
  }

  function flight(node: HTMLElement, from: DOMRect) {
    const W = window.innerWidth;
    const x = Math.min(from.left, W - 90);
    const y = Math.max(20, from.top - 60);
    const edge = window.innerHeight * 0.4;
    const flying = node.animate(
      [
        { transform: `translate(${from.left}px, ${y}px) scale(0.3)`, opacity: 0 },
        { transform: `translate(${x}px, ${y}px)`, opacity: 1, offset: 0.3 },
        { transform: `translate(${W - 30}px, ${edge}px)`, opacity: 1, offset: 0.8 },
        { transform: `translate(${W + 10}px, ${edge}px)`, opacity: 1 },
      ],
      { duration: 900, easing: 'ease-in-out' }
    );
    flying.onfinish = desk.landed;
    return { destroy: () => flying.cancel() };
  }
</script>

{#if shown && desk.enabled}
  <div
    class="desk-cards"
    class:still={stage.dragging}
    style:--k={lifted ? Math.max(0, 1 - stage.p) : 0}
    style:--round={lifted ? 1 : Math.min(1, stage.p)}
    style:--stage-top={STAGE_TOP}
  >
    {#each near as { entry, at } (entry.key)}
      {@const progress = deskProgress(entry)}
      {@const leaf = desk.leafOf(entry.key)}
      {@const off = Math.min(1, Math.abs(at + stage.x))}
      <button
        type="button"
        class="card"
        style={look(at)}
        style:--tilt={entry.loose ? `${-2 * off * Math.min(1, stage.p)}deg` : '0deg'}
        inert={!usable(at)}
        aria-label={`Open “${entry.title}”`}
        use:stage.card={true}
        onclick={() => void desk.step(at < 0 ? -1 : 1, true)}
        out:fade={{ duration: at === 0 ? 180 : 0 }}
      >
        <span class="page">
          {#if leaf}
            {#key leaf}
              <span class="leaf" use:placed={leaf} inert>{@render page(leaf, entry)}</span>
            {/key}
          {:else}
            <b>{entry.title}</b>
            <span class="source">{entry.source}</span>
            <span class="text">{excerpt(entry) ?? ''}</span>
          {/if}
          {#if progress}
            <span class="rail"><i style:transform={`scaleX(${progress})`}></i></span>
          {/if}
        </span>
      </button>
    {/each}
    {#if slotAt <= 2}
      <button
        type="button"
        class="card slot"
        style={look(slotAt)}
        style:--reveal={desk.reveal}
        inert={!usable(slotAt) || desk.picking}
        aria-label="Find something to read"
        use:stage.card={true}
        onclick={desk.openPicker}
      >
        <span class="page"></span>
      </button>
    {/if}
    {#if onpin}
      <!-- A finger that starts on it moves the page, as anywhere else on it. -->
      <button
        type="button"
        class="pin"
        class:shown={canPin}
        class:pinned
        inert={!canPin}
        aria-pressed={pinned}
        use:stage.card
        onclick={onpin}
      >
        <Icon name="pin" size={16} />
        {pinned ? 'Pinned' : 'Pin'}
      </button>
    {/if}
  </div>
{/if}

{#if desk.reveal > 0}
  <DeskPicker {stage} {desk} />
{/if}

{#if desk.ghost}
  <div class="ghost" aria-hidden="true" use:flight={desk.ghost.from}>{desk.ghost.title}</div>
{/if}

<style>
  .card {
    position: fixed;
    inset: 0;
    z-index: 100;
    width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--color-text);
    font: inherit;
    text-align: left;
    cursor: pointer;
    touch-action: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform 0.4s cubic-bezier(0.2, 0.8, 0.3, 1),
      opacity 0.4s;
  }

  .card[inert] {
    pointer-events: none;
  }

  .still .card,
  .still .page {
    transition: none;
  }

  /* As the lifted page is drawn (ReaderLift's ring), then filling out as it is
     once it's small. */
  .page {
    position: absolute;
    inset: calc(var(--k) * 14px) calc(var(--k) * 9px)
      calc(var(--k) * (64px + max(10px, env(safe-area-inset-bottom, 0px))));
    display: flex;
    flex-direction: column;
    overflow: hidden;
    --pad: calc(4.75rem + env(safe-area-inset-top, 0px));
    /* The text's own margins, wherever the lifted page's edge is. */
    padding: calc(var(--pad) - var(--k) * 14px) calc(1rem - var(--k) * 9px) 0;
    border-radius: calc(var(--round) * 28px);
    background: var(--color-bg);
    box-shadow: 0 6px 26px rgba(0, 0, 0, 0.22);
    /* A loose one, to the side: straight by the time it's the page. */
    rotate: var(--tilt, 0deg);
    transition:
      rotate 0.4s cubic-bezier(0.2, 0.8, 0.3, 1),
      inset 0.4s cubic-bezier(0.2, 0.8, 0.3, 1),
      border-radius 0.4s cubic-bezier(0.2, 0.8, 0.3, 1);
  }

  b {
    display: -webkit-box;
    flex: none;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 6;
    line-clamp: 6;
    font-size: 1.375rem;
    line-height: var(--leading-tight);
  }

  .source {
    flex: none;
    margin: 0.75rem 0 2rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .text {
    flex: none;
    font-family: var(--article-font, Georgia, 'Times New Roman', serif);
    font-size: var(--article-font-size, 1.0625rem);
    line-height: 1.8;
  }

  /* The whole screen, as the page is, wherever the lifted page's edge is. */
  .leaf {
    position: absolute;
    top: calc(var(--k) * -14px);
    left: calc(var(--k) * -9px);
    width: 100vw;
  }

  .rail {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    height: 3px;
    background: var(--color-border);
  }

  .rail i {
    display: block;
    height: 100%;
    background: var(--color-primary);
    transform-origin: left;
  }

  .slot .page {
    border: 3px dashed color-mix(in srgb, var(--ground-dim) 45%, transparent);
    background: none;
    box-shadow: none;
    opacity: calc(1 - var(--reveal));
  }

  .card:focus-visible {
    outline: 6px solid var(--color-primary);
    outline-offset: 6px;
    border-radius: 28px;
  }

  /* In the corner of the small page, as `pageTransform` places it at 1. */
  .pin {
    position: fixed;
    right: calc(23% + 8px);
    bottom: calc(33.5% + 10px);
    z-index: 100;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 22px;
    background: var(--ground-float);
    box-shadow: var(--shadow-ground);
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    cursor: pointer;
    touch-action: none;
    visibility: hidden;
    opacity: 0;
    -webkit-tap-highlight-color: transparent;
  }

  .pin.shown {
    visibility: visible;
    opacity: 1;
    /* Once the page has got there. */
    transition:
      opacity 0.2s 0.25s,
      visibility 0s 0.25s;
  }

  .pin.pinned :global(svg) {
    fill: currentColor;
  }

  .pin:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .ghost {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 100;
    width: 66px;
    height: 124px;
    overflow: hidden;
    padding: 13px 8px;
    border-radius: 9px;
    background: var(--ground-card);
    box-shadow: 0 6px 22px rgba(0, 0, 0, 0.3);
    color: var(--color-text);
    font-size: 0.625rem;
    font-weight: var(--weight-bold, 700);
    line-height: 1.2;
    pointer-events: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .card,
    .page {
      transition: none;
    }
  }
</style>
