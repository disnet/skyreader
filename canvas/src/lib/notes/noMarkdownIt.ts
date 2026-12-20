/**
 * Stands in for markdown-it, which prosemirror-markdown imports only to build
 * its default parser. Notes are parsed with marked (markdown.ts) and only
 * prosemirror-markdown's serializer is used, so the real parser (and its
 * ~100 KB of entity tables and linkify) needn't ship. Aliased in vite.config.ts.
 */
export default function markdownIt() {
  return {
    parse() {
      throw new Error('markdown-it is not bundled; notes are parsed with marked');
    },
  };
}
