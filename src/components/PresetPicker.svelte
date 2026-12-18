<script lang="ts">
  import { CARD_PRESETS, type CanvasNode, type CardPreset } from '../lib/canvas/model';
  import { applyPreset, sharedPreset } from '../lib/canvas/presets.svelte';

  /** Small, medium and large for these cards (ones presets apply to). */
  let { cards, onpick }: { cards: CanvasNode[]; onpick?: () => void } = $props();

  const current = $derived(sharedPreset(cards));
  const TITLE: Record<CardPreset, string> = {
    small: 'Small: just the title',
    medium: 'Medium: title and summary',
    large: 'Large: everything, pictures included',
  };
</script>

<div class="presets" role="group" aria-label="Card size">
  {#each CARD_PRESETS as p (p)}
    <button
      class="preset"
      class:on={current === p}
      title={TITLE[p]}
      aria-label={TITLE[p]}
      aria-pressed={current === p}
      onclick={() => {
        applyPreset(
          cards.map((n) => n.id),
          p,
        );
        onpick?.();
      }}
    >
      <!-- A card at that size: a title bar, then summary lines, then a picture over them. -->
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        {#if p === 'small'}
          <rect x="1.5" y="6" width="15" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
          <rect x="3.5" y="8.3" width="2" height="1.6" rx="0.4" fill="currentColor" />
          <rect x="7" y="8.3" width="7" height="1.6" rx="0.6" fill="currentColor" />
        {:else if p === 'medium'}
          <rect x="1.5" y="3.5" width="15" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
          <rect x="3.5" y="6" width="9" height="1.6" rx="0.6" fill="currentColor" />
          <rect x="3.5" y="9" width="11" height="1.1" rx="0.5" fill="currentColor" opacity="0.55" />
          <rect x="3.5" y="11.4" width="8" height="1.1" rx="0.5" fill="currentColor" opacity="0.55" />
        {:else}
          <rect x="1.5" y="1.5" width="15" height="15" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
          <rect x="1.5" y="1.5" width="15" height="6" rx="1.5" fill="currentColor" opacity="0.35" />
          <rect x="3.5" y="9.5" width="9" height="1.6" rx="0.6" fill="currentColor" />
          <rect x="3.5" y="12.5" width="11" height="1.1" rx="0.5" fill="currentColor" opacity="0.55" />
        {/if}
      </svg>
    </button>
  {/each}
</div>

<style>
  .presets {
    display: flex;
    gap: 1px;
    padding: 2px;
    border-radius: 8px;
    background: var(--hover);
  }
  .preset {
    display: grid;
    place-items: center;
    width: 28px;
    height: 26px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .preset:hover {
    color: var(--ink);
  }
  .preset.on {
    background: var(--paper);
    color: var(--ink);
    box-shadow: var(--shadow-sm);
  }
</style>
