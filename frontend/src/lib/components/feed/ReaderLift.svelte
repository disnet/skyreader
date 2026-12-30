<script lang="ts" module>
  import type { IconName } from '$lib/components/Icon.svelte';

  /** The one button at the strip's right end: Archive, Mark read or Save. */
  export interface LiftAction {
    label: string;
    icon: IconName;
    /** Its name is written beside the icon on the strip. */
    worded?: boolean;
    active?: boolean;
    disabled?: boolean;
    onclick: () => void;
  }

  /** What the strip leads with: where a saved piece is filed, or the site another is from. */
  export interface LiftPlace {
    label: string;
    icon: IconName;
    /** The site's own icon, in place of `icon`. */
    image?: string;
    /** "6 min left", or how old a site's post is; empty when there's no telling. */
    detail: string;
  }
</script>

<script lang="ts">
  // The phone reader's controls. The page lifts a little off the ground, with a
  // strip under it and Back over it; pulling the strip up takes the page further
  // (`useReaderStage`), and once it's small this also draws its hit area.
  //
  // The lift is only drawn: a ring around the text whose shadow paints the
  // ground. The scroller itself is never moved, resized or clipped for it,
  // because doing that under a moving finger can end the scroll.
  import type { Snippet } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { bottomRail } from '$lib/stores/bottomRail.svelte';
  import { bottomBarInset } from '$lib/stores/bottomBarInset.svelte';
  import { STAGE_TOP, deskStep } from '$lib/utils/readerStage';
  import type { ReaderDeskHook } from '$lib/hooks/useReaderDesk.svelte';
  import type { ReaderStage } from '$lib/hooks/useReaderStage.svelte';

  let {
    stage,
    lifted,
    place,
    highlights,
    onHighlights,
    action,
    onBack,
    onLift,
    progress,
    progressVisible,
    eased = false,
    ticks,
    here,
    tools,
    desk,
  }: {
    stage: ReaderStage;
    lifted: boolean;
    place: LiftPlace;
    highlights: number;
    onHighlights: () => void;
    action?: LiftAction;
    onBack: () => void;
    /** The keyboard, or a screen reader, reached a control that's put away. */
    onLift: () => void;
    /** 0–1 through the piece, along the lifted page's bottom edge. */
    progress: number;
    progressVisible: boolean;
    /** Pages move a page at a time, so the line eases between them. */
    eased?: boolean;
    /** Where the highlights are, 0–1 down the piece. */
    ticks: number[];
    /** The part on screen, 0–1 down the piece. */
    here: { top: number; height: number } | null;
    /** The page is folded down: what's on the strip instead, and it can't be pulled. */
    tools?: Snippet;
    /** The other pieces on either side of the page. */
    desk: ReaderDeskHook;
  } = $props();

  // The pieces nearest the open one, where there are more than the strip has room for.
  const DOTS = 9;
  let firstDot = $derived(Math.max(0, Math.min(desk.index - 4, desk.row.length - DOTS)));

  // How lifted the page looks; stepping back takes over from it.
  let k = $derived(lifted ? 1 - Math.min(1, Math.max(0, stage.p)) : 0);
  let stripShown = $derived(lifted && (!stage.posed || stage.sliding));

  // Nothing else should show the refresh indicator while an article is open.
  $effect(() => bottomRail.claim());
  let stripHeight = $state(0);
  $effect(() => {
    if (!stripShown || stripHeight === 0) return;
    return bottomBarInset.claim(stripHeight);
  });

  let brokenImage = $state<string>();

  let openEl = $state<HTMLButtonElement>();
  // Back from the ground by keyboard: focus was on something that's gone.
  let wasPosed = false;
  $effect(() => {
    if (wasPosed && !stage.posed && lifted && document.activeElement === document.body) {
      openEl?.focus({ preventScroll: true });
    }
    wasPosed = stage.posed;
  });
</script>

