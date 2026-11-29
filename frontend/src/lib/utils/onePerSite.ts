// Feeds' "Group by site": each source shows only its first post in the list's
// order (the newest, unless the list is sorted oldest first), with a count of
// the rest. A site that posts ten times a day then takes one row like a site
// that posts once a month. Links people shared and saves from the Library
// aren't a site's own posts, so they're never folded. Pure, so it's testable
// without the store.

import type { CombinedFeedItem } from '$lib/types';

/**
 * The source a row belongs to, or null for a row that's never folded. Articles
 * of the subscriptions in `unfolded` (the reader's own Bluesky likes, say: links
 * from many sites) are never folded either.
 */
export function combinedSourceKey(
  row: CombinedFeedItem,
  unfolded: ReadonlySet<number> = new Set()
): string | null {
  if (row.type === 'article') {
    return unfolded.has(row.item.subscriptionId) ? null : `feed:${row.item.subscriptionId}`;
  }
  if (row.type === 'document') return `doc:${row.item.authorDid}|${row.item.siteUri}`;
  return null;
}

/** The key a row has in the river (matches feedView's RiverItem keys). */
function rowKey(row: CombinedFeedItem): string | null {
  if (row.type === 'article') return row.item.guid;
  if (row.type === 'document') return row.item.recordUri;
  return null;
}

export interface Folded {
  rows: CombinedFeedItem[];
  /** For each row kept for its source, by its river key: how many more that source has in the list. */
  more: Map<string, number>;
}

export function foldOnePerSite(
  rows: readonly CombinedFeedItem[],
  unfolded: ReadonlySet<number> = new Set()
): Folded {
  const firstBySource = new Map<string, string>();
  const more = new Map<string, number>();
  const kept: CombinedFeedItem[] = [];
  for (const row of rows) {
    const source = combinedSourceKey(row, unfolded);
    const key = rowKey(row);
    if (source === null || key === null) {
      kept.push(row);
      continue;
    }
    const first = firstBySource.get(source);
    if (first === undefined) {
      firstBySource.set(source, key);
      kept.push(row);
    } else {
      more.set(first, (more.get(first) ?? 0) + 1);
    }
  }
  return { rows: kept, more };
}
