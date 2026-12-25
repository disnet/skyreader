// Safari runs this in the page being shared, for the share sheet's extension
// (NSExtensionJavaScriptPreprocessingFile): the article as the reader sees it, signed in and
// with everything loaded. The reading is the browser extension's own.
import '../../extension/src/extract-entry.js';

/** Called by iOS, on the global `ExtensionPreprocessingJS`. */
export function run({ completionFunction }) {
  const { error: _, ...article } = globalThis.__skyreaderExtract();
  const page = { title: document.title, ...present(article), url: location.href };
  completionFunction(page);
}

/** iOS takes a property list, which has no null. */
function present(article) {
  return Object.fromEntries(Object.entries(article).filter(([, value]) => value));
}
