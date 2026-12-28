<script lang="ts">
  // The other pieces on the Desk, standing either side of the page being read (the
  // new desktop design): a spine each, as many as there's room for. The rest are in
  // the page's own Desk list. They're moved by `rowMotion`.
  import type { DeskEntry } from '$lib/utils/desk';

  interface Props {
    /** Each with where it stands, px from the window's left. */
    spines: { piece: DeskEntry; left: number }[];
    onopen: (key: string) => void;
  }

  let { spines, onopen }: Props = $props();

  const CLOTHS = ['#2c5670', '#a8642a', '#4f6b3f', '#7a4a63', '#5a5390', '#75642c'];
  /** The same source is always bound in the same cloth. */
  function cloth(source: string): string {
    let n = 0;
    for (const c of source) n = (n * 31 + c.charCodeAt(0)) >>> 0;
    return CLOTHS[n % CLOTHS.length];
  }
</script>

<nav class="spines" aria-label="Your Desk">
  {#each spines as { piece, left } (piece.key)}
    <button
      type="button"
      data-spine={piece.key}
      style:left={`${left}px`}
      style:background={cloth(piece.source || piece.title)}
      title={piece.title}
      onclick={() => onopen(piece.key)}
    >
      <span class="title">{piece.title}</span>
      {#if piece.source}<span class="source">{piece.source}</span>{/if}
    </button>
  {/each}
</nav>

<style>
  .spines {
    position: fixed;
    top: var(--ground-top);
    bottom: 16px;
    left: 0;
    z-index: 62;
  }

  button {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    width: 46px;
    padding: 1.125rem 0;
    border: 0;
    border-radius: 14px;
    box-shadow: var(--shadow-ground);
    color: #fff;
    font: inherit;
    font-size: var(--text-md);
    line-height: 46px;
    text-align: left;
    overflow: hidden;
    writing-mode: vertical-rl;
    cursor: pointer;
    transition: translate 0.25s cubic-bezier(0.22, 1, 0.36, 1);
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 3px;
  }

  @media (hover: hover) {
    button:hover {
      translate: 0 -4px;
    }
  }

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title {
    font-weight: var(--weight-semibold);
  }

  .source {
    flex: none;
    max-height: 40%;
    font-size: var(--text-sm);
  }

  @media (prefers-reduced-motion: reduce) {
    button {
      transition: none;
    }

    button:hover {
      translate: none;
    }
  }
</style>
