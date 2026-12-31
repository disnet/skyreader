import type { ChannelLabelFilter } from '$lib/utils/contentLabels';

/**
 * An optional feature whose OAuth permission is requested the first time the
 * reader uses it (progressive scopes), rather than at sign-in.
 */
export type ScopeFeature =
  | 'semble'
  | 'margin'
  | 'bookmarks'
  | 'linkblog'
  | 'pckt'
  | 'offprint'
  | 'feedback'
  | 'follows'
  | 'bskyBookmarks'
  | 'blueskyPost';

/** The reader-facing name of a scope feature, for "X needs your permission" copy. */
export const SCOPE_FEATURE_LABELS: Record<ScopeFeature, string> = {
  semble: 'Semble',
  margin: 'Margin',
  bookmarks: 'Your public bookmarks',
  linkblog: 'Your linkblog',
  pckt: 'pckt',
  offprint: 'Offprint',
  feedback: 'Feedback',
  follows: 'From your follows',
  bskyBookmarks: 'Your Bluesky bookmarks',
  blueskyPost: 'Posting to Bluesky',
};

/** The reader-facing name of Semble or Margin, for copy. */
export const integrationLabel = (kind: 'semble' | 'margin'): string => SCOPE_FEATURE_LABELS[kind];

/**
 * What a linked Shelf collection is linked to, for copy: "Semble", or
 * "your bookmarks tagged “toread”" for the reader's public bookmarks.
 */
export const shelfLinkLabel = (link: { provider: ShelfLinkProvider; tag?: string }): string =>
  link.provider === 'bookmarks'
    ? `your bookmarks tagged “${link.tag ?? ''}”`
    : integrationLabel(link.provider);

export interface User {
  did: string;
  handle: string;
  displayName?: string;
  avatarUrl?: string;
  pdsUrl: string;
  tier?: string;
  /**
   * Where `tier` came from. 'admin' and null are hand-granted (including every
   * pre-Polar supporter); the 'polar_' sources are paid plans, and only those
   * have a Polar customer behind them for the billing portal.
   */
  tierSource?: 'admin' | 'polar_order' | 'polar_subscription' | null;
  /** Tier the user keeps at no charge, whatever happens to a paid plan. */
  grantedTier?: string | null;
  limits?: {
    maxSubscriptions: number;
    /** Ceiling on total mirrored rows (active + parked); overflow stays on the PDS. */
    maxMirroredSubscriptions: number;
    maxUrlSavesPerMonth: number;
    /** A private newsletter email address (Supporter). */
    newsletterInbox?: boolean;
    /** Full-text search over everything read, saved and highlighted (Supporter). */
    fullTextSearch?: boolean;
    /** Reading PDFs, saved by URL or uploaded (Supporter). */
    pdfSaves?: boolean;
    /** Largest PDF upload, in bytes. */
    maxPdfUploadBytes?: number;
    /** Largest EPUB, uploaded or saved by link, in bytes. */
    maxEpubUploadBytes?: number;
    maxPdfUploadsPerMonth?: number;
    /** Total bytes of uploaded originals kept. */
    maxPdfStorageBytes?: number;
    /** How many saved searches the plan matches; 0 = none (Supporter). */
    maxSavedSearches?: number;
    /** Notes apps and reference managers kept in sync with highlights (Supporter). */
    liveIntegrations?: boolean;
    /** Saves the reader can Watch for updates (5 free, more for Supporters). */
    maxWatchedSaves?: number;
  };
  /**
   * The operator switch for full-text search in this environment. Search is
   * offered only when this and `limits.fullTextSearch` are both true.
   */
  searchEnabled?: boolean;
  /**
   * The operator switch for saved searches. A channel can carry a query only
   * when this is on and `limits.maxSavedSearches` is above zero.
   */
  savedSearchEnabled?: boolean;
}

export type SubscriptionSourceType =
  | 'rss'
  | 'atproto.documents'
  | 'atproto.collection'
  // Created server-side from mail to the reader's private address; see
  // $lib/utils/newsletters.ts.
  | 'email.newsletter'
  // The link posts the reader liked / bookmarked on Bluesky, gathered
  // server-side; see $lib/utils/bskySources.ts.
  | 'bsky.likes'
  | 'bsky.bookmarks'
  // A feed an AI app or script posts to, made server-side; see
  // $lib/utils/pushFeeds.ts.
  | 'push';

export interface Subscription {
  id?: number;
  rkey: string;
  feedUrl?: string; // Required for RSS, optional for AT Proto subscriptions
  title: string;
  siteUrl?: string;
  category?: string;
  tags: string[];
  createdAt: string;
  updatedAt?: string;
  localUpdatedAt: number;
  fetchStatus?: 'pending' | 'ready' | 'error';
  lastFetchedAt?: number;
  fetchError?: string;
  source?: 'manual' | 'opml';
  customTitle?: string; // User-set title override (synced to PDS)
  customIconUrl?: string; // User-set icon override (synced to PDS)
  sourceType?: SubscriptionSourceType; // Content source type; omitted = RSS
  subjectDid?: string; // AT Protocol account DID; required for atproto.* types
  collectionNsid?: string; // Collection NSID for atproto.collection (future)
  keepPrivate?: boolean; // Kept off the PDS though Atmospheric sync is on (lives on Skyreader only)
}

export interface Article {
  id?: number;
  subscriptionId: number;
  guid: string;
  url: string;
  title: string;
  author?: string;
  content?: string;
  summary?: string;
  imageUrl?: string;
  publishedAt: string;
  fetchedAt: number;
  // The archive dropped this item's body at ingest (over the per-item content
  // cap), so `content` here is absent or just the RSS summary. The reader
  // extracts the full text on demand when the card opens.
  contentTruncated?: boolean;
  // The opening of a truncated body (a few KB, cut at a safe boundary), kept by
  // the archive so the collapsed card previews the article itself. Never the
  // full body: `contentTruncated` still holds, and expanding fetches the rest.
  // Stripped from the in-memory copy like `content` (see toLightArticle).
  contentLead?: string;
  // Precomputed body stats. The full `content` HTML is dropped from the
  // in-memory copy of an article (see toLightArticle) to keep the heap small —
  // it stays in IndexedDB and is lazy-loaded on expand. These numbers let the
  // length/word-count features (sort-by-length, "long reads", read time) keep
  // working without holding every body in memory. Absent on un-lightened rows.
  contentLength?: number;
  wordCount?: number;
}

export interface ReadPosition {
  id?: number;
  rkey?: string;
  subscriptionRkey: string;
  articleGuid: string;
  articleUrl: string;
  articleTitle?: string;
  readAt: string;
  scrollPosition?: number;
  /** @deprecated use savesStore.isSaved() instead */
  starred: boolean;
}

// Unified social read position types
export type SocialItemType = 'document';

export interface SocialReadPosition {
  id?: number;
  rkey?: string;
  type: SocialItemType;
  itemUri: string;
  authorDid: string;
  itemUrl: string;
  itemTitle?: string;
  readAt: string;
}

// Leaflet content types for pub.leaflet.content format
export interface LeafletFacetIndex {
  byteStart: number;
  byteEnd: number;
}

export interface LeafletFacetFeature {
  $type: string;
  uri?: string; // for links
  did?: string; // for mentions
  // Footnotes travel inside the facet rather than as a block: the reference
  // point is a facet over a marker character in the block's plaintext, and the
  // footnote body rides along in contentPlaintext/contentFacets.
  footnoteId?: string;
  contentPlaintext?: string;
  contentFacets?: LeafletFacet[];
}

export interface LeafletFacet {
  index: LeafletFacetIndex;
  features: LeafletFacetFeature[];
}

export interface LeafletTextBlock {
  $type: 'pub.leaflet.blocks.text';
  plaintext: string;
  textSize?: 'default' | 'small' | 'large';
  facets?: LeafletFacet[];
}

export interface LeafletHeaderBlock {
  $type: 'pub.leaflet.blocks.header';
  plaintext: string;
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  facets?: LeafletFacet[];
}

export interface LeafletCodeBlock {
  $type: 'pub.leaflet.blocks.code';
  plaintext: string;
  language?: string;
}

export interface LeafletBlockquoteBlock {
  $type: 'pub.leaflet.blocks.blockquote';
  plaintext: string;
  facets?: LeafletFacet[];
}

export interface LeafletHorizontalRuleBlock {
  $type: 'pub.leaflet.blocks.horizontalRule';
}

