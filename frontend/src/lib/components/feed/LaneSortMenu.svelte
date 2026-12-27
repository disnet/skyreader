<script lang="ts">
  // The order one of Home's lanes is in. Blue once it isn't the lane's own, so a
  // lane that looks out of order says why.
  import Icon from '$lib/components/Icon.svelte';
  import { LANE_SORT_LABEL, type LaneSort } from '$lib/utils/laneSort';

  interface Props {
    /** The lane's title, for a screen reader: Home has several of these. */
    lane: string;
    options: readonly LaneSort[];
    value: LaneSort;
    onChange: (sort: LaneSort) => void;
  }

  let { lane, options, value, onChange }: Props = $props();

  let open = $state(false);
  let wrapper = $state<HTMLElement | null>(null);
  let trigger = $state<HTMLButtonElement | null>(null);

  function choose(sort: LaneSort) {
    open = false;
    trigger?.focus();
    if (sort !== value) onChange(sort);
  }

  $effect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!wrapper?.contains(e.target as Node)) open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      open = false;
      trigger?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  });
</script>

<div
  class="lane-sort"
  bind:this={wrapper}
  onfocusout={(e) => {
    // Tabbed out of it. Nothing focused means a click, which closes it itself.
    if (e.relatedTarget && !wrapper?.contains(e.relatedTarget as Node)) open = false;
  }}
>
  <button
    class="trigger"
    class:changed={value !== options[0]}
    bind:this={trigger}
    aria-haspopup="true"
    aria-expanded={open}
    aria-label="Sort {lane}, {LANE_SORT_LABEL[value].toLowerCase()}"
    title="Sort"
    onclick={() => (open = !open)}
  >
    <Icon name="arrow-up-down" size={15} />
  </button>

  {#if open}
    <div class="menu" role="group" aria-label="Sort">
      {#each options as option (option)}
        <button class="item" aria-pressed={value === option} onclick={() => choose(option)}>
          {LANE_SORT_LABEL[option]}
          {#if value === option}<Icon name="check" size={14} />{/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .lane-sort {
    position: relative;
    flex-shrink: 0;
    align-self: center;
    margin-left: auto;
  }

  .trigger {
    position: relative;
    display: flex;
    padding: 0.25rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
    transition: color 0.15s ease;
  }

  /* A finger's worth of target without making the header taller. */
  .trigger::after {
    content: '';
    position: absolute;
    inset: -0.625rem;
  }

  .trigger.changed {
    color: var(--color-primary);
  }

  @media (hover: hover) {
    .trigger:hover {
      color: var(--color-primary);
    }
  }

  .trigger:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 100;
    min-width: 11rem;
    padding: 0.25rem 0;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    background: var(--color-bg);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  }

  .item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    width: 100%;
    padding: 0.5rem 0.875rem;
    border: none;
    background: transparent;
    color: var(--color-text);
    font-size: var(--text-sm);
    text-align: left;
    cursor: pointer;
  }

  .item:hover {
    background: var(--color-bg-secondary);
  }

  .item[aria-pressed='true'] {
    color: var(--color-primary);
  }

  .item:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  @media (prefers-color-scheme: dark) {
    .menu {
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
    }
  }
</style>
