<script lang="ts">
  // Beside a feature that comes with the Supporter plan, so it's known before it's
  // tapped. A link where it stands alone; plain text inside a control of its own.
  interface Props {
    href?: string;
    /** The link's name, where "Supporter" alone doesn't say enough. */
    label?: string;
    onclick?: () => void;
  }

  let { href, label, onclick }: Props = $props();
</script>

{#if href}
  <a class="mark" {href} aria-label={label} {onclick}>Supporter</a>
{:else}
  <span class="mark">Supporter</span>
{/if}

<style>
  .mark {
    padding: 0 0.375rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
    text-decoration: none;
    white-space: nowrap;
  }

  a.mark:hover {
    color: var(--color-primary);
    border-color: var(--color-primary);
  }
</style>
