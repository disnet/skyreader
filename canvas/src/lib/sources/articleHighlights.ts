/**
 * The highlights that belong to one saved article: your Skyreader highlights
 * (private, in your highlights-space) and your public Margin notes, matched to
 * the save by URL and folded together when they quote the same passage.
 */

import { findTextInDOM } from '../../../../shared/reader/textSelector';
import { articleKey, findPassage, sameArticle } from './passage';
import { highlightComment, highlightPassage, type MarginNoteValue } from './skyreader';

export interface HighlightSource {
  uri: string;
  note: MarginNoteValue;
}

export interface ArticleHighlight {
  /** The record to put on the canvas; Skyreader's copy when there is one. */
  uri: string;
  /** Every record quoting this passage, `uri` first (Skyreader publishes copies to Margin). */
  uris: string[];
  note: MarginNoteValue;
  passage: string;
  comment: string;
  from: 'skyreader' | 'margin';
}

const passageKey = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export function articleHighlights(
  url: string | undefined,
  skyreader: HighlightSource[],
  margin: HighlightSource[],
): ArticleHighlight[] {
  if (!url) return [];
  const byPassage = new Map<string, ArticleHighlight>();
  const add = (items: HighlightSource[], from: ArticleHighlight['from']) => {
    for (const { uri, note } of items) {
      const passage = highlightPassage(note);
      if (!passage.trim() || !sameArticle(note.target?.source, url)) continue;
      const key = passageKey(passage);
      const seen = byPassage.get(key);
      if (seen) {
        seen.uris.push(uri);
        if (!seen.comment) seen.comment = highlightComment(note);
        continue;
      }
      byPassage.set(key, { uri, uris: [uri], note, passage, comment: highlightComment(note), from });
    }
  };
  add(skyreader, 'skyreader');
  add(margin, 'margin');
  return [...byPassage.values()];
}

/** The article and passage a highlight quotes: the same for a highlight and its public copy. */
export function copyKey(h: HighlightSource): string | null {
  const article = articleKey(h.note.target?.source);
  return article && `${article}|${passageKey(highlightPassage(h.note))}`;
}

/** Margin notes that aren't copies of a Skyreader highlight (Skyreader can publish highlights to Margin). */
export function withoutCopies(margin: HighlightSource[], skyreader: HighlightSource[]): HighlightSource[] {
  if (!skyreader.length) return margin;
  const sky = new Set(skyreader.map(copyKey).filter(Boolean));
  return margin.filter((m) => {
    const key = copyKey(m);
    return !key || !sky.has(key);
  });
}

/**
 * Where a highlight sits in a save's text under `root`: by its quote selector
 * first, as Skyreader finds it, so its context picks the right one of a phrase
 * that repeats; else by the passage alone, which forgives a page that changed.
 */
export function locateHighlight(root: HTMLElement, h: ArticleHighlight): Range | null {
  const sel = h.note.target?.selector;
  const quote = (Array.isArray(sel) ? sel : sel ? [sel] : []).find(
    (s): s is { type: 'TextQuoteSelector'; exact: string; prefix?: string; suffix?: string } =>
      s.type === 'TextQuoteSelector' && !!s.exact,
  );
  return (quote && findTextInDOM(quote, root)) || findPassage(root, h.passage);
}
