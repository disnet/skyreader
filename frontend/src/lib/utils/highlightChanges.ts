import type { Highlight, HighlightChange } from '$lib/types';

const fieldsOf = (h: Highlight) => h as unknown as Record<string, unknown>;

/** What changed between two versions of an item's highlights, one change per highlight. */
export function highlightChanges(
  before: readonly Highlight[],
  after: readonly Highlight[],
  item: Pick<HighlightChange, 'itemKey' | 'aliases' | 'itemType'>,
  at: number
): HighlightChange[] {
  const old = new Map(before.map((h) => [h.id, h]));
  const kept = new Set(after.map((h) => h.id));
  const changes: HighlightChange[] = [];
  for (const highlight of after) {
    const was = old.get(highlight.id);
    if (!was) {
      changes.push({ ...item, id: highlight.id, highlight, at });
      continue;
    }
    const a = fieldsOf(was);
    const b = fieldsOf(highlight);
    const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (field) => JSON.stringify(a[field]) !== JSON.stringify(b[field])
    );
    if (fields.length > 0) {
      const times = Object.fromEntries(fields.map((field) => [field, at]));
      changes.push({ ...item, id: highlight.id, highlight, fields: times });
    }
  }
  for (const { id } of before) {
    if (!kept.has(id)) changes.push({ ...item, id, highlight: null, at });
  }
  return changes;
}

/** Two changes to one highlight, as the one change they come to. */
export function mergeHighlightChanges(
  earlier: HighlightChange,
  later: HighlightChange
): HighlightChange {
  const aliases = [...new Set([...(earlier.aliases ?? []), ...(later.aliases ?? [])])];
  const known = aliases.length > 0 ? { aliases } : {};
  // Removed, or put back: whatever came before doesn't matter.
  if (later.at !== undefined) return { ...later, ...known };
  const fields = { ...earlier.fields, ...later.fields };
  return { ...later, ...known, fields, ...(earlier.at !== undefined ? { at: earlier.at } : {}) };
}

/** When the last part of a change was made. */
export const changedAt = (change: HighlightChange) =>
  Math.max(change.at ?? 0, ...Object.values(change.fields ?? {}));

/**
 * Lay changes the server hasn't confirmed over the list it has for `itemKey`. One
 * still to be added goes in only under the key it's kept under.
 */
export function applyHighlightChanges(
  byId: Map<string, Highlight>,
  itemKey: string,
  changes: readonly HighlightChange[]
): void {
  for (const change of [...changes].sort((a, b) => changedAt(a) - changedAt(b))) {
    if (change.itemKey !== itemKey && !change.aliases?.includes(itemKey)) continue;
    const { id, highlight, at, fields = {} } = change;
    if (!highlight) {
      byId.delete(id);
      continue;
    }
    const current = byId.get(id);
    if (at !== undefined) {
      if (current || change.itemKey === itemKey) byId.set(id, highlight);
    } else if (current) {
      const next = { ...fieldsOf(current) };
      const mine = fieldsOf(highlight);
      for (const field of Object.keys(fields)) {
        if (mine[field] === undefined) delete next[field];
        else next[field] = mine[field];
      }
      byId.set(id, next as unknown as Highlight);
    }
  }
}
