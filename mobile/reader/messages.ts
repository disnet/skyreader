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

/** A part of the screen, in the page's own pixels. */
export interface ReaderBox {
  x: number;
  y: number;
  width: number;
  height: number;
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
      /**
       * How much of the top of the page is under something (the clock, the camera). Text
       * scrolls through it, and nothing starts or stops there.
       */
      top?: number;
    }
  | { type: 'settings'; settings: ReaderSettings; top?: number }
  /** Take the highlight just made to its next size, as `highlightAt` said it would be. */
  | { type: 'growHighlight' }
  | { type: 'setNote'; id: string; note: string }
  | { type: 'removeHighlight'; id: string }
  /** Let go of the tapped highlight. */
  | { type: 'deselect' }
  /** Asks where the highlights are, for `marks` to say. */
  | { type: 'marks' }
  /** Asks for the text's highlights and headings, for `outline` to say. */
  | { type: 'outline' }
  /**
   * Bring a highlight, or a heading by its number, to `y` on the screen, or as near as the
   * text goes. `shown` answers.
   */
  | { type: 'show'; highlight?: string; heading?: number; y: number }
  /** Asks for the text as it's to be read aloud, for `speech` to say. */
  | { type: 'speech' }
  /**
   * Where the voice reading aloud has got to. The page goes along with it, unless the reader
   * has moved elsewhere. `atEnd`: it has read the last of it.
   */
  | { type: 'follow'; place: ReaderPlace; atEnd: boolean }
  /** Jump to a share of the way through, from 0 to 1. */
  | { type: 'goTo'; fraction: number }
  /** The video the app is playing, and where it is. Null once it's closed or over. */
  | { type: 'videoAt'; id: string | null; seconds: number };

/** Page to app. */
export type ReaderEvent =
  | { type: 'ready' }
  /** The article is on screen, at its place, `ms` after `open` arrived. */
  | { type: 'opened'; ms: number }
  /** `atEnd`: it's the end of the text, and nothing is written where the app's buttons go. */
  | {
      type: 'place';
      place: ReaderPlace;
      fraction: number;
      atEnd: boolean;
      page?: number;
      pages?: number;
    }
  /** A finger is choosing a passage, or has let go. What it chose is then a highlight. */
  | { type: 'selecting'; active: boolean }
  /** A highlight was made or its bounds were moved. */
  | { type: 'highlightSaved'; highlight: ReaderHighlight }
  | { type: 'highlightRemoved'; id: string }
  /** A highlight was tapped, or has just been chosen, or (null) was let go of. */
  | { type: 'highlightTapped'; id: string | null }
  /**
   * Where the tapped highlight is, for its controls to go beside it. Null while it moves
   * or is off the screen. `grow`: what a highlight just made can become next, `word` being
   * what was first chosen.
   */
  | { type: 'highlightAt'; box: ReaderBox | null; grow: SelectionUnit | null }
  /** The text was touched, and not for anything on it: a tap, or the start of a drag. */
  | { type: 'touched'; drag: boolean }
  | { type: 'selectionTooLong' }
  /** How many headings there are, and where each highlight begins, as a share of the whole length, from 0 to 1. */
  | { type: 'marks'; at: number[]; headings: number }
  /**
   * The highlights in the order of the text, and its headings. `y`: where each is on the
   * screen; one on another page is a screen away. `before`, `after`: the text between them, a
   * line per block. `isHere`: the one being read.
   */
  | {
      type: 'outline';
      highlights: { id: string; y: number; before: string[] }[];
      after: string[];
      headings: { text: string; y: number; highlights: number; isHere: boolean }[];
    }
  /**
   * The text as it's to be read aloud, block by block, and where each begins. Every character
   * is one of the article's, with a space for each that isn't to be said.
   */
  | {
      type: 'speech';
      passages: { paragraph: number; offset: number; text: string }[];
      total: number;
    }
  /** Where the highlights and headings are now, in the same order. */
  | { type: 'shown'; highlights: number[]; headings: number[] }
  /** `url` as the browser spells it, which isn't always as a phone would. */
  | { type: 'linkTapped'; url: string; text: string; box: ReaderBox }
  /** A footnote is in a card over the text, or no longer. */
  | { type: 'footnote'; shown: boolean }
  /** A link in the text led to another place in it, `from` where the reader was. */
  | { type: 'leapt'; from: ReaderPlace }
  /**
   * A picture to show larger. `src` as the page has it, which may be one of the app's own.
   * `whole`: the file it links to, which may be a larger one.
   */
  | { type: 'pictureTapped'; src: string; whole?: string; alt: string; box: ReaderBox }
  /** A YouTube video, or a time in its transcript, to play from there. */
  | { type: 'videoTapped'; id: string; start: number };
