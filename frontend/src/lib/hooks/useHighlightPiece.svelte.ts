import { onDestroy } from 'svelte';
import type { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
import { highlightPieceForReader } from '$lib/utils/highlightPiece';
import type { HighlightSource } from '$lib/utils/highlightSource';

/**
 * Opens the piece a highlight is from in the reader. Highlights, Look back and Home
 * share it, so a piece that isn't on the device opens the same way from each.
 */
export function useHighlightPiece(
  reader: Pick<ReturnType<typeof useReaderStack>, 'openReader' | 'isOpen'>
) {
  let opening = $state<string | null>(null);
  let asked = 0;
  onDestroy(() => void asked++);

  /** `onopen` is told the key it opens under, just before it does. */
  async function open(source: HighlightSource, onopen?: (key: string) => void) {
    const mine = ++asked;
    opening = null;
    if (source.displayItem) {
      onopen?.(source.displayItem.key);
      reader.openReader(source.displayItem);
      return;
    }
    opening = source.itemKey;
    try {
      const piece = await highlightPieceForReader(source);
      // They've asked for another, opened something else or left meanwhile.
      if (!piece || mine !== asked || reader.isOpen) return;
      onopen?.(piece.key);
      reader.openReader(piece);
    } finally {
      if (mine === asked) opening = null;
    }
  }

  return {
    open,
    /** The key of the piece being fetched. */
    get opening() {
      return opening;
    },
  };
}
