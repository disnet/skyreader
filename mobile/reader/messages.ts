/**
 * What the reader page and the app around it say to each other. The page draws the
 * article and handles touches on it; the app keeps everything (articles, highlights,
 * the reader's place) and draws everything else. Mirrored by hand in
 * `ios/Skyreader/Reader/ReaderMessages.swift` and `android/.../ReaderMessages.kt`.
 */
import type { ArticleFont } from '../../shared/reader/fonts';
import type { SelectionUnit } from '../../shared/reader/selectionUnits';
import type { TextQuoteSelector } from '../../shared/reader/textSelector';

/** The fields of the web app's `Highlight` a page needs, under the same names. */
export interface ReaderHighlight {
  id: string;
  selector: TextQuoteSelector;
  createdAt: number;
  note?: string;
  /** The passage a line per block, where `selector.exact` runs them together. */
  passage?: string;
}

/**
 * Where the reader is: a paragraph (counted the way the web app's reading progress
 * counts them) and a character in it, so it holds across type sizes, layouts and
 * screens.
 */
export interface ReaderPlace {
  paragraph: number;
  offset: number;
  total: number;
}

export interface ReaderSettings {
  layout: 'scroll' | 'pages';
  font: ArticleFont;
  fontSize: number;
}

/** App to page. */
export type ReaderCommand =
  | {
      type: 'open';
      /** The article's HTML as Skyreader sent it: the page cleans it. */
      html: string;
      /** The article's address, which the links and pictures in it are relative to. */
      url?: string;
      /** Set above the article, and no part of its text. */
      title?: string;
      /**
       * Where the app serves pictures from, those it keeps and those it fetches: `?url=` (a
       * web address) or `?path=` (in a book's file) follows. Without it they come from the web.
       */
      pictures?: string;
      byline?: string;
      lang?: string;
      highlights: ReaderHighlight[];
      place?: ReaderPlace | null;
      settings: ReaderSettings;
    }
  | { type: 'settings'; settings: ReaderSettings }
  /** Highlight what's selected; `note` when the reader wants to write one on it. */
  | { type: 'highlightSelection'; note: boolean }
  | { type: 'growSelection'; unit: SelectionUnit }
  | { type: 'setNote'; id: string; note: string }
  | { type: 'removeHighlight'; id: string }
  | { type: 'deselect' }
  /** Jump to a share of the way through, from 0 to 1. */
  | { type: 'goTo'; fraction: number };

/** Page to app. */
export type ReaderEvent =
  | { type: 'ready' }
  /** The article is on screen, at its place, `ms` after `open` arrived. */
  | { type: 'opened'; ms: number }
  | { type: 'place'; place: ReaderPlace; fraction: number; page?: number; pages?: number }
  /** Text was selected or let go of, or a selection is another `unit` now. */
  | { type: 'selection'; active: boolean; unit: SelectionUnit }
  /** A highlight was made or its bounds were moved. `note`: open the note editor. */
  | { type: 'highlightSaved'; highlight: ReaderHighlight; note: boolean }
  | { type: 'highlightRemoved'; id: string }
  /** A highlight was tapped, or (null) let go of. */
  | { type: 'highlightTapped'; id: string | null }
  /** The text was touched, and not for anything on it: a tap, or the start of a drag. */
  | { type: 'touched'; drag: boolean }
  | { type: 'selectionTooLong' }
  | { type: 'linkTapped'; url: string };
