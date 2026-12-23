import type { Highlight, ItemLabelType, ReviewIntent } from '$lib/types';
import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';

// The highlights page is a library to manage, not a feed to scroll: every
// highlight is one row on its source's card, and the reader narrows the set with
// a view, a tag, a source and a search. This is the pure part of that — rows in, rows out — so
// the page only wires it to the stores.

export interface HighlightSourceInfo {
  itemKey: string;
  itemType: ItemLabelType;
  title: string;
  url: string | null;
  domain: string | null;
  // The item to open in the in-app reader; null when the source isn't in the
  // local cache (e.g. an old article that's aged out) — then we fall back to
  // opening the external URL.
  displayItem: FeedDisplayItem | null;
}

export interface HighlightLibraryRow {
  id: string;
  text: string;
  note?: string;
  createdAt: number;
  pinnedAt?: number;
  tags: string[];
  isMargin: boolean;
  intent: ReviewIntent;
  /** Which reading of a piece read more than once it was made in (1 for the
   *  first; see utils/readings.ts). Absent for a piece read once. */
  reading?: number;
  highlight: Highlight;
  source: HighlightSourceInfo;
}

/** The fixed views down the side, each a question the reader asks of the set. */
export type HighlightView = 'all' | 'pinned' | 'notes' | 'rereads' | 'published' | 'not-in-review';

/** The order of the sources; inside one, highlights always run oldest first. */
export type HighlightSort = 'newest' | 'oldest' | 'title';

export interface HighlightFilter {
  view: HighlightView;
  tag: string | null;
  sourceKey: string | null;
  query: string;
}

export const EMPTY_FILTER: HighlightFilter = { view: 'all', tag: null, sourceKey: null, query: '' };

function matchesView(row: HighlightLibraryRow, view: HighlightView): boolean {
  switch (view) {
    case 'pinned':
      return row.pinnedAt !== undefined;
    case 'notes':
      return Boolean(row.note);
    case 'rereads':
      return row.reading !== undefined;
    case 'published':
      return row.isMargin;
    case 'not-in-review':
      return row.intent === 'never';
    default:
      return true;
  }
}

function sameTag(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Every whitespace-separated term must appear in the passage, note, source or a tag. */
function matchesQuery(row: HighlightLibraryRow, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const haystack = [
    row.text,
    row.note ?? '',
    row.source.title,
    row.source.domain ?? '',
    ...row.tags,
  ]
    .join('\n')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function filterHighlights(
  rows: HighlightLibraryRow[],
  filter: HighlightFilter
): HighlightLibraryRow[] {
  const terms = queryTerms(filter.query);
  return rows.filter(
    (row) =>
      matchesView(row, filter.view) &&
      (filter.tag === null || row.tags.some((tag) => sameTag(tag, filter.tag!))) &&
      (filter.sourceKey === null || row.source.itemKey === filter.sourceKey) &&
      matchesQuery(row, terms)
  );
}

/**
 * Rows with each source's kept together. The sort orders the sources, by their
 * newest or oldest highlight or by title; the highlights inside one run in the
 * order they were made, which is roughly the order of the piece.
 */
export function sortHighlights(
  rows: HighlightLibraryRow[],
  sort: HighlightSort
): HighlightLibraryRow[] {
  const spans = new Map<string, { first: number; last: number }>();
  for (const { source, createdAt } of rows) {
    const span = spans.get(source.itemKey);
    spans.set(source.itemKey, {
      first: Math.min(span?.first ?? createdAt, createdAt),
      last: Math.max(span?.last ?? createdAt, createdAt),
    });
  }
  const compareSources = (a: HighlightSourceInfo, b: HighlightSourceInfo): number => {
    if (sort === 'title') return a.title.localeCompare(b.title);
    if (sort === 'oldest') return spans.get(a.itemKey)!.first - spans.get(b.itemKey)!.first;
    return spans.get(b.itemKey)!.last - spans.get(a.itemKey)!.last;
  };
  return [...rows].sort(
    (a, b) =>
      compareSources(a.source, b.source) ||
      // Not localeCompare, which can call two different keys equal.
      (a.source.itemKey < b.source.itemKey ? -1 : a.source.itemKey > b.source.itemKey ? 1 : 0) ||
      a.createdAt - b.createdAt
  );
}

/** How many of these rows each source has, by its key. */
export function countSources(rows: HighlightLibraryRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { source } of rows) counts.set(source.itemKey, (counts.get(source.itemKey) ?? 0) + 1);
  return counts;
}

export interface HighlightGroup {
  source: HighlightSourceInfo;
  rows: HighlightLibraryRow[];
}

/** Sorted rows as one group per source, in the order they came. */
export function groupBySource(sorted: HighlightLibraryRow[]): HighlightGroup[] {
  const groups: HighlightGroup[] = [];
  for (const row of sorted) {
    const last = groups[groups.length - 1];
    if (last?.source.itemKey === row.source.itemKey) last.rows.push(row);
    else groups.push({ source: row.source, rows: [row] });
  }
  return groups;
}

/** Pinned rows, most recently pinned first. */
export function pinnedHighlights(rows: HighlightLibraryRow[]): HighlightLibraryRow[] {
  return rows.filter((row) => row.pinnedAt !== undefined).sort((a, b) => b.pinnedAt! - a.pinnedAt!);
}

export interface HighlightFacets {
  views: Record<HighlightView, number>;
  // Most-used first, then alphabetical. One entry per tag, case-insensitively,
  // spelled the way it was first seen.
  tags: { tag: string; count: number }[];
  // Most highlights first.
  sources: { source: HighlightSourceInfo; count: number }[];
}

export function highlightFacets(rows: HighlightLibraryRow[]): HighlightFacets {
  const views: Record<HighlightView, number> = {
    all: rows.length,
    pinned: 0,
    notes: 0,
    rereads: 0,
    published: 0,
    'not-in-review': 0,
  };
  const tags = new Map<string, { tag: string; count: number }>();
  const sources = new Map<string, { source: HighlightSourceInfo; count: number }>();

  for (const row of rows) {
    if (matchesView(row, 'pinned')) views.pinned++;
    if (matchesView(row, 'notes')) views.notes++;
    if (matchesView(row, 'rereads')) views.rereads++;
    if (matchesView(row, 'published')) views.published++;
    if (matchesView(row, 'not-in-review')) views['not-in-review']++;

    for (const tag of row.tags) {
      const key = tag.toLowerCase();
      const entry = tags.get(key);
      if (entry) entry.count++;
      else tags.set(key, { tag, count: 1 });
    }

    const source = sources.get(row.source.itemKey);
    if (source) source.count++;
    else sources.set(row.source.itemKey, { source: row.source, count: 1 });
  }

  return {
    views,
    tags: [...tags.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
    sources: [...sources.values()].sort(
      (a, b) => b.count - a.count || a.source.title.localeCompare(b.source.title)
    ),
  };
}
