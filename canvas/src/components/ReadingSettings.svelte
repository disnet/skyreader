<script lang="ts">
  import { ARTICLE_FONTS, ARTICLE_FONT_SIZE_MAX, ARTICLE_FONT_SIZE_MIN, ARTICLE_FONT_SIZE_STEP } from '../../../shared/reader/fonts';
  import { fontStack, reading, setFont, setSize } from '../lib/reading.svelte';

  /** The reading font and size: Skyreader's choices, for every save's text here. */
</script>

<div class="reading-settings" role="group" aria-label="Text">
  <div class="fonts">
    {#each ARTICLE_FONTS as f (f.id)}
      <button
        class="font"
        class:on={reading.font === f.id}
        aria-pressed={reading.font === f.id}
        style:font-family={fontStack(f.id)}
        onclick={() => setFont(f.id)}>{f.label}</button
      >
    {/each}
  </div>
  <div class="size">
    <button
      class="step"
      aria-label="Smaller text"
      disabled={reading.size <= ARTICLE_FONT_SIZE_MIN}
      onclick={() => setSize(reading.size - ARTICLE_FONT_SIZE_STEP)}>A−</button
    >
    <span class="px" aria-live="polite">{reading.size}px</span>
    <button
      class="step big"
      aria-label="Larger text"
      disabled={reading.size >= ARTICLE_FONT_SIZE_MAX}
      onclick={() => setSize(reading.size + ARTICLE_FONT_SIZE_STEP)}>A+</button
    >
  </div>
</div>

<style>
  .reading-settings {
    display: grid;
    gap: 10px;
    padding: 10px;
    width: 232px;
  }
  .fonts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .font,
  .step {
    height: 36px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--paper);
    color: var(--ink);
    font-size: 15px;
    cursor: pointer;
  }
  .font:hover,
  .step:hover:not(:disabled) {
    background: var(--hover);
  }
  .font.on {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .size {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 8px;
  }
  .step {
    font-size: 13px;
  }
  .step.big {
    font-size: 17px;
  }
  .step:disabled {
    color: var(--muted);
    cursor: default;
  }
  .px {
    min-width: 44px;
    text-align: center;
    font-size: 13px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
</style>
