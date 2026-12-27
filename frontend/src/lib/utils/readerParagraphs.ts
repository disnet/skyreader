// What the reader counts as a paragraph. A reading place is saved as an index
// into these, so everything that finds one has to count the same way.
export const PARAGRAPH_SELECTOR = 'p, h1, h2, h3, h4, h5, h6, blockquote, pre, figure, li';
/** Shorter than this (a caption's credit, a stray heading) isn't counted. */
export const PARAGRAPH_MIN_TEXT = 20;
