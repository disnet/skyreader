<script lang="ts">
  // Fills an empty field from the clipboard, for a thumb: a long press on the field
  // does the same, and a keyboard has a key for it.
  let { onpaste }: { onpaste: (text: string) => void } = $props();

  const able =
    !!navigator.clipboard?.readText && matchMedia('(hover: none) and (pointer: coarse)').matches;

  async function paste() {
    // Refused, or nothing in it: the field is still there to paste into.
    const text = await navigator.clipboard.readText().catch(() => '');
    if (text.trim()) onpaste(text.trim());
  }
</script>

{#if able}
  <button type="button" onclick={paste}>Paste</button>
{/if}

<style>
  button {
    flex: none;
    min-height: 2.25rem;
    padding: 0 0.625rem;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--color-primary);
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }
</style>
