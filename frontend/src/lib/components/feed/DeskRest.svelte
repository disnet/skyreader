<script lang="ts">
  // The pieces on the Desk there's no room to show: open one, take one off, or
  // clear them.
  import { tick } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { deskProgress, deskStore } from '$lib/stores/desk.svelte';
  import { offLabel, type DeskEntry } from '$lib/utils/desk';

  interface Props {
    pieces: DeskEntry[];
    onopen: (key: string) => void;
    /** There's room for what's left, so this went, and the focus with it. */
    ongone: () => void;
  }

  let { pieces, onopen, ongone }: Props = $props();

  let list = $state<HTMLElement>();

  function detail(piece: DeskEntry): string {
    const read = deskProgress(piece);
    return [piece.source, read && `${Math.round(read * 100)}% read`].filter(Boolean).join(' · ');
  }

  /** The button goes with its row: the next one along has the focus. */
  function takeOff(key: string, n: number) {
    deskStore.remove(key);
    void tick().then(() => {
      if (!list?.isConnected) return ongone();
      const rows = list.querySelectorAll<HTMLElement>('.off');
      rows[Math.min(n, rows.length - 1)]?.focus();
    });
  }

  function clear() {
    deskStore.clear(pieces.map((p) => p.key));
    void tick().then(ongone);
  }
</script>

<ul bind:this={list}>
  {#each pieces as piece, n (piece.key)}
    <li>
      <button type="button" class="open" onclick={() => onopen(piece.key)}>
        <span>{piece.title}</span>
        <small>{detail(piece)}</small>
      </button>
      <button
        type="button"
        class="off"
        aria-label={`${offLabel(piece)} “${piece.title}”`}
        title={offLabel(piece)}
        onclick={() => takeOff(piece.key, n)}
      >
        <Icon name="x" size={14} />
      </button>
    </li>
  {/each}
</ul>
<button type="button" class="clear" onclick={clear}> Unpin these </button>

<style>
  ul {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 6px 8px 6px 18px;
    overflow-y: auto;
    overscroll-behavior: contain;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  li + li {
    border-top: 1px solid var(--ground-rule);
  }

  button {
    border: 0;
    border-radius: 8px;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .open {
    flex: 1;
    min-width: 0;
    padding: 11px 0;
    text-align: left;
    overflow-wrap: anywhere;
  }

  .open span {
    display: block;
    font-weight: var(--weight-semibold);
    line-height: 1.35;
  }

  small {
    color: var(--ground-dim);
    font-size: var(--text-sm);
  }

  .off {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    color: var(--ground-dim);
  }

  .clear {
    flex: none;
    padding: 14px 18px;
    border-top: 1px solid var(--ground-rule);
    border-radius: 0;
    color: var(--color-primary);
    font-weight: var(--weight-medium);
    text-align: left;
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  @media (hover: hover) {
    .open:hover span,
    .clear:hover {
      text-decoration: underline;
    }

    .off:hover {
      background: var(--color-bg-secondary);
      color: var(--color-text);
    }
  }
</style>