export interface LeafletListItemContent {
  $type: 'pub.leaflet.blocks.text';
  plaintext: string;
  facets?: LeafletFacet[];
}

export interface LeafletListItemBlock {
  $type: 'pub.leaflet.blocks.unorderedList#listItem' | 'pub.leaflet.blocks.orderedList#listItem';
  content: LeafletListItemContent;
  children?: LeafletListItemBlock[];
  // The cross-type nested lists are whole *list* refs in the lexicon
  // (`pub.leaflet.blocks.orderedList` / `…unorderedList`), not item arrays — so the
  // nested list's own `startIndex` rides along. Read defensively as either shape:
  // an earlier reading of these as arrays silently dropped every mixed-type nest.
  orderedListChildren?: LeafletNestedList | LeafletListItemBlock[];
  unorderedListChildren?: LeafletNestedList | LeafletListItemBlock[];
  checked?: boolean;
}

/** A list nested under an item of the other kind: the list object, not its items. */
export interface LeafletNestedList {
  $type?: 'pub.leaflet.blocks.orderedList' | 'pub.leaflet.blocks.unorderedList';
  children?: LeafletListItemBlock[];
  startIndex?: number;
}

export interface LeafletUnorderedListBlock {
  $type: 'pub.leaflet.blocks.unorderedList';
  children: LeafletListItemBlock[];
}

export interface LeafletOrderedListBlock {
  $type: 'pub.leaflet.blocks.orderedList';
  children: LeafletListItemBlock[];
  startIndex?: number;
}

export interface LeafletImageBlock {
  $type: 'pub.leaflet.blocks.image';
  image: { ref: { $link: string }; mimeType: string };
  aspectRatio?: { width: number; height: number };
  alt?: string;
  fullBleed?: boolean;
  /** Display width in *pixels*, capped at the page width (lexicon: integer). */
  width?: number;
}

// Field names here are the lexicon's, not ours: `src` for the URL and
// `previewImage` for the card image. Both are what Leaflet writes and what its
// appview validates against, so a Skyreader-invented name would render blank on
// every card written by any other app.
export interface LeafletWebsiteBlock {
  $type: 'pub.leaflet.blocks.website';
  src: string;
  title?: string;
  description?: string;
  previewImage?: {
    ref: { $link: string };
    mimeType: string;
  };
}

export interface LeafletBskyPostBlock {
  $type: 'pub.leaflet.blocks.bskyPost';
  postRef: {
    uri: string;
    cid?: string;
  };
}

export interface LeafletPageBlock {
  $type: 'pub.leaflet.blocks.page';
  id: string;
  display?: 'full' | 'compact';
}

export interface LeafletGenericBlock {
  $type:
    | 'pub.leaflet.blocks.math'
    | 'pub.leaflet.blocks.button'
    | 'pub.leaflet.blocks.imageGallery'
    | 'pub.leaflet.blocks.iframe'
    | 'pub.leaflet.blocks.html'
    | 'pub.leaflet.blocks.standardSitePost'
    | 'pub.leaflet.blocks.standardSitePublication'
    | 'pub.leaflet.blocks.membersOnlyDelimiter'
    | 'pub.leaflet.blocks.poll'
    | 'pub.leaflet.blocks.postsList'
    | 'pub.leaflet.blocks.signup';
  tex?: string;
  text?: string;
  url?: string;
  html?: string;
  uri?: string;
  images?: unknown[];
  format?: string;
  /** `membersOnlyDelimiter`: who the rest of the document is for. */
  audience?: 'subscribers' | 'paid' | 'tiers';
}

// Union of all supported block types
export type LeafletBlock =
  | LeafletTextBlock
  | LeafletHeaderBlock
  | LeafletCodeBlock
  | LeafletBlockquoteBlock
  | LeafletHorizontalRuleBlock
  | LeafletUnorderedListBlock
  | LeafletOrderedListBlock
  | LeafletImageBlock
  | LeafletWebsiteBlock
  | LeafletBskyPostBlock
  | LeafletPageBlock
  | LeafletGenericBlock;

export interface LeafletBlockWrapper {
  block: LeafletBlock;
  alignment?: string;
}

export interface LeafletLinearDocument {
  $type: 'pub.leaflet.pages.linearDocument';
  id?: string;
  blocks: LeafletBlockWrapper[];
}

export interface LeafletContent {
  $type: 'pub.leaflet.content';
  pages: LeafletLinearDocument[];
  blobPages?: unknown;
  truncated?: boolean;
}

// pckt.blog content types for blog.pckt.content format
export interface PcktBlogFacetIndex {
  byteStart: number;
  byteEnd: number;
}

export interface PcktBlogFacetFeature {
  $type: string;
  uri?: string; // for links
  did?: string; // for didMention
}

export interface PcktBlogFacet {
  index: PcktBlogFacetIndex;
  features: PcktBlogFacetFeature[];
}

export interface PcktBlogTextBlock {
  $type: 'blog.pckt.block.text';
  plaintext: string;
  facets?: PcktBlogFacet[];
}

export interface PcktBlogHeadingBlock {
  $type: 'blog.pckt.block.heading';
  plaintext: string;
  level?: 1 | 2 | 3 | 4 | 5 | 6;
}

export interface PcktBlogHorizontalRuleBlock {
  $type: 'blog.pckt.block.horizontalRule';
}

export interface PcktBlogImageBlock {
  $type: 'blog.pckt.block.image';
  attrs: {
    alt?: string;
    src?: string;
    blob?: {
      $type: 'blob';
      ref: { $link: string };
      mimeType: string;
      size: number;
    };
    align?: 'left' | 'center' | 'right';
  };
}

export interface PcktBlogListItemBlock {
  $type: 'blog.pckt.block.listItem';
  content?: PcktBlogBlock[];
}

export interface PcktBlogOrderedListBlock {
  $type: 'blog.pckt.block.orderedList';
  attrs?: {
    start?: number;
  };
  content?: PcktBlogListItemBlock[];
}

export interface PcktBlogBlockquoteBlock {
  $type: 'blog.pckt.block.blockquote';
  content?: PcktBlogBlock[];
}

export interface PcktBlogTableCellBlock {
  $type: 'blog.pckt.block.tableCell' | 'blog.pckt.block.tableHeader';
  attrs?: {
    colspan?: number;
    rowspan?: number;
    colwidth?: number[];
  };
  content?: PcktBlogBlock[];
}

export interface PcktBlogTableRowBlock {
  $type: 'blog.pckt.block.tableRow';
  content?: PcktBlogTableCellBlock[];
}

export interface PcktBlogTableBlock {
  $type: 'blog.pckt.block.table';
  content?: PcktBlogTableRowBlock[];
}

// pckt puts a tiptap-shaped `attrs` bag on some blocks (image, ordered list,
// table cells) but not on these three, which carry their fields at the top level
// — in its published lexicons and in the posts its editor writes alike.
export interface PcktBlogBlueskyEmbedBlock {
  $type: 'blog.pckt.block.blueskyEmbed';
  postRef?: {
    uri: string;
    cid: string;
  };
}

export interface PcktBlogIframeBlock {
  $type: 'blog.pckt.block.iframe';
  url?: string;
  height?: number;
}

export interface PcktBlogWebsiteBlock {
  $type: 'blog.pckt.block.website';
  src?: string;
  title?: string;
  description?: string;
  previewImage?: string;
}

// Union of all supported pckt.blog block types
export type PcktBlogBlock =
  | PcktBlogTextBlock
  | PcktBlogHeadingBlock
  | PcktBlogHorizontalRuleBlock
  | PcktBlogImageBlock
  | PcktBlogListItemBlock
  | PcktBlogOrderedListBlock
  | PcktBlogBlockquoteBlock
  | PcktBlogTableCellBlock
  | PcktBlogTableRowBlock
  | PcktBlogTableBlock
  | PcktBlogBlueskyEmbedBlock
  | PcktBlogIframeBlock
  | PcktBlogWebsiteBlock;

export interface PcktBlogContent {
  $type: 'blog.pckt.content';
  items: PcktBlogBlock[];
}

// Offprint content types for app.offprint.content format
export interface OffprintFacetFeature {
  $type: string;
  uri?: string;
  did?: string;
  handle?: string;
  color?: string;
  title?: string;
  siteName?: string;
}

export interface OffprintFacet {
  index: { byteStart: number; byteEnd: number };
  features: OffprintFacetFeature[];
}

