<script lang="ts">
  // The welcome tour's card on Home: the first thing there until the reader
  // dismisses it, which hides it like any other section (Customize or Home's
  // "Show more" bring it back).
  import Icon from '$lib/components/Icon.svelte';

  interface Props {
    /** Opens the welcome piece in the reader. */
    onOpen: () => void;
    /** Hides the card from Home. Absent where it's only a preview (Show more). */
    onDismiss?: () => void;
  }

  let { onOpen, onDismiss }: Props = $props();
</script>

<div class="welcome">
  <button
    type="button"
    class="welcome-open"
    data-step=""
    aria-describedby="home-welcome-sub"
    onclick={onOpen}
  >
    <span class="welcome-icon"><Icon name="book-open" size={20} /></span>
    <span class="welcome-text">
      <span class="welcome-title">New here? Start with a two-minute tour</span>
      <span class="welcome-sub" id="home-welcome-sub"
        >What Skyreader does, and a few good articles to try saving.</span
      >
    </span>
    <Icon name="chevron-right" size={18} />
  </button>
  {#if onDismiss}
    <button
      type="button"
      class="welcome-dismiss"
      onclick={onDismiss}
      aria-label="Dismiss the welcome tour"
      title="Dismiss. Arrange Home brings it back."
    >
      <Icon name="x" size={16} />
    </button>
  {/if}
</div>

<style>
  /* A flat hairline card, the one blue on its title. The whole row opens the
     tour; the × sits beside it as its own button. */
  .welcome {
    display: flex;
    align-items: stretch;
    max-width: 36rem;
    margin: 0.75rem 0.25rem 1.25rem;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 8px;
    overflow: hidden;
  }

  .welcome-open,
  .welcome-dismiss {
    font: inherit;
    color: var(--color-text-secondary);
    background: none;
    border: none;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }

  .welcome-open {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.875rem;
    min-width: 0;
    padding: 0.875rem 1rem;
    text-align: left;
  }

  .welcome-dismiss {
    display: inline-flex;
    flex: none;
    align-items: center;
    padding: 0 0.875rem;
  }

  @media (hover: hover) {
    .welcome-open:hover,
    .welcome-dismiss:hover {
      background: var(--color-bg-secondary);
    }
  }

  .welcome-open:focus-visible,
  .welcome-dismiss:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .welcome-icon {
    display: inline-flex;
    flex: none;
    color: var(--color-primary);
  }

  .welcome-text {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.125rem;
    min-width: 0;
  }

  .welcome-title {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    color: var(--color-primary);
  }

  .welcome-sub {
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
  }

  @media (prefers-reduced-motion: reduce) {
    .welcome-open,
    .welcome-dismiss {
      transition: none;
    }
  }
</style>
