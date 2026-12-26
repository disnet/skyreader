// Catalog of dev-only component harnesses. Drives the /dev index page so a human
// or agent can find every isolated-component canvas in one place. Add an entry
// here whenever you add a /dev/<slug>/ route.
//
// This file is colocated under src/routes/dev/ but is NOT a route — SvelteKit
// only generates routes from +page/+layout files, so the leading-underscore
// _harness/ directory just holds shared harness code.

export interface HarnessEntry {
  /** Route segment under /dev (e.g. 'cards' → /dev/cards). */
  slug: string;
  /** Display title for the catalog card. */
  title: string;
  /** One-line description of what the route exercises. */
  description: string;
  /** Component names rendered by the route, shown as chips on the catalog. */
  components: string[];
}

export const harnesses: HarnessEntry[] = [
  {
    slug: 'cards',
    title: 'Article cards',
    description:
      'ArticleCardView across every reading state — collapsed, expanded, link posts, documents, and the Atmosphere discussion lanes.',
    components: ['ArticleCardView'],
  },
  {
    slug: 'primitives',
    title: 'Primitives',
    description:
      'Low-level building blocks: the icon set, tooltips, popover menus, loading/empty states, and inputs.',
    components: [
      'Icon',
      'Tooltip',
      'PopoverMenu',
      'LoadingState',
      'EmptyState',
      'DomainPatternInput',
      'PullToRefresh',
    ],
  },
  {
    slug: 'common',
    title: 'Common shells',
    description:
      'Reusable container shells: modals, bottom sheets, the load/empty/content state switch, infinite-scroll sentinel, and the user card.',
    components: ['Modal', 'BottomSheet', 'StateView', 'InfiniteScrollSentinel', 'UserCard'],
  },
  {
    slug: 'sources',
    title: 'Sources',
    description:
      'The feed-management surface: toolbar, section header, grouped list, source rows in every state, and the bulk-action bar.',
    components: [
      'SourcesToolbar',
      'SourceSectionHeader',
      'SourceList',
      'SourceRow',
      'BulkActionBar',
    ],
  },
  {
    slug: 'sidebar',
    title: 'Sidebar',
    description:
      'Sidebar chrome: collapsible nav sections, view/channel rows, the right-click context menu, and the resize handle.',
    components: ['NavSection', 'ViewItem', 'ContextMenu', 'ResizeHandle'],
  },
  {
    slug: 'reader',
    title: 'Mobile bottom chrome',
    description:
      'Both bottom bars over a scrolling surface — the reader’s (progress rail, detached hairline, style sheet) and the app’s (view switcher + actions). Mobile widths only.',
    components: ['ReaderBottomBar', 'MobileBottomBar', 'ReadingModeToggle', 'BottomSheet'],
  },
  {
    slug: 'marginalia',
    title: 'Marginalia',
    description:
      'The full reader over a seeded article: hand-drawn highlights, notes in the margin on desktop (beside the spread in paged mode, room allowing), the inline gloss on mobile, and other readers’ notes in pencil.',
    components: ['SavedReader', 'Marginalia', 'MarginNote', 'HighlightPopover'],
  },
  {
    slug: 'footnotes',
    title: 'Footnotes in an article',
    description:
      'The reader over a saved article with footnotes in the shapes extractors and newsletters send. A marker opens its note beside it; a heading link still jumps.',
    components: ['SavedReader'],
  },
  {
    slug: 'book',
    title: 'Long book, paged',
    description:
      'The reader over a generated long EPUB, for timing page turns. ?chapters=N sets the length, ?at=P opens at saved paragraph P, ?pictures=1 adds a picture per chapter.',
    components: ['SavedReader', 'PagedView'],
  },
  {
    slug: 'reader-bar',
    title: 'Reader bar',
    description:
      'The reader’s controls over a saved webpage: the bar, with Save opening the Library panel, and at a phone’s width the lifted page and the ground under it. ?actions=all crowds the bar; ?shelf=1 starts on the Shelf; ?collections=1 adds stubbed collections to file into.',
    components: ['SavedReader'],
  },
  {
    slug: 'collections',
    title: 'Collection picker',
    description:
      'Save to Semble / Margin: the recently-used band, the locked Saved-list row, edit-mode diffs, and every load, empty, and failure state.',
    components: ['CollectionPicker'],
  },
  {
    slug: 'linkblog',
    title: 'Linkblog',
    description:
      'Your own linkblog: the masthead plus every entry state — published, bare, foreign publication, draft — each handing Edit off to the docked ShareComposer.',
    components: ['LinkblogIntro', 'LinkblogEntry', 'ShareComposer'],
  },
  {
    slug: 'discussion',
    title: 'Discussion',
    description:
      'The merged Atmosphere discussion under an article: filter chips, the chronological stream of people, and the compose row — plus its resolving, empty, and unreachable states.',
    components: ['AtmospherePanel'],
  },
  {
    slug: 'article-end',
    title: 'End of an article',
    description:
      'The afterword under an article: links in it, the offer to connect it to a recent read, and the discussion, on one band. ?links=0 and ?connect=0 drop sections.',
    components: ['ReaderAfterword', 'SavedFromHere', 'ConnectToPrevious', 'AtmospherePanel'],
  },
  {
    slug: 'rooms',
    title: 'Rooms',
    description:
      'The search-and-pick field shared by the room opener and the article adder, plus the thumbnail fronting every row — a cover, a mosaic of what a room holds, and every rung of the fallback.',
    components: ['RoomCombo', 'RoomCover'],
  },
  {
    slug: 'feed',
    title: 'Feed surfaces',
    description:
      'Presentational feed pieces: filter popover, highlight popover, share-note box, and the welcome screen.',
    components: ['FilterPopover', 'HighlightPopover', 'ShareComposer', 'WelcomePage'],
  },
  {
    slug: 'pdf',
    title: 'PDF viewer',
    description:
      'The original-PDF view: pages drawn by PDF.js with a selectable text layer, lazy page drawing, and zoom.',
    components: ['PdfViewer'],
  },
];
