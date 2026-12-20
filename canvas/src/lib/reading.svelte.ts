/**
 * How saves' text reads: Skyreader's reading fonts and size (shared/reader/fonts.ts),
 * one setting for the whole app, kept on this device. The Read view uses the
 * size as it is; save cards scale it down to card size.
 */

import {
  ARTICLE_FONTS,
  ARTICLE_FONT_DEFAULT,
  ARTICLE_FONT_SIZE_DEFAULT,
  clampFontSize,
  isArticleFont,
  type ArticleFont,
} from '../../../shared/reader/fonts';

const KEY = 'canvas:reading';

/** A card's text at the default size, in px: what cards showed before there was a setting. */
const CARD_SIZE_AT_DEFAULT = 13;

function load(): { font: ArticleFont; size: number } {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { font?: unknown; size?: unknown };
    return {
      font: isArticleFont(raw.font) ? raw.font : ARTICLE_FONT_DEFAULT,
      size: typeof raw.size === 'number' && Number.isFinite(raw.size) ? clampFontSize(raw.size) : ARTICLE_FONT_SIZE_DEFAULT,
    };
  } catch {
    return { font: ARTICLE_FONT_DEFAULT, size: ARTICLE_FONT_SIZE_DEFAULT };
  }
}

export const reading = $state(typeof localStorage === 'undefined' ? { font: ARTICLE_FONT_DEFAULT, size: ARTICLE_FONT_SIZE_DEFAULT } : load());

function store() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ font: reading.font, size: reading.size }));
  } catch {
    // Private mode or full storage: the setting lasts this visit.
  }
}

export function setFont(font: ArticleFont) {
  reading.font = font;
  store();
}

export function setSize(size: number) {
  reading.size = clampFontSize(size);
  store();
}

export const fontStack = (font: ArticleFont) => (ARTICLE_FONTS.find((f) => f.id === font) ?? ARTICLE_FONTS[0]).stack;

/** The reading font and sizes as CSS variables on the document, for save cards and the Read view. */
export function applyReading(root: HTMLElement) {
  root.style.setProperty('--reading-font', fontStack(reading.font));
  root.style.setProperty('--reading-size', `${reading.size}px`);
  root.style.setProperty('--reading-card-size', `${((reading.size * CARD_SIZE_AT_DEFAULT) / ARTICLE_FONT_SIZE_DEFAULT).toFixed(1)}px`);
}
