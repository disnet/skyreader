// The page of a piece lying on the Desk, from its text as this device or the
// reader's library already has it: Home never extracts an article to draw one.
import { db } from '$lib/services/db';
import { articlesStore } from '$lib/stores/articles.svelte';
import { deskStore } from '$lib/stores/desk.svelte';
import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import { linkPostContentStore } from '$lib/stores/linkPostContent.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { socialStore } from '$lib/stores/social.svelte';
import type { SavedItem } from '$lib/types';
import type { DeskEntry } from '$lib/utils/desk';
import { drawHighlights, pageAround, pageFrom, type DeskHighlight } from '$lib/utils/deskPage';
import { getDisplayContent } from '$lib/utils/displayItem';
import { markNoteMarkers } from '$lib/utils/footnoteNav';
import { getDocumentEffectiveUrl, getExternalArticleLink } from '$lib/utils/linkPost';
import { minutesToRead } from '$lib/utils/readTime';
import { hidesEarlierMarks, readingLayers } from '$lib/utils/readings';
import { resolveReaderItem } from '$lib/utils/readerLink';
import { isFailedSaveBody } from '$lib/utils/saveAnywhere';
import { sanitizeHtml } from '$lib/utils/sanitize';
import { markSavedLinks } from '$lib/utils/savedLinkMarks';

/** Past this (a book, a long paper) cleaning it takes long enough to feel. */
const TOO_LONG = 500_000;

/** The piece's highlights as the reader shows them, without earlier marks it hides. */
export function deskHighlights(key: string): DeskHighlight[] {
  const highlights = itemLabelsStore.getHighlights(key);
  if (highlights.length === 0) return [];
  const { earlier } = readingLayers(itemLabelsStore.getReadings(key), highlights);
  const shown = hidesEarlierMarks() ? highlights.filter((h) => !earlier.has(h.id)) : highlights;
  return shown.map(({ id, selector }) => ({ id, selector, earlier: earlier.has(id) }));
}

/** What a sheet on Home's Desk shows of its piece's page. */
export interface SheetPage {
  html: string;
  /** Where the highlights are, from 0 to 1 down the whole text. */
  marks: number[];
}

/** The piece's page from paragraph `place` on, or null when it can't be drawn. */
export async function deskPageText(
  item: FeedDisplayItem,
  place: number,
  highlights: readonly DeskHighlight[]
): Promise<SheetPage | null> {
  const text = await textOf(item);
  if (!text) return null;
  const { body } = new DOMParser().parseFromString(sanitizeHtml(text, urlOf(item)), 'text/html');
  const marks = drawHighlights(body, highlights);
  const html = pageFrom(body, place);
  return html === null ? null : { html, marks };
}

/** A piece on the Desk as the reader would open it, from what's loaded here. */
export function deskItem(key: string): FeedDisplayItem | null {
  return (
    resolveReaderItem(key, {
      saves: savesStore.articles,
      getArticle: (guid) => articlesStore.getByGuid(guid),
      documents: socialStore.documents,
    }) ??
    deskStore.itemFor(key) ??
    null
  );
}

/** The paragraph a piece was left at; null when that was a page of an original PDF. */
export function deskPlaceIn(keys: string[]): number | null {
  const paragraph = itemLabelsStore.getLatestReadProgress(keys);
  const newest = itemLabelsStore.getReadActivity(keys)?.progress;
  if (newest && newest.totalParagraphs !== paragraph?.totalParagraphs) return null;
  return paragraph?.paragraphIndex ?? 0;
}

/** What a card on the phone reader's Desk shows of its piece's page. */
export interface Leaf {
  html: string;
  /** Nothing of the text comes before `html`, so the title goes over it. */
  fromTop: boolean;
  /**
   * Where the paragraph marked in `html` starts, px from the page's top. Not known
   * until the card is laid out for one that hasn't been open here (DeskCards), and
   * left out when the page is at its very top.
   */
  top?: number;
  /** Which paragraph that is. 0 for one never open here: the page is at its top. */
  first: number;
  /** The reader's saved place then, to tell whether it has moved since. */
  place: number;
  /** The title and what's under it: a copy, or what to draw it from. */
  header: string | { item: FeedDisplayItem; minutes: number };
}

/** The page of a piece that hasn't been open here, around the place it was left. */
export async function deskLeaf(entry: DeskEntry, place: number): Promise<Leaf | null> {
  const item = deskItem(entry.key);
  const body = item && (await textOf(item));
  if (!item || !body) return null;
  const url = urlOf(item);
  const page = new DOMParser().parseFromString(sanitizeHtml(body, url), 'text/html').body;
  // As the reader marks them: each can rewrap a line.
  markNoteMarkers(page);
  markSavedLinks(page, url, (u) => savesStore.isSaved(u));
  // Read long ago, it opens at the top as a new reading.
  const again = itemLabelsStore.wouldStartReading(entry.key, entry.progressKeys, Date.now());
  const around = pageAround(page, again ? 0 : place);
  return around && { ...around, place, header: { item, minutes: minutesToRead(body) } };
}

const urlOf = (item: FeedDisplayItem) =>
  item.type === 'document' ? getDocumentEffectiveUrl(item.item) : item.item.url;

async function textOf(item: FeedDisplayItem): Promise<string | null> {
  const body = await bodyOf(item);
  return !body || body.length > TOO_LONG || isFailedSaveBody(body) ? null : body;
}

async function bodyOf(item: FeedDisplayItem): Promise<string | null> {
  if (item.type === 'saved') return savedBody(item.item);
  if (item.type === 'document') {
    // As the reader reads it: a link post is the page it links to, and a plain
    // text body isn't kept in memory.
    const link = getExternalArticleLink(item.item);
    if (link) return linkPostContentStore.get(link)?.content ?? null;
    const doc = item.item;
    const textContent = doc.textContent ?? (await socialStore.getTextContent(doc.recordUri));
    return getDisplayContent({ ...item, item: { ...doc, textContent: textContent ?? undefined } });
  }
  if (item.type !== 'article') return null;
  // The reader shows a saved post's kept copy, which its place is counted in.
  const save = savesStore.getByGuid(item.item.guid);
  const kept = save && (await savedBody(save));
  if (kept) return kept;
  const extracted = linkPostContentStore.get(item.item.url)?.content;
  if (extracted) return extracted;
  if (item.item.content) return item.item.content;
  const row = await db.articles.where('guid').equals(item.item.guid).first();
  return row?.content ?? null;
}

async function savedBody(save: SavedItem): Promise<string | null> {
  // A book's pictures are inside the book, and it's too long besides.
  if (save.contentType === 'epub') return null;
  // Read from a room or a follow's link without saving it: it holds its own text.
  if (!save.rkey) return save.content ?? null;
  return savesStore.getContent(save.rkey, { fromList: true });
}
