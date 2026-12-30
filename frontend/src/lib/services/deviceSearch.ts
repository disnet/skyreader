// Search over what this device holds: the saves, and the highlights with their notes.
// It answers in the server's own shape (`SearchHit`), so the search overlay shows
// either. For a reader without full search, and for everyone offline (search.svelte.ts).
import { db } from '$lib/services/db';
import type { SearchHit, SearchKind } from '$lib/services/api';
import {
  RANK_BODY,
  RANK_METADATA,
  htmlToText,
  makeSnippet,
  matchesTerms,
  normalize,
  parseQuery,
  searchRank,
  splitHighlights,
} from '$lib/services/savedSearch';
import { articlesStore } from '$lib/stores/articles.svelte';
import { searchHaystack } from '$lib/stores/feedView.svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { socialStore } from '$lib/stores/social.svelte';
import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
import { buildHighlightSourceLookups, resolveHighlightSource } from '$lib/utils/highlightSource';
import { savedAtMs } from '$lib/utils/savedPile';
import type { Highlight, SavedItem } from '$lib/types';

interface Found {
  hit: SearchHit;
  rank: number;
  /** Matched on its text alone, which its snippet has to be cut from. */
  textOf?: SavedItem;
}

const quoted = (h: Highlight) => (h.note ? `${h.selector.exact} · ${h.note}` : h.selector.exact);

const segments = (text: string, terms: string[]) =>
  splitHighlights(text, terms).map((part) => ({ text: part.text, match: part.mark }));

/** The best matches first, then the newest. Null once `stale` says nobody is waiting. */
export async function searchDevice(
  query: string,
  kind: SearchKind | null,
  limit: number,
  stale: () => boolean
): Promise<{ results: SearchHit[]; total: number } | null> {
  const terms = parseQuery(query);
  if (terms.length === 0) return { results: [], total: 0 };
  const inText = await savedSearchStore.matchBodies(terms);
  if (stale()) return null;

  const marked = new Map<string, { type: SearchHit['itemType']; highlights: Highlight[] }>();
  for (const { itemKey, itemType, highlight } of itemLabelsStore.allHighlights) {
    const key = itemLabelsStore.canonicalKey(itemKey);
    const type = itemType === 'document' || itemType === 'saved' ? itemType : 'article';
    const entry = marked.get(key) ?? { type, highlights: [] };
    marked.set(key, entry);
    entry.highlights.push(highlight);
  }

  const found = new Map<string, Found>();
  const passageIn = (highlights: Highlight[]) =>
    highlights.find((h) => matchesTerms(normalize(quoted(h)), terms));
  const newest = (highlights: Highlight[]) => Math.max(...highlights.map((h) => h.createdAt));

  for (const save of savesStore.articles) {
    const itemKey = savedItemDisplayKey(save);
    const key = itemLabelsStore.canonicalKey(itemKey);
    const highlights = marked.get(key)?.highlights;
    if (kind === 'highlighted' && !highlights) continue;
    const rank = searchRank(
      normalize(save.title ?? ''),
      searchHaystack({ type: 'saved', item: save, key: itemKey }),
      terms,
      inText,
      () => [save.rkey, save.itemGuid ?? '']
    );
    if (rank === null) continue;
    found.set(key, {
      rank,
      textOf: rank === RANK_BODY ? save : undefined,
      hit: {
        itemKey,
        itemType: 'saved',
        url: save.url || null,
        title: save.title ?? '',
        feedTitle: save.domain ?? null,
        feedUrl: null,
        read: false,
        saved: true,
        highlighted: Boolean(highlights),
        readAt: null,
        savedAt: savedAtMs(save),
        highlightedAt: highlights ? newest(highlights) : null,
        snippet: segments(htmlToText(save.description ?? '').slice(0, 300), terms),
      },
    });
  }

  const lookups = buildHighlightSourceLookups(
    articlesStore.allArticles,
    socialStore.documents,
    savesStore.articles,
    subscriptionsStore.subscriptions
  );
  for (const [key, { type, highlights }] of marked) {
    const source = resolveHighlightSource(key, type, lookups, highlights[0]);
    const save = source.displayItem?.type === 'saved' ? source.displayItem.item : null;
    if (kind === 'saved' && !save) continue;
    const passage = passageIn(highlights);
    const already = found.get(key);
    if (already) {
      // The words the reader marked say more than the start of the piece.
      if (passage && already.rank !== 0) {
        already.hit.snippet = segments(quoted(passage), terms);
        already.textOf = undefined;
      }
      continue;
    }
    if (!passage && !matchesTerms(normalize(source.title), terms)) continue;
    found.set(key, {
      rank: RANK_METADATA,
      hit: {
        itemKey: source.displayItem?.key ?? key,
        itemType: type,
        url: source.url,
        title: source.title,
        feedTitle: source.domain,
        feedUrl: null,
        read: false,
        saved: Boolean(save),
        highlighted: true,
        readAt: null,
        savedAt: save ? savedAtMs(save) : null,
        highlightedAt: newest(highlights),
        snippet: segments(quoted(passage ?? highlights[0]), terms),
      },
    });
  }

  const when = ({ hit }: Found) => Math.max(hit.savedAt ?? 0, hit.highlightedAt ?? 0);
  const sorted = [...found.values()].sort((a, b) => a.rank - b.rank || when(b) - when(a));
  const shown = sorted.slice(0, limit);
  await Promise.all(
    shown.map(async ({ hit, textOf }) => {
      if (!textOf) return;
      const text = htmlToText((await db.saved.get(textOf.rkey))?.content ?? '');
      const cut = terms.map((term) => makeSnippet(text, [term])).find(Boolean);
      if (!cut) return;
      hit.snippet = [
        { text: (cut.truncatedStart ? '…' : '') + cut.before, match: false },
        { text: cut.match, match: true },
        { text: cut.after + (cut.truncatedEnd ? '…' : ''), match: false },
      ];
    })
  );
  return stale() ? null : { results: shown.map((f) => f.hit), total: sorted.length };
}