export interface OffprintTextBlock {
  $type: 'app.offprint.block.text';
  plaintext: string;
  facets?: OffprintFacet[];
  textAlign?: 'left' | 'center' | 'right';
}

export interface OffprintHeadingBlock {
  $type: 'app.offprint.block.heading';
  plaintext: string;
  facets?: OffprintFacet[];
  textAlign?: 'left' | 'center' | 'right';
  level: 1 | 2 | 3;
}

export interface OffprintBlockquoteBlock {
  $type: 'app.offprint.block.blockquote';
  content: (OffprintTextBlock | OffprintHeadingBlock)[];
}

export interface OffprintCalloutBlock {
  $type: 'app.offprint.block.callout';
  plaintext: string;
  facets?: OffprintFacet[];
  emoji?: string;
  color?: string;
}

export interface OffprintListItemContent {
  plaintext: string;
  facets?: OffprintFacet[];
}

export interface OffprintListItem {
  content: OffprintListItemContent;
  children?: OffprintListItem[];
}

export interface OffprintBulletListBlock {
  $type: 'app.offprint.block.bulletList';
  children: OffprintListItem[];
}

export interface OffprintOrderedListBlock {
  $type: 'app.offprint.block.orderedList';
  start?: number;
  children: OffprintListItem[];
}

export interface OffprintTaskItem {
  checked: boolean;
  content: OffprintListItemContent;
  children?: OffprintTaskItem[];
}

export interface OffprintTaskListBlock {
  $type: 'app.offprint.block.taskList';
  children: OffprintTaskItem[];
}

export interface OffprintCodeBlockBlock {
  $type: 'app.offprint.block.codeBlock';
  code: string;
  language?: string;
  showLineNumbers?: boolean;
}

export interface OffprintHorizontalRuleBlock {
  $type: 'app.offprint.block.horizontalRule';
}

export interface OffprintImageBlock {
  $type: 'app.offprint.block.image';
  // Offprint names the blob `image`, not `blob` — matching Leaflet's shape.
  image: { ref: { $link: string }; mimeType: string; size?: number };
  alt?: string;
  // A percentage of Offprint's own content column, e.g. '52%'.
  width?: string;
  caption?: string;
  captionFacets?: OffprintFacet[];
  alignment?: 'left' | 'center' | 'right';
  aspectRatio?: { width: number; height: number };
}

export interface OffprintImageGridImage {
  image?: { ref: { $link: string }; mimeType: string; size?: number };
  blob?: { ref: { $link: string }; mimeType: string; size?: number };
  alt?: string;
  aspectRatio?: { width: number; height: number };
}

export interface OffprintImageGridBlock {
  $type: 'app.offprint.block.imageGrid';
  images: OffprintImageGridImage[];
  caption?: string;
  gridRows?: number;
  aspectRatio?: 'landscape' | 'portrait' | 'square' | 'mosaic';
}

export interface OffprintImageCarouselBlock {
  $type: 'app.offprint.block.imageCarousel';
  images: OffprintImageGridImage[];
  caption?: string;
  autoplay?: boolean;
  interval?: number;
}

export interface OffprintImageDiffBlock {
  $type: 'app.offprint.block.imageDiff';
  images: [OffprintImageGridImage, OffprintImageGridImage];
  labels?: [string, string];
  caption?: string;
  width?: string;
  alignment?: 'left' | 'center' | 'right';
}

// Offprint's link card. The one Offprint block a Skyreader linkblog writes
// itself, and the shape every shared article takes on an Offprint publication.
export interface OffprintWebBookmarkBlock {
  $type: 'app.offprint.block.webBookmark';
  href: string;
  title: string;
  description?: string;
  siteName?: string;
  // Open Graph image, stored as a blob on the author's PDS.
  preview?: { ref: { $link: string }; mimeType: string; size?: number };
}

// An oEmbed-style embed (YouTube, Vimeo, and anything else with an embed URL).
// `embedUrl` is the iframe source; `href` is the canonical page, used for the
// link-card fallback when the provider is not one we frame.
export interface OffprintWebEmbedBlock {
  $type: 'app.offprint.block.webEmbed';
  href: string;
  embedUrl?: string;
  title?: string;
  description?: string;
  siteName?: string;
  alignment?: 'left' | 'center' | 'right';
  preview?: { ref: { $link: string }; mimeType: string; size?: number };
}

export interface OffprintBlueskyPostBlock {
  $type: 'app.offprint.block.blueskyPost';
  post: { uri: string; cid?: string };
}

export interface OffprintButtonBlock {
  $type: 'app.offprint.block.button';
  text: string;
  href: string;
  caption?: string;
  alignment?: 'left' | 'center' | 'right';
}

export interface OffprintMathBlock {
  $type: 'app.offprint.block.mathBlock';
  tex: string;
}

// Union of all supported Offprint block types
export type OffprintBlock =
  | OffprintTextBlock
  | OffprintHeadingBlock
  | OffprintBlockquoteBlock
  | OffprintCalloutBlock
  | OffprintBulletListBlock
  | OffprintOrderedListBlock
  | OffprintTaskListBlock
  | OffprintCodeBlockBlock
  | OffprintHorizontalRuleBlock
  | OffprintImageBlock
  | OffprintImageGridBlock
  | OffprintImageCarouselBlock
  | OffprintImageDiffBlock
  | OffprintWebBookmarkBlock
  | OffprintWebEmbedBlock
  | OffprintBlueskyPostBlock
  | OffprintButtonBlock
  | OffprintMathBlock;

export interface OffprintContent {
  $type: 'app.offprint.content';
  // Absent on a long post, which offloads its block list to `blob`. The backend
  // inflates that at ingest; until it has, the record carries no blocks.
  items?: OffprintBlock[];
  blob?: unknown;
  // Set by the backend when an inflated body was cut to fit a D1 row.
  truncated?: boolean;
}

// Greengale content types for app.greengale.document format (markdown-based)
export interface GreengaleBlobRef {
  name: string;
  cid: string;
  mimeType?: string;
}

export interface GreengaleContent {
  $type: 'app.greengale.document';
  markdown: string;
  blobs?: GreengaleBlobRef[];
}

// markpub content (https://markpub.at/) — an interop wrapper for embedding
// Markdown into a standard.site document. The body lives at `text.markdown`;
// `textBlob`/`facets` are optional overlays Skyreader doesn't currently consume.
export interface MarkpubText {
  $type?: 'at.markpub.text';
  markdown: string;
  textBlob?: { ref?: { $link: string }; mimeType?: string; size?: number };
  facets?: unknown[];
  lenses?: unknown[];
}

export interface MarkpubContent {
  $type: 'at.markpub.markdown';
  text: MarkpubText;
  flavor?: 'gfm' | 'commonmark' | string;
  renderingRules?: string;
  extensions?: string[];
  frontMatter?: unknown[];
}

export interface SocialDocument {
  id?: number;
  authorDid: string;
  recordUri: string;
  siteUri: string;
  title: string;
  publishedAt: string;
  path?: string;
  description?: string;
  coverImageCid?: string;
  textContent?: string;
  bskyPostUri?: string;
  // Precomputed word count. The flat `textContent` is dropped from the in-memory
  // copy (see toLightDocument) — it duplicates the structured `content` body and
  // is only used for word count + an unrecognized-format render fallback. This
  // keeps the count available without holding every body's text in memory.
  wordCount?: number;
  tags?: string[];
  // The writer's self-labels (`ai-generated`, `sexual`, …); see utils/contentLabels.ts.
  labels?: string[];
  updatedAt?: string;
  canonicalUrl?: string;
  content?:
    | LeafletContent
    | PcktBlogContent
    | OffprintContent
    | GreengaleContent
    | MarkpubContent
    | unknown; // Open union for future content types
  indexedAt?: string;
  createdAt: string;
  siteIcon?: string;
  // External resource refs (RFC-8288-style). A linkblog "link post" carries the
  // shared article's https URL here (rel: 'related'); see utils/linkPost.ts.
  links?: Array<{ uri: string; rel?: string }>;
  // Present when this document is a Standard Reader "Collection" — a curated
  // magazine edition of other documents. The proxy resolves each item to a
  // preview; the river renders an edition card, opening into the edition reader.
  readerCollection?: ReaderCollection;
  // Per-user read state stamped onto the document batch response by the backend
  // (inline read annotation, keyed by recordUri). Consumed additively on merge.
  read?: boolean;
  // Skyreader's provenance marker (a constant URL) on a link post it wrote. A
  // linkblog connected to an existing publication shares that publication with
  // whatever its home app publishes there, so this is what separates a share from
  // someone's essay — see isSkyreaderShare in utils/linkPost.
  skyreaderLinkblog?: string;
  // The author opted into the trailing "Posted from skyreader.app" line. Note
  // parsers exclude that block by this flag rather than by string match alone, so
  // an author whose own last line reads exactly that keeps their words.
  skyreaderAttribution?: boolean;
}

