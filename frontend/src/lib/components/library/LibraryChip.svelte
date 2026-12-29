<script lang="ts">
  // Whether a piece on the Shelf is still in the Queue, or done.
  interface Props {
    label: string;
    title?: string;
  }

  let { label, title }: Props = $props();
</script>

<span class="library-chip" {title}>{label}</span>

<style>
  .library-chip {
    display: inline-flex;
    align-items: center;
    align-self: center;
    flex-shrink: 0;
    padding: 0 0.4375rem;
    border-radius: 999px;
    background: var(--color-bg-secondary);
    font-size: var(--text-2xs);
    font-weight: var(--weight-medium);
    line-height: 1.6;
    color: var(--color-text-secondary);
    white-space: nowrap;
  }
</style>
