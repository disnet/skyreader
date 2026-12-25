import { notePlacedSelection } from './paginatedSelection';
import { expandRange, type SelectionUnit } from './selectionUnits';
import { exceedsSelectorLimit } from './textSelector';

export function rangesEqual(a: Range, b: Range): boolean {
  return (
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  );
}

/** Put `range` on the page as the live selection. */
export function showSelection(range: Range) {
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
  notePlacedSelection(selection);
}

/**
 * Growing a selection to its sentence or paragraph, and back. Every step is taken from
 * what the reader selected, never from the last step. `unitChanged` hears which unit
 * the selection is at.
 */
export function createSelectionSteps(unitChanged: (unit: SelectionUnit) => void = () => {}) {
  let origin: Range | null = null;
  // The last range a step put up, to tell it from the reader moving a selection handle.
  let applied: Range | null = null;

  function isStep(range: Range): boolean {
    return !!applied && rangesEqual(range, applied);
  }

  return {
    isStep,
    /** The live selection, whenever it changes: steps start over from it unless it's one. */
    follow(range: Range) {
      if (isStep(range)) return;
      origin = range.cloneRange();
      applied = null;
      unitChanged('word');
    },
    clear() {
      origin = applied = null;
    },
    /** Grow the selection on the page to `unit`. Null if there's nothing to grow. */
    grow(unit: SelectionUnit, root: HTMLElement): Range | 'too-long' | null {
      const range = origin && expandRange(origin, unit, root);
      if (!range) return null;
      if (exceedsSelectorLimit(range.toString())) return 'too-long';
      applied = range.cloneRange();
      unitChanged(unit);
      showSelection(range);
      return range;
    },
  };
}