// A single curated piece in a Collection, resolved by the proxy to a renderable
// preview (the curator's `note` + the referenced document's metadata). A failed
// resolution degrades to note + raw `document` URI with the previews absent.
export interface ReaderCollectionItem {
  /** The referenced document's at:// URI (or a raw https URL for loose links). */
  document: string;
  /** The curator's blurb for this piece (markdown). */
  note?: string;
  authorDid?: string;
  title?: string;
  description?: string;
  canonicalUrl?: string;
  siteIcon?: string;
  /** The referenced document's publication name (e.g. "Alex's Blog"), shown as
   *  the source label in the magazine TOC. Falls back to hostname in the UI. */
  sourceName?: string;
  publishedAt?: string;
}

// A publication's `basicTheme` palette — accent/background/foreground colors as
// raw RGB triples (from `site.standard.publication.basicTheme`), used to paint
// the optional magazine view of a curated edition.
export interface BasicTheme {
  accent?: { r: number; g: number; b: number };
  background?: { r: number; g: number; b: number };
  foreground?: { r: number; g: number; b: number };
  accentForeground?: { r: number; g: number; b: number };
}

// Google Font family names for a collections publication's typography
// (app.standard-reader.publicationTheme), honored by the magazine view.
export interface PublicationFonts {
  title?: string;
  body?: string;
}

// A curated edition: an editorial intro, an ordered list of pieces with notes,
// and a closing colophon. `editorial`/`colophon` bodies are GFM markdown.
// `publicationName`/`theme`/`fonts`/`authorHandle` describe the edition's own
// publication and drive the themed magazine masthead.
export interface ReaderCollection {
  editorial?: { title?: string; body?: string };
  colophon?: { body?: string };
  items: ReaderCollectionItem[];
  publicationName?: string;
  theme?: BasicTheme;
  fonts?: PublicationFonts;
  authorHandle?: string;
}

// Profile info fetched from Bluesky
export interface BlueskyProfile {
  did: string;
  handle: string;
  displayName?: string;
  avatar?: string;
}

// A person with a Skyreader linkblog, surfaced by discovery (Phase 6).
export interface LinkblogPerson {
  did: string;
  handle: string | null;
  displayName?: string;
  avatar?: string;
  // The publication to subscribe to (at://did/site.standard.publication/skyreader-links).
  publicationUri: string;
  // The public linkblog page — used as the subscription's siteUrl.
  // Null when the author turned their Skyreader page off — there's no public page
  // to link to (adding them still works, that goes through `publicationUri`).
  blogUrl: string | null;
  // Whether the current user already follows this person on Bluesky.
  isFollow: boolean;
}

// A standard.site publication owned by someone you follow on Bluesky, surfaced
// by /discover's "people you follow" scan. A single account may have several.
export interface FollowingPublication {
  did: string;
  handle: string | null;
  displayName?: string;
  avatar?: string;
  // What kind of source this is: a standard.site publication on their PDS, or a
  // web feed found at their domain handle, a link on their Bluesky or Sifa
  // profile, or a site linked from their bio.
  // Absent on rows cached before web feeds were discovered: a publication.
  kind?: 'publication' | 'feed';
  // Where the feed's site came from (kind 'feed' only).
  siteSource?: 'handle' | 'profile' | 'bluesky' | 'sifa';
  // The row's key: the publication record to subscribe to
  // (at://did/site.standard.publication/<rkey>), or for kind 'feed' the feed URL.
  publicationUri: string;
  name: string;
  description?: string;
  iconUrl?: string;
  // The publication's public website — used as the subscription's siteUrl.
  url: string;
}

// A locally-tracked linkblog share (Phase 1). Sharing an article now writes a
// site.standard.document to the user's skyreader-links publication; we keep a
// local record keyed by the external article URL so the share button can show
// "shared" state and support un-sharing. (Authoritative reconciliation from the
// PDS arrives in Phase 2, once the proxy surfaces the document's `links`.)
export interface LinkblogShare {
  id?: number;
  rkey: string;
  recordUri?: string;
  articleUrl: string;
  articleTitle?: string;
  note?: string;
  createdAt: string;
}

// One block of a share draft. The composer edits a share as an ordered list of
// commentary text and quoted passages; quotes serialize to the `> ` Markdown
// subset the linkblog write path already speaks (see utils/shareNote.ts).
export interface ShareDraftBlock {
  kind: 'text' | 'quote';
  text: string;
}

// An unposted draft of a linkblog share, keyed by the external article URL —
// the same key the linkblog dedups on. Carries enough article metadata to post
// the share later without the original Article object (so a draft can be
// resumed from the drafts list long after the feed item is gone).
//
// Stored privately on the Skyreader servers and cached in IndexedDB, so a draft
// started on one device can be finished on another. It stays private until the
// user posts it — nothing about a draft is public, and none of it goes to the
// PDS. `updatedAt` (ms) is the clock the cross-device merge resolves on.
export interface ShareDraft {
  articleUrl: string; // primary key
  articleTitle?: string;
  articleAuthor?: string;
  articleSummary?: string;
  articleImage?: string;
  articlePublishedAt?: string;
  /** at:// URI of the source document when the share is a quote-reshare. */
  repostUri?: string;
  /** The item key highlights are stored under (guid / recordUri), for the quote picker. */
  itemKey?: string;
  blocks: ShareDraftBlock[];
  createdAt: number;
  updatedAt: number;
}

// One draft row as the server hands it back. `serverUpdatedAt` is the server's
// second-resolution clock and is only a delta cursor — never a merge input; the
// merge resolves on the client ms clock inside `draft.updatedAt`. A tombstone
// (`deletedAt` set) carries no body: it says a draft died, not what it said.
export interface RemoteShareDraft {
  articleUrl: string;
  draft: ShareDraft | null;
  clientUpdatedAt: number;
  createdAt: number;
  serverUpdatedAt: number;
  deletedAt: number | null;
}

// Constellation social context for a single link post (Phase 3). Adornment only;
// best-effort, and degrades to zero. "Who else linked this article" used to ride
// along here — the discussion surface owns that question now (MentionLaneEntry),
// across every lane rather than standard.site alone.
export interface SocialContextResult {
  key: string;
  quoteCount: number;
}

// One source lane of network-wide mentions for an article (Phase 5): a kind of
// reference (linkblog note / Leaflet comment / Bluesky post / margin.at highlight / Semble save)
// with its honest verb and a distinct-DID count. `capped` marks a count that hit
// the lookup page cap and is a lower bound.
export interface MentionLane {
  lane: 'linkblog' | 'leaflet' | 'bluesky' | 'margin' | 'semble';
  label: string;
  verb: string;
  noun: string;
  icon: string;
  count: number;
  capped: boolean;
}

// The network-wide mention breakdown for one article URL (Phase 5). `total` is
// the distinct-DID union across all lanes; `lanes` are non-empty lanes in
// priority order (the lead lane is lanes[0]). Adornment only — degrades to
// total 0 / empty lanes.
export interface ArticleMentions {
  url: string;
  total: number;
  lanes: MentionLane[];
  // A background enrichment is still running for this URL, so these counts may
  // grow. Drives the store's re-poll — a non-zero total is not proof the answer
  // is settled (a URL's Leaflet lane can arrive after its Bluesky one).
  pending?: boolean;
}

