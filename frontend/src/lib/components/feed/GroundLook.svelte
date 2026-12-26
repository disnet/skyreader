<script lang="ts">
  // Appearance on the ground: compact enough to sit under the small page, which
  // shows each change as it's made. The same settings as the desktop Style menu
  // and the reading mode toggle.
  import Icon, { type IconName } from '$lib/components/Icon.svelte';
  import { FONT_OPTIONS } from '$lib/components/feed/StyleOptions.svelte';
  import {
    preferences,
    ARTICLE_FONT_SIZE_MAX,
    ARTICLE_FONT_SIZE_MIN,
    type PageTurnSwipe,
    type ReaderViewMode,
  } from '$lib/stores/preferences.svelte';
  import { COLOR_SCHEME_OPTIONS } from '$lib/utils/colorScheme';

  let {
    mode,
    onmode,
    swipe,
    change,
  }: {
    mode: ReaderViewMode;
    onmode: (mode: ReaderViewMode) => void;
    /** False where there are no pages to turn (an original PDF). */
    swipe: boolean;
    /** Runs a change to the type while keeping the reader's place in the text. */
    change: (apply: () => void) => void;
  } = $props();

  let font = $derived(
    FONT_OPTIONS.some((o) => o.value === preferences.articleFont)
      ? preferences.articleFont
      : 'serif'
  );

  const MODES: { value: ReaderViewMode; label: string }[] = [
    { value: 'scroll', label: 'Scroll' },
    { value: 'paged', label: 'Pages' },
  ];
  const SWIPES: { value: PageTurnSwipe; label: string; icon: IconName }[] = [
    { value: 'horizontal', label: 'Swipe sideways', icon: 'move-horizontal' },
    { value: 'vertical', label: 'Swipe up & down', icon: 'move-vertical' },
  ];

  // A radio group: arrows move the choice, and focus with it.
  function onFontKeydown(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = FONT_OPTIONS.findIndex((o) => o.value === font);
    const next = (at + step + FONT_OPTIONS.length) % FONT_OPTIONS.length;
    change(() => preferences.setArticleFont(FONT_OPTIONS[next].value));
    (e.currentTarget as HTMLElement).querySelectorAll('button')[next]?.focus();
  }
</script>

{#snippet choice<T extends string>(
  name: string,
  options: readonly { value: T; label: string; icon?: IconName }[],
  value: T,
  onpick: (value: T) => void
)}
  <div class="seg" role="group" aria-label={name}>
    {#each options as option (option.value)}
      <button
        type="button"
        aria-pressed={value === option.value}
        aria-label={option.icon ? option.label : undefined}
        onclick={() => onpick(option.value)}
      >
        {#if option.icon}<Icon name={option.icon} size={18} />{:else}{option.label}{/if}
      </button>
    {/each}
  </div>
{/snippet}

<!-- .style-options: the reader's own shortcuts stand aside for keys in here. -->
<div class="look style-options">
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="seg" role="radiogroup" aria-label="Font" onkeydown={onFontKeydown}>
    {#each FONT_OPTIONS as option (option.value)}
      <button
        type="button"
        role="radio"
        aria-checked={font === option.value}
        tabindex={font === option.value ? 0 : -1}
        style:font-family={option.family}
        onclick={() => change(() => preferences.setArticleFont(option.value))}>{option.name}</button
      >
    {/each}
  </div>
  <div class="two">
    <div class="seg" role="group" aria-label="Size">
      <button
        type="button"
        aria-label="Smaller text"
        disabled={preferences.articleFontSize <= ARTICLE_FONT_SIZE_MIN}
        onclick={() => change(preferences.decreaseFontSize)}
      >
        <Icon name="minus" size={16} />
      </button>
      <span aria-live="polite">{preferences.articleFontSize}</span>
      <button
        type="button"
        aria-label="Larger text"
        disabled={preferences.articleFontSize >= ARTICLE_FONT_SIZE_MAX}
        onclick={() => change(preferences.increaseFontSize)}
      >
        <Icon name="plus" size={16} />
      </button>
    </div>
    {@render choice('Reading mode', MODES, mode, onmode)}
  </div>
  <div class="two">
    <div class="scheme">
      {@render choice(
        'Light and dark',
        COLOR_SCHEME_OPTIONS,
        preferences.colorScheme,
        preferences.setColorScheme
      )}
    </div>
    {#if swipe && mode === 'paged'}
      {@render choice(
        'Swipe to turn',
        SWIPES,
        preferences.pageTurnSwipe,
        preferences.setPageTurnSwipe
      )}
    {/if}
  </div>
</div>

<style>
  .look,
  .two {
    display: flex;
    gap: 8px;
  }

  .look {
    flex-direction: column;
  }

  .scheme {
    display: flex;
    flex: 2;
  }

  .seg {
    display: flex;
    flex: 1;
    align-items: center;
    padding: 3px;
    border-radius: 22px;
    background: var(--ground-card);
  }

  .seg button {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
    min-width: 0;
    height: 38px;
    padding: 0;
    border: 0;
    border-radius: 19px;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  /* A short screen (a small phone inside Safari's bars) still fits every row. */
  @container (max-height: 640px) {
    .look,
    .two {
      gap: 6px;
    }

    .seg button {
      height: 32px;
    }
  }

  .seg button:disabled {
    opacity: 0.35;
  }

  .seg button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .seg span {
    min-width: 26px;
    color: var(--ground-dim);
    font-variant-numeric: tabular-nums;
    text-align: center;
  }

  .seg :is([aria-pressed='true'], [aria-checked='true']) {
    background: var(--color-primary);
    color: var(--ground-on-primary);
    font-weight: var(--weight-semibold);
  }
</style>
