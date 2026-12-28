<script lang="ts">
  // The other pieces on the Desk, standing either side of the page being read (the
  // new desktop design): a spine each, as many as there's room for. The rest are in
  // the page's own Desk list. They're moved by `rowMotion`.
  import Icon from '$lib/components/Icon.svelte';
  import type { DeskEntry } from '$lib/utils/desk';

  interface Props {
    /** Each with where it stands, px from the window's left. */
    spines: { piece: DeskEntry; left: number }[];
    onopen: (key: string) => void;
    onremove: (key: string) => void;
  }

  let { spines, onopen, onremove }: Props = $props();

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
    <div
      class="spine"
      data-spine={piece.key}
      style:left={`${left}px`}
      style:background={cloth(piece.source || piece.title)}
    >
      <button type="button" class="open" title={piece.title} onclick={() => onopen(piece.key)}>
        <span class="title">{piece.title}</span>
        {#if piece.source}<span class="source">{piece.source}</span>{/if}
      </button>
      <button
        type="button"
        class="off"
        aria-label={`Take “${piece.title}” off the Desk`}
        title="Take off the Desk"
        onclick={() => onremove(piece.key)}
      >
        <Icon name="x" size={14} />
      </button>
    </div>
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

  .spine {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 46px;
    border-radius: 14px;
    box-shadow: var(--shadow-ground);
    color: #fff;
    overflow: hidden;
    transition: translate 0.25s cubic-bezier(0.22, 1, 0.36, 1);
  }

  button {
    border: 0;
    border-radius: 14px;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .open {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    width: 46px;
    height: 100%;
    /* The top is the way to take it off. */
    padding: 44px 0 1.125rem;
    font-size: var(--text-md);
    line-height: 46px;
    text-align: left;
    overflow: hidden;
    writing-mode: vertical-rl;
  }

  .off {
    position: absolute;
    top: 6px;
    left: 7px;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 10px;
    opacity: 0.75;
  }

  button:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: -4px;
  }

  @media (hover: hover) {
    .spine:hover {
      translate: 0 -4px;
    }

    .off:hover {
      background: rgba(255, 255, 255, 0.2);
      opacity: 1;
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
    .spine {
      transition: none;
    }

    .spine:hover {
      translate: none;
    }
  }
</style>