<div
  class="ring"
  class:still={stage.dragging}
  style:--k={k}
  style:transform={stage.x ? `translateX(${stage.x * 100 * deskStep(stage.p)}%)` : undefined}
  style:visibility={lifted || stage.posed ? undefined : 'hidden'}
>
  {#if progressVisible}
    <div class="ring-rail">
      <div class:eased style:transform={`scaleX(${progress})`}></div>
    </div>
  {/if}
</div>

<!-- Its touches are its own: under them is the list's pull to refresh. -->
<div
  class="lift-top"
  class:shown={stripShown}
  inert={stage.posed || desk.moving}
  onfocusin={onLift}
  ontouchstart={(e) => e.stopPropagation()}
  ontouchmove={(e) => e.stopPropagation()}
>
  <button type="button" class="lift-back" onclick={onBack} aria-label="Back">
    <Icon name="chevron-left" size={20} />
    <span aria-hidden="true">Back</span>
  </button>
</div>

{#if tools}
  <div
    class="strip"
    class:shown={stripShown}
    bind:clientHeight={stripHeight}
    ontouchstart={(e) => e.stopPropagation()}
    ontouchmove={(e) => e.stopPropagation()}
  >
    {@render tools()}
  </div>
{:else}
  <div
    class="strip"
    class:shown={stripShown}
    inert={(stage.posed && !stage.dragging) || desk.moving}
    onfocusin={onLift}
    use:stage.strip
    bind:clientHeight={stripHeight}
  >
    <button
      type="button"
      class="strip-open"
      aria-label={`${place.label}. Actions for this piece`}
      bind:this={openEl}
      onclick={() => stage.settle(1)}
    >
      {#if place.image && place.image !== brokenImage}
        <img src={place.image} alt="" onerror={() => (brokenImage = place.image)} />
      {:else}
        <Icon name={place.icon} size={20} />
      {/if}
      <span class="strip-label">{place.label}</span>
      {#if place.detail}<span class="strip-detail">{place.detail}</span>{/if}
    </button>
    {#if highlights > 0}
      <button
        type="button"
        class="strip-btn"
        aria-label={`${highlights} ${highlights === 1 ? 'highlight' : 'highlights'}`}
        onclick={onHighlights}
      >
        <Icon name="highlighter" size={20} />
        <span aria-hidden="true">{highlights}</span>
      </button>
    {/if}
    {#if action}
      <button
        type="button"
        class="strip-btn"
        class:active={action.active}
        disabled={action.disabled}
        aria-label={action.label}
        onclick={action.onclick}
      >
        <Icon name={action.icon} size={22} />
        {#if action.worded}<span>{action.label}</span>{/if}
      </button>
    {/if}
    {#if desk.enabled && desk.row.length > 1}
      <span class="dots" aria-hidden="true">
        {#each desk.row.slice(firstDot, firstDot + DOTS) as entry (entry.key)}
          <i class:at={entry === desk.row[desk.index]}></i>
        {/each}
      </span>
    {/if}
  </div>
{/if}

{#if stage.posed}
  <button
    type="button"
    class="card"
    class:still={stage.dragging}
    class:flying={stage.flying}
    aria-label={desk.picking ? 'Back to this piece' : 'Keep reading'}
    inert={stage.level === 0 || desk.moving}
    style:--stage-top={STAGE_TOP}
    style:transform={stage.transform}
    use:stage.card
    onclick={() => (desk.picking ? desk.closePicker() : stage.settle(0))}
  >
    <!-- Drawn at the page's own size, so they shrink with it. -->
    <span class="marks" style:opacity={stage.p} aria-hidden="true">
      {#if here}
        <i class="here" style:top={`${here.top * 100}%`} style:height={`${here.height * 100}%`}></i>
      {/if}
      {#each ticks as at, i (i)}<i class="tick" style:top={`${at * 100}%`}></i>{/each}
    </span>
  </button>
{/if}

<style>
  .ring,
  .lift-top,
  .strip,
  .card {
    position: fixed;
    z-index: 100;
    --strip: calc(64px + max(10px, env(safe-area-inset-bottom, 0px)));
    --ease: cubic-bezier(0.2, 0.8, 0.3, 1);
  }

  .ring {
    inset: calc(var(--k) * 14px) calc(var(--k) * 9px) calc(var(--k) * var(--strip));
    overflow: hidden;
    border-radius: calc(28px * var(--k));
    box-shadow:
      0 6px 26px rgba(0, 0, 0, calc(0.22 * var(--k))),
      0 0 0 calc(var(--k) * 160px) var(--ground);
    pointer-events: none;
    transition:
      inset 0.34s var(--ease),
      border-radius 0.34s var(--ease),
      box-shadow 0.34s var(--ease),
      transform 0.4s var(--ease),
      visibility 0.34s;
  }

  .ring-rail {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    height: 3px;
    background: var(--color-border);
    opacity: var(--k);
  }

  .ring-rail > div {
    height: 100%;
    background: var(--color-primary);
    transform-origin: left;
  }

  .ring-rail > .eased {
    transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .lift-top,
  .strip {
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s ease;
  }

  .shown {
    opacity: 1;
    pointer-events: auto;
  }

  .lift-top {
    top: calc(max(26px, env(safe-area-inset-top, 0px) + 6px));
    left: 20px;
  }

  .lift-back {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 44px;
    padding: 0 16px 0 10px;
    border: 0;
    border-radius: 22px;
    background: color-mix(in srgb, var(--ground-card) 94%, transparent);
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.14);
    color: var(--color-text);
    font: inherit;
    font-weight: var(--weight-semibold);
    cursor: pointer;
  }

  .strip {
    right: 0;
    bottom: 0;
    left: 0;
    display: flex;
    align-items: center;
    height: var(--strip);
    padding: 4px 14px max(10px, env(safe-area-inset-bottom, 0px)) 18px;
    color: var(--color-text);
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }

  .strip button {
    border: 0;
    border-radius: 12px;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .strip-open {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 10px;
    min-width: 0;
    height: 56px;
    padding: 0;
    text-align: left;
  }

  .strip-label {
    overflow: hidden;
    font-weight: var(--weight-semibold);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .strip-open img {
    flex: none;
    width: 20px;
    height: 20px;
    border-radius: 4px;
  }

  .strip-detail {
    flex: none;
    color: var(--ground-dim);
  }

  .strip-btn {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 48px;
    height: 48px;
    padding: 0 8px;
  }

  .strip-btn.active {
    color: var(--color-primary);
  }

  .strip-btn > span {
    font-weight: var(--weight-semibold);
    font-variant-numeric: tabular-nums;
  }

  .dots {
    position: absolute;
    right: 0;
    bottom: max(4px, env(safe-area-inset-bottom, 0px) - 6px);
    left: 0;
    display: flex;
    justify-content: center;
    gap: 6px;
    pointer-events: none;
  }

  .dots i {
    width: 6px;
    height: 6px;
    border-radius: 3px;
    background: var(--ground-dim);
    opacity: 0.4;
  }

  .dots .at {
    opacity: 1;
  }

  .card {
    inset: 0;
    width: 100%;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
    touch-action: none;
    transition: transform 0.4s var(--ease);
  }

  .card:focus-visible {
    outline: 6px solid var(--color-primary);
    outline-offset: 6px;
    border-radius: 28px;
  }

  .card.flying {
    transition: transform 0.31s ease-in;
  }

  .still {
    transition: none !important;
  }

  .marks {
    transition: opacity 0.4s;
  }

  .marks i {
    position: absolute;
    right: 0;
    border-radius: 4px 0 0 4px;
  }

  .tick {
    width: 11px;
    height: 8px;
    background: var(--ink-note);
  }

  .here {
    width: 5px;
    background: var(--ground-dim);
    opacity: 0.5;
  }

  .strip button:focus-visible,
  .lift-back:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    .ring,
    .ring-rail > .eased,
    .lift-top,
    .strip,
    .card,
    .card.flying,
    .marks {
      transition: none;
    }
  }
</style>
