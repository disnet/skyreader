import type {
  Article,
  Highlight,
  ItemLabelType,
  SavedItem,
  SocialDocument,
  Subscription,
} from '$lib/types';
import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { decodeEntities } from '$lib/utils/entities';
import { WELCOME_KEY, welcomeArticle } from '$lib/content/welcome';
import { savedItemDisplayKey, savedItemLabelKeys } from '$lib/utils/dailyMagazine';

// Resolving "what article is this highlight from" is shared by the Highlights
// list and the review deck, and the two must degrade identically: a highlight
// imported from Margin whose article was never cached locally has no article,
// document or save to hang a title on — only the `sourceTitle`/`sourceUrl`
// carried on the highlight itself. Keeping this in one place is what stops the
// review deck rendering a blank source line where the list shows a real one.

export interface HighlightSourceLookups {
  articlesByGuid: Map<string, Article>;
  documentsByUri: Map<string, SocialDocument>;
  savedByKey: Map<string, SavedItem>;
  /** DID → the name the reader subscribed under. A document carries only its
      author's DID, and resolving that to a profile is an async fetch; the
      subscription is the same name, already on the device. */
  authorsByDid: Map<string, string>;
}

export interface HighlightSource {
  /** What its highlights are kept under. */
  itemKey: string;
  title: string;
  /** Who wrote it, when anything on the device says so. */
  author: string | null;
  url: string | null;
  domain: string | null;
  /** The item to open in the in-app reader; null when nothing local backs it. */
  displayItem: FeedDisplayItem | null;
}

export function buildHighlightSourceLookups(
  articles: Article[],
  documents: SocialDocument[],
  saves: SavedItem[],
  subscriptions: Subscription[] = []
): HighlightSourceLookups {
  const savedByKey = new Map<string, SavedItem>();
  for (const save of saves) {
    // Every key a save is read under. Saves live only in D1, so one made by
    // link has no record uri or item guid and is keyed by its rkey.
    for (const key of savedItemLabelKeys(save)) savedByKey.set(key, save);
  }
  const authorsByDid = new Map<string, string>();
  for (const sub of subscriptions) {
    const name = sub.customTitle || sub.title;
    if (sub.subjectDid && name) authorsByDid.set(sub.subjectDid, name);
  }
  return {
    articlesByGuid: new Map(articles.map((a) => [a.guid, a])),
    documentsByUri: new Map(documents.map((d) => [d.recordUri, d])),
    savedByKey,
    authorsByDid,
  };
}

export function domainFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/**
 * Resolve the source article for a highlight: local article → social document →
 * saved copy → the highlight's own `sourceTitle`/`sourceUrl` (imported
 * highlights). Only the first three are on the device for the reader; the last is
 * fetched when it's opened (`highlightPieceForReader`).
 */
export function resolveHighlightSource(
  itemKey: string,
  itemType: ItemLabelType,
  lookups: HighlightSourceLookups,
  highlight?: Pick<Highlight, 'sourceUrl' | 'sourceTitle'>
): HighlightSource {
  let title = '';
  let author: string | null = null;
  let url: string | null = null;
  let displayItem: FeedDisplayItem | null = null;

  if (itemType === 'article') {
    // The welcome tour is in no feed: it's built in.
    const article =
      itemKey === WELCOME_KEY ? welcomeArticle() : lookups.articlesByGuid.get(itemKey);
    if (article) {
      title = article.title;
      author = article.author ?? null;
      url = article.url;
      displayItem = { type: 'article', item: article, key: article.guid };
    }
  } else if (itemType === 'document') {
    const document = lookups.documentsByUri.get(itemKey);
    if (document) {
      title = document.title;
      author = lookups.authorsByDid.get(document.authorDid) ?? null;
      url = document.canonicalUrl ?? null;
      displayItem = { type: 'document', item: document, key: document.recordUri };
    }
  }

  // Fall back to a saved copy (carries title/url, and can open in the reader).
  if (!displayItem) {
    const save = lookups.savedByKey.get(itemKey);
    if (save) {
      title = title || save.title || '';
      author = author || save.author || null;
      url = url || save.url || null;
      displayItem = { type: 'saved', item: save, key: savedItemDisplayKey(save) };
    }
  }

  // Last resort: metadata carried on the highlight (Margin imports).
  if (!title && highlight?.sourceTitle) title = highlight.sourceTitle;
  if (!url && highlight?.sourceUrl) url = highlight.sourceUrl;
  // An unmatched import keys off its normalized URL, which is a usable link.
  if (!url && /^https?:\/\//i.test(itemKey)) url = itemKey;

  const resolvedTitle = decodeEntities(title) || domainFromUrl(url) || 'Untitled';
  return {
    itemKey,
    title: resolvedTitle,
    author: author ? decodeEntities(author) : null,
    url,
    domain: domainFromUrl(url),
    displayItem,
  };
}

/** A highlight's passage as it reads: its blocks kept where they were recorded. */
export function highlightQuote(highlight: Pick<Highlight, 'selector' | 'passage'>): string {
  // `exact` is the bare text run: its line breaks are the page source's, not the passage's.
  return highlight.passage ?? highlight.selector.exact.replace(/\s+/g, ' ').trim();
}
