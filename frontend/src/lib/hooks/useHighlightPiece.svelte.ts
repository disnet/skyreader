import { onDestroy, untrack } from 'svelte';
import { page } from '$app/state';
import type { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
import { highlightPieceForReader } from '$lib/utils/highlightPiece';
import type { HighlightSource } from '$lib/utils/highlightSource';

/**
 * Opens the piece a highlight is from in the reader. Highlights, Look back and Home
 * share it, so a piece that isn't on the device opens the same way from each. One
 * being fetched is given up on once something else is opened, or while `elsewhere`.
 */
export function useHighlightPiece(
  reader: Pick<ReturnType<typeof useReaderStack>, 'openReader' | 'isOpen'>,
  elsewhere: () => boolean = () => false
) {
  let opening = $state<string | null>(null);
  let asked = 0;

  function cancel() {
    asked++;
    opening = null;
  }
  onDestroy(cancel);
  $effect(() => {
    if (reader.isOpen || page.state.searchOpen || elsewhere()) untrack(cancel);
  });

  /** `onopen` is told the key it opens under, just before it does. */
  async function open(source: HighlightSource, onopen?: (key: string) => void) {
    cancel();
    const mine = asked;
    if (source.displayItem) {
      onopen?.(source.displayItem.key);
      reader.openReader(source.displayItem);
      return;
    }
    opening = source.itemKey;
    try {
      const piece = await highlightPieceForReader(source);
      if (!piece || mine !== asked) return;
      onopen?.(piece.key);
      reader.openReader(piece);
    } finally {
      if (mine === asked) opening = null;
    }
  }

  return {
    open,
    cancel,
    /** The key of the piece being fetched. */
    get opening() {
      return opening;
    },
  };
}
