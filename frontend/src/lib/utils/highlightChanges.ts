import type { Highlight, HighlightChange } from '$lib/types';

const fieldsOf = (h: Highlight) => h as unknown as Record<string, unknown>;

/** What changed between two versions of an item's highlights, one change per highlight. */
export function highlightChanges(
  before: readonly Highlight[],
  after: readonly Highlight[],
  item: Pick<HighlightChange, 'itemKey' | 'aliases' | 'itemType' | 'at'>
): HighlightChange[] {
  const old = new Map(before.map((h) => [h.id, h]));
  const kept = new Set(after.map((h) => h.id));
  const changes: HighlightChange[] = [];
  for (const highlight of after) {
    const was = old.get(highlight.id);
    if (!was) {
      changes.push({ ...item, id: highlight.id, highlight });
      continue;
    }
    const a = fieldsOf(was);
    const b = fieldsOf(highlight);
    const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (field) => JSON.stringify(a[field]) !== JSON.stringify(b[field])
    );
    if (fields.length > 0) changes.push({ ...item, id: highlight.id, highlight, fields });
  }
  for (const { id } of before) {
    if (!kept.has(id)) changes.push({ ...item, id, highlight: null });
  }
  return changes;
}

/** Two changes to one highlight, as the one change they come to. */
export function mergeHighlightChanges(
  earlier: HighlightChange,
  later: HighlightChange
): HighlightChange {
  const aliases = [...new Set([...(earlier.aliases ?? []), ...(later.aliases ?? [])])];
  const { fields: _fields, aliases: _aliases, ...rest } = later;
  const merged: HighlightChange = { ...rest, ...(aliases.length > 0 ? { aliases } : {}) };
  // Removed, or whole on either side (new, or put back after a removal): no fields to name.
  if (!later.highlight || !earlier.highlight || !earlier.fields || !later.fields) return merged;
  return { ...merged, fields: [...new Set([...earlier.fields, ...later.fields])] };
}

/**
 * Lay changes the server hasn't confirmed over the list it has for `itemKey`. One
 * still to be added goes in only under the key it's kept under.
 */
export function applyHighlightChanges(
  byId: Map<string, Highlight>,
  itemKey: string,
  changes: readonly HighlightChange[]
): void {
  for (const change of changes) {
    if (change.itemKey !== itemKey && !change.aliases?.includes(itemKey)) continue;
    const { id, highlight, fields } = change;
    if (!highlight) {
      byId.delete(id);
      continue;
    }
    const current = byId.get(id);
    if (!fields) {
      if (current || change.itemKey === itemKey) byId.set(id, highlight);
    } else if (current) {
      const next = { ...fieldsOf(current) };
      const mine = fieldsOf(highlight);
      for (const field of fields) {
        if (mine[field] === undefined) delete next[field];
        else next[field] = mine[field];
      }
      byId.set(id, next as unknown as Highlight);
    }
  }
}