// One resolved reference inside a lane (Phase 5 "see existing items"): a person
// who referenced this URL via that lane, with their note/snippet and a link out
// to the actual post / card / highlight. Lazily resolved on lane expand — off
// the always-on counts path, since it costs a per-record PDS fetch. `note` and
// `url` are best-effort and degrade to null per lane / per record.
export interface MentionLaneEntry {
  did: string;
  handle: string | null;
  // The author's name + avatar, resolved from their app.bsky.actor.profile
  // record proxy-side. Both null when they have no profile record — the
  // discussion falls back to a monogram and the handle.
  displayName: string | null;
  avatar: string | null;
  // When the reference itself was written (ISO). The merged discussion sorts on
  // it; entries without one sort last.
  createdAt: string | null;
  note: string | null;
  url: string | null;
  // Named Semble collection(s) the saver filed the card into, each with a link
  // to its public Semble page where resolvable. Semble lane only; empty
  // elsewhere. Adornment — degrades to an empty list.
  collections: SembleCollectionRef[];
  // margin.at lane only: the annotation's motivation as a past-tense verb
  // ('highlighted' / 'commented' / …), and the highlighted passage it targets
  // (distinct from the user's comment in `note`). Null for other lanes.
  verb: string | null;
  quote: string | null;
  // Likes on the reference itself — the merged discussion's sort key. Bluesky
  // lane only (no other network publishes a per-reference count) and
  // best-effort even there: null when the appview didn't answer, and absent
  // entirely from a payload an older proxy cached. Adornment, so a missing
  // count ranks as 0 rather than failing anything.
  likeCount: number | null;
}

export interface CommunityHighlightNote {
  did: string;
  handle: string | null;
  displayName: string | null;
  avatar: string | null;
  createdAt: string | null;
  motivation: string | null;
  note: string | null;
  selector: TextQuoteSelector;
}

// One named Semble collection a card was filed into (see MentionLaneEntry).
export interface SembleCollectionRef {
  name: string;
  url: string | null;
}

export interface SembleAuthor {
  did: string;
  handle: string;
  name: string | null;
  avatarUrl: string | null;
}
export interface SembleContext {
  stats: {
    saves: number;
    notes: number;
    collections: number;
    connections: { total: number; incoming: number; outgoing: number };
  } | null;
  notes: Array<{ id: string; text: string; author: SembleAuthor; createdAt: string | null }>;
  collections: Array<{
    id: string;
    name: string;
    url: string | null;
    author: { did: string; handle: string };
  }>;
  connections: Array<{
    id: string;
    direction: 'out' | 'in';
    type: string | null;
    note: string | null;
    curator: SembleAuthor;
    createdAt: string | null;
    other: {
      url: string;
      title: string | null;
      description: string | null;
      siteName: string | null;
      imageUrl: string | null;
    };
  }>;
  similar?: Array<{
    url: string;
    title: string | null;
    /** Optional: the proxy deploys separately and caches bundles ~5 min, so
     *  payloads predating the field still arrive. */
    description?: string | null;
    siteName: string | null;
    saveCount: number;
  }>;
  truncated: { savers: boolean; notes: boolean; collections: boolean; connections: boolean };
  incomplete: boolean;
  source: 'semble-api' | 'constellation-fallback';
  /** This URL's card page on semble.so — the page these counts were read from.
   *  Built by the feed proxy; null when the URL couldn't be normalized. */
  cardUrl: string | null;
}

// An in-app notification (currently only @mention-on-a-share). `actor*` fields
// are the sharer who mentioned you; `sourceUri` is the mentioning
// site.standard.document; `title` is the shared article's title. Sourced
// client-side from Constellation (see services/mentions.ts); `id` is the
// stable source URI.
export interface SkyNotification {
  id: string;
  /**
   * 'mention' comes from Constellation; the two 'feedback-*' kinds are diffed
   * from the reader's own posts on the userinput.app board; 'update' is a Dev
   * Log post ("New in Skyreader").
   */
  type: 'mention' | 'feedback-status' | 'feedback-reply' | 'update' | string;
  actorDid: string;
  actorHandle: string | null;
  actorDisplayName: string | null;
  actorAvatar: string | null;
  sourceUri: string;
  canonicalUrl: string | null;
  title: string | null;
  /**
   * What happened, for a notification whose subject is a thing rather than a
   * person: "Now planned", "2 new replies". Absent on a mention, where the
   * actor is the headline.
   */
  detail?: string;
  createdAt: number;
  seen: boolean;
}

// The user's linkblog publication metadata (site.standard.publication), as
// returned by the backend. `exists` is false when the publication hasn't been
// created yet (first share creates it lazily).
export interface LinkblogPublication {
  uri: string;
  url: string;
  name: string;
  description?: string;
  iconUrl?: string;
  exists: boolean;
  external: boolean;
  format: 'leaflet' | 'pckt' | 'offprint' | 'markpub';
  disabled: boolean;
  // The user turned off the Skyreader-hosted page at `url`. Only ever true with a
  // connected publication, which has a public site of its own; `url` still says
  // where the page would be, so the choice can be undone.
  pageHidden: boolean;
  // For a connected publication only: its own site (e.g. https://leaflet.pub/…).
  // Informational — `url` above is always the Skyreader linkblog page, which
  // renders the connected publication's link posts too.
  externalUrl?: string;
  // How this user's link posts are written where other people read them: whether
  // the post title is decorated (so a share doesn't read as a repost of the
  // article) and where the article's link card sits among the note's blocks.
  formatting: LinkblogFormatting;
}

export interface LinkblogFormatting {
  /** 🔗 <title> | “<title>” | the article title verbatim. */
  titleStyle: 'link' | 'quoted' | 'plain';
  /** After the opening quote | first | last. */
  cardPosition: 'context' | 'top' | 'bottom';
}

// One publication the user could publish their links to, as offered by
// GET /api/linkblog/publications. Everything past `isDefault` is descriptive —
// it exists so the picker can say what a publication actually is instead of
// showing a bare name.
export interface LinkblogPublicationChoice {
  uri: string;
  rkey: string;
  name: string;
  description?: string;
  url?: string;
  isDefault: boolean;
  /** Which standard.site app this publication belongs to, when we can tell. */
  appId?: string;
  appLabel?: string;
  /** The content format that app's posts use — pre-selected on connect. */
  detectedFormat?: LinkblogPublication['format'];
  /**
   * True when that app reads only its own content type (Leaflet, pckt,
   * Offprint), so `detectedFormat` is the one format that renders there and the
   * picker states it instead of offering a choice. The backend enforces it too.
   */
  formatLocked?: boolean;
  /**
   * False when this publication's app can't host a Skyreader linkblog at all —
   * pckt renders only the posts it wrote itself, so ours would land in the repo
   * and never show. Listed anyway, but the picker offers it disabled with
   * `unsupportedReason`; the connect endpoint refuses it too.
   */
  supported?: boolean;
  /** Why it can't be connected, in the user's terms. */
  unsupportedReason?: string;
  /** How many documents already live in this publication (capped by the scan). */
  posts?: number;
}

export interface ParsedFeed {
  title: string;
  description?: string;
  siteUrl?: string;
  imageUrl?: string;
  items: FeedItem[];
  fetchedAt: number;
  // Set only when the crawler currently considers this feed broken. A single-feed
  // read is served from the archive, so it can succeed (with stale items) for a
  // feed that has been failing to crawl for days — this is what says so.
  // Timestamps are unix ms.
  health?: {
    errorCount: number;
    error?: string;
    lastErrorAt?: number;
    nextRetryAt?: number;
    lastFetchedAt?: number;
  };
}

export interface FeedItem {
  guid: string;
  url: string;
  title: string;
  author?: string;
  content?: string;
  summary?: string;
  imageUrl?: string;
  publishedAt: string;
  // Per-user read state stamped onto the batch fetch response by the backend
  // (inline read annotation). Consumed additively on merge, then discarded — it
  // is not an Article column. Absent on un-annotated responses.
  read?: boolean;
  // The stored body exceeded the archive's per-item content cap and was dropped
  // at ingest; the reader falls back to on-demand extraction for full text.
  contentTruncated?: boolean;
  // The dropped body's opening, for the collapsed card's preview (Article.contentLead).
  contentLead?: string;
}

// Combined feed item for unified "all" view
export type CombinedFeedItem =
  | { type: 'article'; item: Article; date: string }
  | { type: 'document'; item: SocialDocument; date: string }
  | { type: 'link'; item: FollowLink; date: string }
  | { type: 'saved'; item: SavedItem; date: string };

/**
 * Auto-update rule for a channel. When set, sourceKeys are automatically
 * recomputed when subscriptions change.
 */
export type ChannelAutoRule =
  | { type: 'category'; value: string }
  | { type: 'subscriptionTag'; value: string }
  | { type: 'domain'; patterns: string[] }
  | { type: 'people' }
  | { type: 'frequency'; threshold: 'high' | 'low' }
  | { type: 'longReads'; minLength: number }
  | { type: 'recent'; withinDays: number };

