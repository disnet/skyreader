<script lang="ts">
  // A list of piles (Pile.svelte), side by side.
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';

  let { children, ...rest }: HTMLAttributes<HTMLUListElement> & { children: Snippet } = $props();
</script>

<ul class="piles" {...rest}>
  {@render children()}
</ul>

<style>
  .piles {
    --pile-height: 12.25rem;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(13.5rem, 1fr));
    gap: 2rem 1.75rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  /* Two side by side on a phone. */
  @media (--shell-mobile) {
    .piles {
      --pile-height: 8.5rem;
      grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
      gap: 1.5rem 0.875rem;
    }
  }

  .piles > :global(li) {
    position: relative;
    min-width: 0;
  }
</style>
