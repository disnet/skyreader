<script lang="ts" generics="T extends string">
  // How a place is shown, one of a few ways: a small copy of the bar of places.
  import Icon, { type IconName } from '$lib/components/Icon.svelte';

  interface Props {
    /** What a screen reader calls the group. */
    label: string;
    options: { value: T; name: string; icon: IconName; text?: string }[];
    value: T;
    onchange: (value: T) => void;
  }

  let { label, options, value, onchange }: Props = $props();
</script>

<div class="view-switch" role="group" aria-label={label}>
  {#each options as option (option.value)}
    <button
      aria-label={option.name}
      aria-pressed={option.value === value}
      title={option.name}
      onclick={() => onchange(option.value)}
    >
      <Icon name={option.icon} size={16} />
      {#if option.text}<span>{option.text}</span>{/if}
    </button>
  {/each}
</div>

<style>
  .view-switch {
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--ground-dim) 14%, transparent);
  }

  button {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.375rem 0.75rem;
    border: none;
    border-radius: 999px;
    background: none;
    color: var(--ground-dim);
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    line-height: 1.25;
    cursor: pointer;
    transition:
      background-color 0.15s,
      color 0.15s;
  }

  button:hover {
    color: var(--color-text);
  }

  button[aria-pressed='true'] {
    background: var(--ground-card);
    color: var(--color-text);
    box-shadow: 0 1px 2px rgba(15, 31, 46, 0.14);
  }

  /* In the dark a card is near the track's own tone. */
  @media (prefers-color-scheme: dark) {
    button[aria-pressed='true'] {
      background: color-mix(in srgb, var(--ground-dim) 32%, var(--ground));
    }
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  /* Icons alone, where words would crowd the name. */
  @container page-title (max-width: 44rem) {
    span {
      display: none;
    }
  }
</style>