export type SavedSourceType = 'url' | 'feed' | 'document' | 'upload';
export type DateAddedPreset = 'last-week' | 'last-month' | 'last-3-months' | 'last-year';
export type ReadingLengthFilter = 'quick' | 'medium' | 'long';
export type SortOrder =
  | 'newest'
  | 'oldest'
  | 'published-newest'
  | 'published-oldest'
  | 'shortest'
  | 'longest'
  | 'domain-asc'
  | 'domain-desc'
  // Feed channels with the follows source: most shared by your follows first.
  | 'popular';

/**
 * A part of the Library a channel can take in beside its feeds: every save, or
 * just the Shelf. An archived save reads as read, so an unread channel shows the
 * Queue. Opt-in, a separate axis from sourceMode/sourceKeys, so Everything and
 * every older channel keep meaning what they did.
 */
export type LibrarySource = 'saves' | 'shelf';

export const LIBRARY_SOURCES: readonly LibrarySource[] = ['saves', 'shelf'];

export interface FilteredView {
  id?: number;
  uuid: string;
  name: string;
  // 'feed' (default). 'saved' is the old Saved channel, folded into a channel of
  // your saves as it loads (utils/savesChannel.ts).
  mode?: 'feed' | 'saved';
  // Unified source filter (new format) — applies to feed-mode channels
  sourceMode?: 'all' | 'include' | 'exclude';
  sourceKeys?: string[];
  // Auto-update rule: when set, sourceKeys are kept in sync with subscriptions
  autoRule?: ChannelAutoRule;
  // A channel of your saves: filter by save source type (url, feed, document, upload)
  savedSourceFilter?: SavedSourceType[];
  // A channel of your saves: its other save filters
  savedDateFilter?: DateAddedPreset;
  savedReadingLength?: ReadingLengthFilter[];
  savedDomainFilter?: string[];
  /** Feed-mode channels: the parts of the Library it takes in too; absent = none. */
  librarySources?: LibrarySource[];
  /**
   * A saved search: the channel holds what this query matched across its
   * sources, served by GET /api/channels/:uuid/items rather than filtered here.
   * Same syntax as search. Feed-mode channels only; empty or absent = none.
   * See docs/plans/SAVED_SEARCH_CHANNELS.md.
   */
  query?: string;
  /**
   * Leave out, or keep only, items carrying these content labels
   * (utils/contentLabels.ts). Feed-mode channels; absent = no label rule.
   */
  labelFilter?: ChannelLabelFilter;
  /**
   * Worth a nudge: inside an atworkplace workspace, this channel's unread count
   * goes on the shell's badge for the account. Absent = not counted.
   */
  nudge?: boolean;
  // Legacy fields (kept for backward compat with existing IndexedDB records)
  showArticles?: boolean;
  showShares?: boolean;
  showDocuments?: boolean;
  feedMode?: 'none' | 'all' | 'include' | 'exclude';
  feedIds?: number[];
  accountMode?: 'none' | 'all' | 'include' | 'exclude';
  accountDids?: string[];
  readFilter: 'all' | 'unread' | 'read';
  sortOrder: SortOrder;
  tagFilter?: string[];
  /** Legacy: folded into sourceKeys (utils/sourceFilter.ts). Kept only by smart channels. */
  typeFilter?: SubscriptionSourceType[];
  /** Which meaning sourceMode/sourceKeys were saved under (CHANNEL_FILTER_VERSION). */
  filterVersion?: number;
  createdAt: number;
  updatedAt: number;
  position: number;
}

/** Alias for FilteredView — use Channel in new code. */
export type Channel = FilteredView;

export interface ItemTags {
  itemKey: string;
  tags: string[];
  itemType: ItemLabelType;
}

export type ItemLabelType = 'article' | 'document' | 'saved';

export interface SavedItem {
  rkey: string;
  uri: string;
  url: string;
  title: string | null;
  author: string | null;
  description: string | null;
  content: string | null;
  contentType: string | null;
  domain: string | null;
  image: string | null;
  wordCount: number | null;
  publishedAt: string | null;
  savedAt: string;
  // 'upload': a PDF or EPUB the reader uploaded. It has no URL; its original file is
  // served to them at savedFileUrl(rkey) ($lib/services/api).
  source?: 'url' | 'feed' | 'document' | 'upload';
  itemGuid?: string;
  // Server stamp of the last in-place edit (e.g. an extension re-save that
  // upgraded the body); null/absent when never edited since the save. A cached
  // body whose updatedAt differs from the server's is stale.
  updatedAt?: string | null;
  // The article the reader was in when they saved this link out of it (the
  // reader's link menu); absent for a save made any other way, or before this
  // was kept. Private to Skyreader, like the save.
  savedFromUrl?: string | null;
  savedFromTitle?: string | null;
  // The link as it was clicked when the server saved this under the article's
  // own address instead: a newsletter's click tracking, a shortener, a mail
  // client's wrapper. Matched like `url`, so that link still reads as saved.
  originalUrl?: string | null;
  // The app it was imported from, if any: imports aren't counted against the
  // monthly saves. Absent on rows cached before it was sent.
  importedFrom?: string | null;
  // The DOI the page declared in its <head> when it was saved, if any: with a
  // DOI in the URL, it's what tells a paper's versions apart from other saves
  // (utils/paperVersions.ts). Absent on rows cached before it was sent.
  doi?: string | null;
  // A book's cover picture (its path in the EPUB), read off its body when the
  // in-memory list drops it (saves store toLightSaved); never sent by the server.
  coverPath?: string | null;
  // When the reader last opened it on this device (ms). Local only: it decides
  // which saves keep their text in the capped body cache (saves store).
  openedAt?: number;
  // Its text was dropped from that cache on purpose (local only): nothing
  // fetches it back in the background; opening the save does.
  bodyEvicted?: boolean;
}

// A reader's own edit of a save's metadata (PATCH /api/saved/:rkey). A field
// left out is untouched; null clears it. The title can't be cleared.
export interface SavedMetadataEdit {
  title?: string;
  author?: string | null;
  description?: string | null;
  publishedAt?: string | null;
}

// Semble connections other people drew off one save (GET /api/saved/connections).
// Only saves with at least one appear. Times are ms.
export interface SavedConnectionActivity {
  rkey: string;
  /** Connections since the reader last looked, or since they saved it. */
  unseen: number;
  latestAt: number;
  /** When the reader last looked, or null if never. */
  seenAt: number | null;
  /** The newest few of the unseen connections, newest first. */
  newest: SavedConnectionDetail[];
}

// One connection someone else drew off a save, for the Shelf's New connections.
export interface SavedConnectionDetail {
  uri: string;
  curatorDid: string;
  /** 'out': the save is the connection's source; 'in': its target. */
  direction: 'out' | 'in';
  otherUrl: string;
  type: string | null;
  note: string | null;
  /** When Skyreader saw it (ms), which is what "new" goes by. */
  indexedAt: number;
}

/** One work citing a paper, as the discussion's Cited by tab shows it (from OpenAlex). */
export interface CitingWork {
  title: string;
  /** The first few authors. */
  authors: string[];
  /** How many more authors there are. */
  moreAuthors: number;
  year: number | null;
  /** The journal, conference or repository. */
  venue: string | null;
  doi: string | null;
  /** Where to read it: its doi.org link, else its OpenAlex page. */
  url: string;
  /** How often it's been cited itself. */
  citedBy: number;
}

/** `GET /api/papers/citations?doi=`: the works citing a paper. */
export interface PaperCitations {
  doi: string;
  /** Every work OpenAlex knows citing it. */
  total: number;
  /** The most-cited of them, up to ten. */
  works: CitingWork[];
  /** All of them on openalex.org. */
  allUrl: string | null;
  fetchedAt: number;
}

// A save the reader watches for updates (GET /api/saved/watches): new
// mentions daily, new citations weekly. See docs/plans/SAVE_WATCHES.md.
export interface SaveWatch {
  rkey: string;
  watchedAt: number;
  /** When the reader last cleared its updates, or null if never. */
  seenAt: number | null;
  /** Updates since the last clear (or since watching). */
  unseen: number;
  latestAt: number | null;
  /** The newest few unseen updates, newest first. */
  events: WatchEvent[];
  /** Whether it has a DOI, so citations are checked too. */
  citations: boolean;
}

