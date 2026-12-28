/**
 * Every NSID Skyreader Canvas reads or writes, in one place.
 *
 * Its own records are Skyreader's (`app.skyreader.*`), declared in the
 * monorepo's root lexicons/ folder: the canvas record in the `canvas` group,
 * its two spaces beside Skyreader's other spaces in the `space` group.
 */

/** One canvas, or one member's layer of a shared canvas. */
export const CANVAS_COLLECTION = 'app.skyreader.canvas.board';
/** The personal space canvases live in (one per account, key 'self'). */
export const CANVAS_SPACE = 'app.skyreader.space.canvases';
export const CANVAS_SPACE_KEY = 'self';
/** A canvas shared with its members: one member space per canvas, keyed by the canvas's rkey. */
export const SHARED_SPACE = 'app.skyreader.space.sharedCanvas';

// Bluesky
export const BSKY_POST = 'app.bsky.feed.post';
export const BSKY_PROFILE = 'app.bsky.actor.profile';

// Semble (cosmik.network)
export const SEMBLE_CARD = 'network.cosmik.card';
export const SEMBLE_COLLECTION = 'network.cosmik.collection';
export const SEMBLE_COLLECTION_LINK = 'network.cosmik.collectionLink';
export const SEMBLE_CONNECTION = 'network.cosmik.connection';

// Bookhive (bookhive.buzz): a book on your shelves, with status, rating and review
export const BOOKHIVE_BOOK = 'buzz.bookhive.book';

// Popfeed (reviews and lists of movies, TV, books, games, music)
export const POPFEED_REVIEW = 'social.popfeed.feed.review';
export const POPFEED_LIST = 'social.popfeed.feed.list';
export const POPFEED_LIST_ITEM = 'social.popfeed.feed.listItem';

// Margin, which Skyreader uses for highlights
export const MARGIN_NOTE = 'at.margin.note';
/** Older Margin records, before everything moved to at.margin.note; same target shape. */
export const MARGIN_LEGACY = ['at.margin.highlight', 'at.margin.annotation'];
/** Every Margin collection that can quote a passage. */
export const MARGIN_QUOTES = [MARGIN_NOTE, ...MARGIN_LEGACY];

// Skyreader (private data in atproto Spaces)
export const SKYREADER_SAVED_SPACE = 'app.skyreader.space.saved';
export const SKYREADER_SAVED = 'app.skyreader.feed.saved';
/** A capture of a save's article text (reader HTML as a blob), beside the save in the saved-space. */
export const SKYREADER_SNAPSHOT = 'app.skyreader.archive.snapshot';
/** A save's PDF or EPUB, kept as it was (the file as a blob), under the save's record key in the saved-space. */
export const SKYREADER_FILE = 'app.skyreader.archive.file';
export const SKYREADER_HIGHLIGHTS_SPACE = 'app.skyreader.space.highlights';
export const SKYREADER_HIGHLIGHT_META = 'app.skyreader.highlight.meta';
export const SKYREADER_SPACE_KEY = 'self';

// Public bookmarks in the shared community format (kipclip, Margin and others), and
// what kipclip keeps beside each one: its title, description, picture and your note
export const BOOKMARK = 'community.lexicon.bookmarks.bookmark';
export const KIPCLIP_ANNOTATION = 'com.kipclip.annotation';

// Calendar events and RSVPs in the shared community format (Smoke Signal and others)
export const CALENDAR_EVENT = 'community.lexicon.calendar.event';
export const CALENDAR_RSVP = 'community.lexicon.calendar.rsvp';

// Tangled (git hosting on atproto). Repos, issues and pull requests in your repo
// still use sh.tangled.*; repos made since late 2026 are only an org.tangled
// declaration, with the details in a manifest in the repo's own repository.
export const TANGLED_REPO = 'sh.tangled.repo';
export const TANGLED_ISSUE = 'sh.tangled.repo.issue';
export const TANGLED_PULL = 'sh.tangled.repo.pull';
export const TANGLED_DECLARATION = 'org.tangled.repo.declaration';
export const TANGLED_MANIFEST = 'org.tangled.repo.manifest';
export const TANGLED_COLLECTIONS = [TANGLED_REPO, TANGLED_ISSUE, TANGLED_PULL, TANGLED_DECLARATION];

// Skyboard (kanban boards): tasks are written once, and every change to one is an op
export const SKYBOARD_BOARD = 'dev.skyboard.board';
export const SKYBOARD_TASK = 'dev.skyboard.task';
export const SKYBOARD_OP = 'dev.skyboard.op';
export const SKYBOARD_TRUST = 'dev.skyboard.trust';
export const SKYBOARD_APPROVAL = 'dev.skyboard.approval';

// Lichen (shared wikis): read through its API, as a note's text is spread over many records
export const LICHEN_WIKI = 'wiki.lichen.wiki';
export const LICHEN_NOTE = 'wiki.lichen.note';

// Long-form writing: standard.site (Leaflet, pckt, Offprint, …) and the older WhiteWind
export const STANDARD_DOCUMENT = 'site.standard.document';
export const STANDARD_PUBLICATION = 'site.standard.publication';
export const WHTWND_ENTRY = 'com.whtwnd.blog.entry';
