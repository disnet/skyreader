// Search over what this device holds: the saves, and the highlights with their notes.
// It answers in the server's own shape (`SearchHit`), so the search overlay shows
// either. For a reader without full search, and for everyone offline (search.svelte.ts).
import { db } from '$lib/services/db';
import type { SearchHit, SearchKind } from '$lib/services/api';
import {
  RANK_BODY,
  htmlToText,
  makeSnippet,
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
import { decodeEntities } from '$lib/utils/entities';
import { buildHighlightSourceLookups, resolveHighlightSource } from '$lib/utils/highlightSource';
import { savedAtMs, savedItemLabelKeys } from '$lib/utils/savedPile';
import type { Highlight, SavedItem } from '$lib/types';

interface Found {
  hit: SearchHit;
  rank: number;
  /** Matched on its text, which its snippet has to be cut from. */
  textOf?: SavedItem;
}

const quoted = (h: Highlight) => [h.selector.exact, h.note].filter(Boolean).join(' · ');

const segments = (text: string, terms: string[]) =>
  splitHighlights(text, terms).map((part) => ({ text: part.text, match: part.mark }));

/**
 * What was typed, read as full search does as far as it can be here: `-word` leaves
 * things out, and quotes and a closing `*` are no part of a word.
 */
export function deviceTerms(query: string): { terms: string[]; without: string[] } {
  const words = query.replace(/["“”*]/g, ' ').split(/\s+/);
  const left = words.filter((w) => /^-./.test(w));
  return {
    terms: parseQuery(words.filter((w) => !w.startsWith('-')).join(' ')),
    without: parseQuery(left.map((w) => w.slice(1)).join(' ')),
  };
}

/** The best matches first, then the newest. Null once `stale` says nobody is waiting. */
export async function searchDevice(
  query: string,
  kind: SearchKind | null,
  limit: number,
  stale: () => boolean
): Promise<{ results: SearchHit[]; total: number } | null> {
  const { terms, without } = deviceTerms(query);
  if (terms.length === 0) return { results: [], total: 0 };
  const inText = await savedSearchStore.matchBodies([...terms, ...without]);
  if (stale()) return null;

  const found: Found[] = [];

  /** A piece, under everything known of it: each word may be in a different part. */
  function look(
    title: string,
    about: string,
    highlights: Highlight[],
    save: SavedItem | null,
    hit: Pick<SearchHit, 'itemKey' | 'itemType' | 'url' | 'feedTitle'>
  ) {
    if (kind === 'saved' && !save) return;
    if (kind === 'highlighted' && highlights.length === 0) return;
    const marked = highlights.map((h) => normalize([quoted(h), ...(h.tags ?? [])].join(' ')));
    const inTitle = normalize(title);
    const elsewhere = [about, ...marked].join(' ');
    const textKeys = () => (save ? [save.rkey, save.itemGuid ?? ''] : []);
    const rank = searchRank(inTitle, elsewhere, terms, inText, textKeys);
    if (rank === null) return;
    const leaveOut = (word: string) =>
      searchRank(inTitle, elsewhere, [word], inText, textKeys) !== null;
    if (without.some(leaveOut)) return;

    // What the reader marked says more than the start of the piece, if it has a word of it.
    const has = marked.map((text) => terms.filter((term) => text.includes(term)).length);
    const most = Math.max(0, ...has);
    const passage = most > 0 ? highlights[has.indexOf(most)] : save ? undefined : highlights[0];
    found.push({
      rank,
      textOf: save && rank === RANK_BODY && !passage ? save : undefined,
      hit: {
        ...hit,
        title,
        feedUrl: null,
        read: false,
        saved: Boolean(save),
        highlighted: highlights.length > 0,
        readAt: null,
        savedAt: save ? savedAtMs(save) : null,
        highlightedAt: highlights.length ? Math.max(...highlights.map((h) => h.createdAt)) : null,
        snippet: segments(
          passage ? quoted(passage) : htmlToText(save?.description ?? '').slice(0, 300),
          terms
        ),
      },
    });
  }

  const marks = new Map<string, { type: SearchHit['itemType']; highlights: Highlight[] }>();
  for (const { itemKey, itemType, highlight } of itemLabelsStore.allHighlights) {
    const type = itemType === 'document' || itemType === 'saved' ? itemType : 'article';
    const entry = marks.get(itemKey) ?? { type, highlights: [] };
    marks.set(itemKey, entry);
    entry.highlights.push(highlight);
  }

  for (const save of savesStore.articles) {
    const itemKey = savedItemDisplayKey(save);
    const highlights: Highlight[] = [];
    for (const key of savedItemLabelKeys(save)) {
      highlights.push(...(marks.get(key)?.highlights ?? []));
      marks.delete(key);
    }
    look(
      decodeEntities(save.title),
      searchHaystack({ type: 'saved', item: save, key: itemKey }),
      highlights,
      save,
      { itemKey, itemType: 'saved', url: save.url || null, feedTitle: save.domain ?? null }
    );
  }

  // Marked, and not saved.
  const lookups = buildHighlightSourceLookups(
    articlesStore.allArticles,
    socialStore.documents,
    [],
    subscriptionsStore.subscriptions
  );
  for (const [key, { type, highlights }] of marks) {
    const source = resolveHighlightSource(key, type, lookups, highlights[0]);
    look(source.title, normalize(source.domain ?? ''), highlights, null, {
      itemKey: source.displayItem?.key ?? key,
      itemType: type,
      url: source.url,
      feedTitle: source.domain,
    });
  }

  const when = ({ hit }: Found) => Math.max(hit.savedAt ?? 0, hit.highlightedAt ?? 0);
  const sorted = found.sort((a, b) => a.rank - b.rank || when(b) - when(a));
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