/** The mention lanes a watch reports (the feed proxy's lane ids). */
export type WatchedLane = 'bluesky' | 'leaflet' | 'linkblog' | 'margin';

export interface WatchEvent {
  kind: 'mentions' | 'citations';
  lane: WatchedLane | null;
  /** How many more people (mentions) or citing works (citations). */
  count: number;
  /** A few of them, newest first. */
  detail: WatchEventDetail[];
  /** When the check found it (ms). */
  at: number;
}

export interface WatchEventDetail {
  did?: string;
  handle?: string | null;
  displayName?: string | null;
  title?: string | null;
  year?: number | null;
  url?: string | null;
  note?: string | null;
}

export type WatchRefusal = 'not_found' | 'no_url' | 'limit';

// A Shelf collection: a private, ordered group of saves (GET /api/shelf/collections).
// Members reference the save by rkey. See docs/plans/SHELF_PLAN.md.
export interface ShelfCollectionItem {
  rkey: string;
  /** unix seconds */
  addedAt: number;
}

/** Where a collection someone reads along with lies on their Shelf (`shelfStore.shared`). */
export interface ShelfSharedPlace {
  /** the Semble/Margin collection's at-uri */
  uri: string;
  /** on the same scale as a collection's; null goes last */
  position: number | null;
  pinned: boolean;
  /** put on the Shelf, which only they know; else they show themselves reading it */
  added?: boolean;
}

export interface ShelfCollection {
  id: string;
  name: string;
  description: string | null;
  position: number;
  /** unix seconds */
  createdAt: number;
  /** unix seconds */
  updatedAt: number;
  /** Kept on the Shelf's collection row, ahead of the recently opened ones. */
  pinned?: boolean;
  /** The Semble/Margin collection, or tag of public bookmarks, it's kept in step
   *  with, if linked. */
  link?: ShelfCollectionLink | null;
  items: ShelfCollectionItem[];
}

/** Where a Shelf collection can be linked: a Semble or Margin collection, or the
 *  reader's public bookmarks (community.lexicon.bookmarks.bookmark) with one tag. */
export type ShelfLinkProvider = 'semble' | 'margin' | 'bookmarks';

/** A Shelf collection's link to one of the reader's Semble/Margin collections, or
 *  to their public bookmarks with one tag. */
export interface ShelfCollectionLink {
  provider: ShelfLinkProvider;
  /** the foreign collection's at-uri (for bookmarks, the bookmark collection with
   *  the tag as a fragment: not a page anyone can open) */
  uri: string;
  /** provider 'bookmarks': the tag, lowercased */
  tag?: string;
  /** ms; when it was last reconciled, null before the first */
  syncedAt: number | null;
}

/** What one reconcile of a linked Shelf collection did (POST …/sync). */
export type ShelfLinkSync =
  | { synced: false; reason: 'gated' | 'locked' | 'not-linked' }
  | {
      synced: true;
      imported: number;
      removed: number;
      pushed: number;
      deleted: number;
      /** linkable members still waiting to be written over there */
      pending: number;
      complete: boolean;
      /** foreign records newly read this round, imported or not (older servers
       *  leave it out) */
      resolved?: number;
    };

// From your follows: the links people you follow share on Bluesky, grouped by
// article. Served by GET /api/v2/following-links. See
// docs/plans/FOLLOWS_LINKS_PLAN.md.
export type FollowLinkShareKind = 'post' | 'quote' | 'repost';

export interface FollowLinkSharer {
  did: string;
  handle: string | null;
  name: string | null;
  avatar: string | null;
  kind: FollowLinkShareKind;
  /** at-uri of the post that carried the link (the reposted post, for a repost) */
  postUri: string;
  /** Their words, truncated. For a repost, the original author's. */
  text: string | null;
  sharedAt: number;
  /** Likes on their own post, as last read; null for a repost or when unknown.
   *  Optional: rows from before the count was kept don't carry it. */
  likeCount?: number | null;
}

export interface FollowLink {
  url: string;
  urlNormalized: string;
  site: string;
  title: string | null;
  description: string | null;
  thumb: string | null;
  sharers: FollowLinkSharer[];
  sharerCount: number;
  firstSharedAt: number;
  lastSharedAt: number;
}

export type FollowLinksWindow = '24h' | '3d' | '7d';

/** GET /api/v2/following-links/for: who you follow shared one article. */
export interface FollowLinkSharersResponse {
  scopeRequired: boolean;
  sharers: FollowLinkSharer[];
}

/** GET /api/v2/following-links/all: one page of every link, newest by first share. */
export interface AllFollowLinksPage {
  scopeRequired: boolean;
  links: FollowLink[];
  /** Pass back for the next page; null on the last. */
  nextCursor: string | null;
  /** The `urlNormalized` of the links here the reader has read (absent on an older backend). */
  readKeys?: string[];
}

export interface FollowLinksResponse {
  /** True until the reader grants the getTimeline permission (a fresh sign-in). */
  scopeRequired: boolean;
  /** Whether the reader wants these in Everything; null (off) until they've set it. */
  inEverything?: boolean | null;
  /** The river shows every link (GET /all), not just these, the week's most shared. */
  allLinks?: boolean;
  window?: FollowLinksWindow;
  links: FollowLink[];
  /** The `urlNormalized` of the links here the reader has read (absent on an older backend). */
  readKeys?: string[];
  sync: {
    /** A first refresh has finished. False = still gathering. */
    complete: boolean;
    /** This request started a refresh; ask again shortly for its results. */
    refreshing: boolean;
    lastPollAt: number | null;
    error: string | null;
  } | null;
}

// Shared collections. The code calls one a room, as it was once called in the app: a
// Semble/Margin collection, resolved by the backend's backing read path. See
// docs/plans/READING_ROOMS_SPIKE.md.
export interface RoomItem {
  url: string;
  urlNormalized: string;
  itemType: string;
  title?: string;
  author?: string;
  description?: string;
  image?: string;
  /** when this article joined the collection (ISO), off its membership record;
   *  absent on a record that carries no timestamp */
  addedAt?: string;
  /** the DID that added it; absent on a copy cached before it was sent */
  addedBy?: string;
  /** COUNT(DISTINCT reader) of reads made through this room's surface */
  readCount: number;
  readByMe: boolean;
}

export interface RoomInfo {
  uri: string;
  provider: 'semble' | 'margin';
  ownerDid: string;
  name?: string;
  description?: string;
  /** whether this reader may add articles: the collection is theirs, open, or
   *  lists them as a collaborator (the backend enforces it too) */
  canAdd: boolean;
  /** whether anyone may; absent on a copy cached before it was sent */
  open?: boolean;
  /** false = the stored list is not yet the whole collection (a big room still
   *  filling in, or a member that failed transiently); it fills in on later opens */
  complete: boolean;
  items: RoomItem[];
}

export interface ItemLabel {
  itemKey: string;
  itemType: ItemLabelType;
  label: string; // 'read', 'archived', 'tag:<name>'
  props: Record<string, unknown>; // label-specific metadata
  createdAt: number; // epoch ms
  updatedAt: number; // epoch ms
}

// A durable, cross-device magazine: an explicitly-generated reading issue whose
// membership + order are frozen at generate time (immune to later saves) and
// synced via D1. See docs/plans / the magazine store for the full model.

// One frozen entry in a magazine. Carries enough to render the TOC/headers and
// reading time without re-deriving from live saves; the body is still fetched
// lazily by `rkey` (a snapshot whose save was deleted renders a "missing" body).
export interface MagazineItemSnapshot {
  key: string; // stable magazine key (savedItemMagazineKey)
  displayKey: string; // reader key (savedItemDisplayKey)
  rkey: string; // save rkey — used to lazily fetch the body
  title: string | null;
  author: string | null;
  url: string;
  domain: string | null;
  image: string | null;
  wordCount: number | null;
  minutes: number; // estimated reading minutes at generate time
  savedAt: string | null;
}

// Where the reader left off inside a magazine (magazine-level resume pointer).
export interface MagazinePosition {
  itemKey: string; // displayKey of the active item
  paragraphIndex: number; // paragraph within that item (-1/0 = opened, not yet deep)
  updatedAt: number; // epoch ms
}

export interface MagazineParams {
  order: 'shuffle' | 'recent' | 'oldest'; // mirrors DailyMagazineOrder
  targetMinutes: number;
  totalMinutes: number;
}

