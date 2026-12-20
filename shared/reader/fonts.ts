/**
 * The reading fonts and sizes Skyreader offers, shared by its reader and
 * Skyreader Canvas so the two read alike. The families' CSS stacks are here
 * for Canvas; the frontend keeps the same stacks in `app.css` (`--font-*`),
 * which a change here has to follow.
 */

export type ArticleFont = 'sans-serif' | 'serif' | 'mono' | 'literata';

export const ARTICLE_FONTS: readonly { id: ArticleFont; label: string; stack: string }[] = [
  {
    id: 'serif',
    label: 'Serif',
    stack:
      "Charter, 'Bitstream Charter', 'Iowan Old Style', Georgia, Cambria, 'Times New Roman', serif",
  },
  {
    id: 'literata',
    label: 'Literata',
    stack: "Literata, 'Iowan Old Style', Charter, Georgia, Cambria, serif",
  },
  {
    id: 'sans-serif',
    label: 'Sans',
    stack: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif",
  },
  {
    id: 'mono',
    label: 'Mono',
    stack: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace",
  },
];

export const ARTICLE_FONT_DEFAULT: ArticleFont = 'serif';

export function isArticleFont(value: unknown): value is ArticleFont {
  return ARTICLE_FONTS.some((f) => f.id === value);
}

/** Reader body size, in CSS pixels. */
export const ARTICLE_FONT_SIZE_MIN = 14;
export const ARTICLE_FONT_SIZE_MAX = 40;
export const ARTICLE_FONT_SIZE_STEP = 2;
export const ARTICLE_FONT_SIZE_DEFAULT = 18;

export function clampFontSize(px: number): number {
  return Math.max(ARTICLE_FONT_SIZE_MIN, Math.min(ARTICLE_FONT_SIZE_MAX, Math.round(px)));
}
