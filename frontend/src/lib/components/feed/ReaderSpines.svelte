<script lang="ts">
  // The other pieces on the Desk, standing either side of the page being read (the
  // new desktop design): a spine each, as many as there's room for. The rest are in
  // the page's own Desk list. They're moved by `rowMotion`, and by dragging one along.
  import type { DeskEntry } from '$lib/utils/desk';
  import DeskSpine from './DeskSpine.svelte';

  interface Props {
    /** Each with where it stands, px from the window's left. */
    spines: { piece: DeskEntry; left: number }[];
    width: number;
    onopen: (key: string) => void;
    onremove: (key: string) => void;
    /** Pressed on one: it may be a drag. */
    ongrab: (e: PointerEvent, piece: DeskEntry) => void;
    /** Move one a place along, from the keyboard. */
    onstep: (piece: DeskEntry, by: 1 | -1) => void;
    /** The one being dragged. */
    held?: DeskEntry;
  }

  let { spines, width, onopen, onremove, ongrab, onstep, held }: Props = $props();
</script>

<nav class="spines" aria-label="Your Desk">
  {#each spines as { piece, left } (piece.key)}
    <DeskSpine
      {piece}
      {width}
      {left}
      held={held?.key === piece.key}
      onopen={() => onopen(piece.key)}
      onremove={() => onremove(piece.key)}
      ongrab={(e) => ongrab(e, piece)}
      onstep={(by) => onstep(piece, by)}
    />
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
</style>