export interface Magazine {
  rkey: string;
  params: MagazineParams;
  items: MagazineItemSnapshot[];
  position: MagazinePosition | null;
  title: string | null;
  createdAt: number; // epoch seconds
  updatedAt: number; // epoch seconds
  deletedAt?: number | null;
}

// Integration types
export interface IntegrationStatus {
  scopeStatus: {
    margin: boolean;
    semble: boolean;
    /** Tagging the reader's public bookmarks, for a Shelf collection linked to a
     *  tag. Optional: an older backend omits it. */
    bookmarks?: boolean;
    /**
     * Writing a Semble *connection* needs a scope no pre-existing session holds,
     * and it's checked separately from the card/collection scopes so those keep
     * working. Optional: a backend older than the connection endpoint omits it.
     */
    sembleConnections?: boolean;
    /**
     * Posting to the feedback board writes to the reader's own repo and needs a
     * scope no pre-existing session holds. Optional: a backend older than in-app
     * posting omits it, and the board stays readable either way.
     */
    userinput?: boolean;
    /**
     * Attaching a screenshot uploads a blob to that repo, which needs one more
     * scope than the post itself — so a session can be able to post and not to
     * attach. Optional for the same reason as `userinput`.
     */
    userinputImages?: boolean;
    /**
     * Also posting a share to Bluesky (the post record + its images). Optional:
     * a backend older than cross-posting omits it.
     */
    blueskyPost?: boolean;
  };
}

/**
 * Semble's connection types, exact casing (`network.cosmik.connection`).
 * `RELATED` and `HELPFUL` are non-directional; the rest read source → target.
 */
export const SEMBLE_CONNECTION_TYPES = [
  'RELATED',
  'SUPPORTS',
  'OPPOSES',
  'ADDRESSES',
  'HELPFUL',
  'LEADS_TO',
  'SUPPLEMENT',
  'EXPLAINER',
] as const;

export type SembleConnectionType = (typeof SEMBLE_CONNECTION_TYPES)[number];

/** The two relations that read the same both ways — swapping them is meaningless. */
export const NON_DIRECTIONAL_CONNECTION_TYPES: readonly SembleConnectionType[] = [
  'RELATED',
  'HELPFUL',
];

// External-backed saves: which engine backs the Saved list (one per account).
// Mirrors the backend SaveBacking union (backend/src/routes/settings.ts).
export type SaveBacking =
  | { provider: 'skyreader' }
  | { provider: 'semble'; collectionUri: string }
  | { provider: 'margin'; collectionUri: string };

// What a URL is already saved as in Semble/Margin. Read live from the PDS when the
// collection picker opens (backend/src/services/integration-membership.ts) — a save
// can be created or moved in Semble/Margin itself, so nothing local can be trusted.
export interface IntegrationMembershipItem {
  uri: string;
  cid: string;
  rkey: string;
  createdAt?: string;
}

export interface IntegrationMembership {
  collectionUri: string;
  /** the membership record — this is what gets deleted when a box is unchecked */
  linkUri: string;
  itemUri: string;
}

export interface IntegrationMemberships {
  items: IntegrationMembershipItem[];
  memberships: IntegrationMembership[];
  /** a listing hit its page cap: older saves may be missing from this answer */
  truncated: boolean;
}

/** A collection the user picked, with the cid its strongRef needs (Semble). */
export interface CollectionSelection {
  uri: string;
  cid: string;
}

/**
 * What the collection picker hands back. `create` is a first save (card/note plus
 * links); `edit` is a membership diff against an article that's already there —
 * `remove` carries membership record uris, never item uris.
 */
export type CollectionPickerResult =
  | { mode: 'create'; collections: CollectionSelection[] }
  | { mode: 'edit'; add: CollectionSelection[]; remove: string[] };

export interface IntegrationMembershipEditResult {
  item?: { uri: string; cid: string; created: boolean };
  added: Array<{ collectionUri: string; linkUri?: string; error?: string }>;
  removed: Array<{ linkUri: string; error?: string }>;
}

export interface SembleCollection {
  uri: string;
  cid: string;
  name?: string;
  description?: string;
  createdAt?: string;
}

/** A URL card from the reader's own Semble repository. */
export interface SembleCard {
  uri: string;
  cid: string;
  url: string;
  title?: string;
  author?: string;
  createdAt?: string;
}

export interface MarginCollection {
  uri: string;
  cid: string;
  name?: string;
  description?: string;
  createdAt?: string;
}

/**
 * One of the user's own `at.margin.note` highlights, as returned by
 * `GET /api/integrations/margin/highlights`. `match` is the save the note's URL
 * landed on (server-side join on the normalized URL); null when the article
 * isn't in the user's Saved list.
 */
export interface MarginHighlightNote {
  uri: string;
  rkey: string;
  url: string;
  urlNormalized: string;
  title?: string;
  selector: TextQuoteSelector;
  note?: string;
  createdAt?: string;
  /** The app that wrote the note (`generator.name`), when it says. */
  generator?: string;
  match: { itemGuid: string | null; uri: string | null; rkey?: string } | null;
}

/**
 * The reader's answer to "when should this come back?" — the review deck's
 * frequency tuning. 'later' is the neutral middle and the default, so an
 * untuned highlight and an explicit 'later' behave identically.
 */
export type ReviewIntent = 'soon' | 'later' | 'someday' | 'never';

// Shared with Skyreader Canvas (shared/reader/textSelector.ts).
import type { TextQuoteSelector } from '../../../../shared/reader/textSelector';
export type { TextQuoteSelector };

export interface Highlight {
  id: string;
  selector: TextQuoteSelector;
  createdAt: number; // epoch ms
  // Optional note/comment the user attached to the highlight. Synced as a W3C
  // comment body on the Margin note when the highlight is pushed to the PDS.
  note?: string;
  // Set once the highlight has been pushed to Margin (at.margin.note on the user's PDS).
  marginUri?: string;
  marginRkey?: string;
  // The note as Margin's record was last known to hold it ('' for none): set
  // whenever Skyreader writes the record or takes Margin's version. A note that
  // differs from it is an edit made here that hasn't reached Margin yet, which
  // the Margin sync must not read back over. Unset on highlights linked before
  // it existed, and cleared with the link.
  marginNote?: string;
  // Last time this highlight came up in the review deck (epoch ms). Rides the
  // normal label sync, so "already reviewed" follows the reader across devices.
  lastReviewedAt?: number;
  // Times the reader marked this highlight again on a later reading of its
  // piece ("Still matters"), epoch ms. It stays in the reading it was made in
  // and joins each of these too (utils/readings.ts).
  rereadAt?: number[];
  // How often the reader wants this one to come back around in the review deck.
  // Unset means the default pace, which is what 'later' names explicitly. The
  // highlight itself is never touched by this — even 'never' leaves it in the
  // highlights list and on Margin, it just stops being dealt.
  reviewIntent?: ReviewIntent;
  // When the reader pinned this highlight to the top of the highlights list
  // (epoch ms). Unset means not pinned; pins sort most-recent first.
  pinnedAt?: number;
  // The reader's own tags on this one highlight, independent of any tags on
  // its article. Shares a vocabulary with item tags in the tag picker.
  tags?: string[];
  // Source metadata carried on the highlight itself: stamped on a new highlight
  // from its article, and set on highlights imported from Margin whose article
  // isn't in any local cache. The label is all the search index sees of an item
  // that was only highlighted, so without these it has no title or link to show.
  sourceUrl?: string;
  sourceTitle?: string;
  // The passage as it reads, its blocks kept (`passageText`): a line per
  // paragraph or list item, each item led by its bullet or number. Set only
  // where that differs from `selector.exact`, which runs blocks together.
  // For showing the passage (a text shot, a quote in a post), never for
  // finding it.
  passage?: string;
}

/** One highlight added, edited or removed (POST /api/highlights). */
export interface HighlightChange {
  id: string;
  /** The key the item's highlights are kept under, and its other keys. */
  itemKey: string;
  aliases?: string[];
  itemType: ItemLabelType;
  /** The highlight as it is now; null: removed. */
  highlight: Highlight | null;
  // When the reader did each thing (epoch ms) is what decides between two devices,
  // not which of them arrives last.
  /** When it was added, put back or removed. Unset: it was only edited. */
  at?: number;
  /** The fields set or cleared since then, or by this edit, and when. */
  fields?: Record<string, number>;
}
