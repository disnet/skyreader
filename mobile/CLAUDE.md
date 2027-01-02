# CLAUDE.md

Skyreader's native phone apps: the Library in your pocket. The iPhone app (`ios/Skyreader`) comes
first, and Android follows one step behind. So far it signs in, shows what's new from the sites
the reader follows, keeps the Library on the phone,
its texts and their pictures too, and is a place to read, highlight and write notes, with or
without a connection. Its share sheet saves a page from Safari, or a link from any app.

`android/` is a bare app in Kotlin that shows a long article and a whole book, with no sign-in and
no network. It was made, with one for iPhone, to find out whether reading and highlighting feel
right on real phones. Its reader moves into the real app, as the iPhone's did.

```bash
npm ci
npm run build    # bundles the reader page into dist/, and into each app's assets
npm run check    # tsc and prettier
npm test         # build, then Playwright over the page (chromium and webkit)
npm run ios      # build, generate the Xcode project (needs `brew install xcodegen`), open it
cd ios/SkyreaderKit && swift test   # on Linux too, with libsqlite3-dev
cd android && ./gradlew installDebug   # after `npm run build`; needs the Android SDK
```

The iPhone app's UI tests are slow, so a push runs only its main trips (`MAIN_TRIPS` in
`.github/workflows/mobile-ci.yml`). All of them run once a day on main, or by
starting that workflow by hand on a branch: do that after changing what the others cover.

To run on an iPhone, pick your team in Xcode, or put `DEVELOPMENT_TEAM = …` in
`ios/Local.xcconfig` (gitignored) so it survives regenerating the project.

## How it fits together

The article is a web page inside the app; everything around it is native.

- `reader/`: the page. No framework; plain TypeScript over `../shared/reader/`, which the web app
  uses too (quote selectors, the paginator, growing a passage). `scripts/build.mjs` makes it one
  self-contained HTML file. Literata, which no phone has, goes in it from the web app's files.
- `player/`: a page of its own for a YouTube video, over the text on the iPhone (`VideoPlayer`). It
  says where the video is, for the transcript to keep up. Built as the reader is.
- `reader/messages.ts`: every message between the page and an app. `ReaderMessages.swift` and
  `ReaderMessages.kt` mirror it by hand, so a change to one is a change to all three.
- `ios/Skyreader/Reader/`, `android/`: the page in an app. A controller (sends commands, keeps what
  the page reports), a web view, and a screen.
- `ios/SkyreaderKit/`: what the iPhone app does that isn't a screen, as a Swift package of
  Foundation and SQLite only. `SkyreaderClient` (requests, sign-in), `LibraryStore` (the copy on
  disk), `Library+Actions` (what each action does), `LibraryModel` (what the screens show, and sync),
  `LibraryModel+Reading` (texts, places, readings), `LibraryModel+Pictures`, `LibraryModel+Original` (a PDF's own file), `LibraryModel+Art`
  (sites' icons and covers, for the lists), `Lists` (what each list holds, and tags), `Searching` and `LibraryModel+Search`, `SaveAge`,
  `Home` (what each part of Home holds, by the web app's rules, and how it's arranged),
  `Highlights` (all of them, sorted, and what's done to one), `SaveDetails` (editing them, and when a save can come back),
  `Sharing` (saving a shared page), `LibraryModel+Links` (saving one a text links to), `AddInput` (what an address typed or pasted is), `LibraryModel+Upkeep`
  (the same done to several saves, and files added), `Narration` (a text as it's read aloud), `Feeds` and
  `FeedsModel` (the sites the reader follows, and what they do there), `FindingSites`, `Discussion`
  (what people have said about a page) and `DiscussionNote`.
- `ios/Skyreader/`: its screens (Apple's tabs, titles and gestures, around a card for each save, and on
  the Shelf a pile for each collection), the session in the keychain (`Session`), and in debug builds a
  sample library with no server (`--sample-library`), which the UI tests use.
- `ios/SkyreaderShare/`: "Skyreader" in the share sheet, a process of its own. `ios/Shared/` is what
  it and the app both compile: the session in the keychain, and the outbox, both reached through an
  app group. `share/page.js` is what Safari runs in the page: the browser extension's reading of it
  (`../extension/src/extract-entry.js`), so a page behind a login is saved as the reader sees it.
- `content/`: Thoreau's _Walking_ and _Walden_, both in the public domain, from Project Gutenberg's
  text with its header, footer and styling taken out.

## The library on the phone

- What's on disk is only ever what the server sent, plus a queue of what the reader did. What's
  shown is the one with the other applied on top, so nothing the reader does waits for a
  connection, and the server always has the last word.
- An action leaves the queue only once a sync _after_ the server accepted it has come back. Until
  then it stays on top, or the old state would flash by.
- `Library+Actions.swift` does what `backend/src/services/library-actions.ts` does. Both run
  `shared/library/cases`: a change to a rule starts with a case there.
- A session that ends by itself leaves the library on the phone, with what wasn't sent. Signing out
  removes it, and so does signing in as someone else.
- Deleting the account (`DeleteAccount`, from the account menu) clears the phone only once the server
  has said yes. If its answer was lost, whether the session still works is that answer
  (`Session.settleDeletion`).
- **The Shelf is every save, and the Queue is what's still to read**, with the web app's words and rules
  (`frontend/.claude/rules/library.md`): **Done** is the `archived` state, never called archive or inbox.
  Finishing saves goes through `LibraryPrompts.setDone` or `Done.finished`, so it always says the same and
  offers Undo; only a post's own row in Feeds says "Out of your Queue". In the reader the button is read out as "Done with this" (`finishes`).
- **A delete is held on the phone while it can be undone** (`LibraryPrompts.delete`,
  `LibraryModel+Deleting`): its action waits in the queue, out of what's sent, until the message has gone,
  another one takes its place, or the app is left. An app that's closed meanwhile sends it when it's next
  opened. Saves that Semble or Margin backs (`isBacked`, from `GET /api/settings`) have no Undo on any
  app, so for those it asks first, as it does when it can't tell. Several at once always ask.
- `shelved` is the Shelf's old rule: a book, a PDF, what's in a collection, or put there by hand. It only
  decides whose texts are kept on the phone once they're done, and what's under **Kept** (`Library.kept`).
- The texts of what's still to read, and of what's `shelved`, are fetched after a sync and again when a
  save's `updatedAt` is new. The rest come when opened, and stay.
- Their pictures follow, over Wi-Fi only and up to a gigabyte, as files beside the database. The
  page asks for each by one address (`skyreader-picture:`, answered by `PictureHandler`), so what
  was fetched ahead is what it shows; past the limit or off Wi-Fi they come when a text is opened.
  A web picture comes from its site, or else from the copy Skyreader kept; a book's own from its
  file. They go when their save is done, unless it's `shelved`.
- Search looks on the phone first, in the texts' words too (`words` in `LibraryStore`, made after a
  sync and before a search), then asks the server (`GET /api/search`), a Supporter's, which has the
  texts of what's done as well. What only it found goes under the rest, so nothing moves.
- A page shared goes into the outbox before anything is sent, with its save's rkey already chosen.
  The share sheet sends it if it can, and otherwise the app's next sync does.
- **Find something to read takes a link too, and Add to Skyreader is one field** for a link, a site or a
  person (`ios/Skyreader/Upkeep/`), as on the web. `AddInput` says what an address is by the web's rules
  (`addInput.ts`): a change to one is a change to both. A page is looked at before it's saved, and
  can be saved without that, so offline too.
- A link or a PDF or EPUB added in the app goes the same way. A file is
  copied into the outbox beside its page, and sent apart from the sync (`sendFiles`), which it would hold
  up. One the server has trouble with is tried once each time the app opens, three times in all: it
  can be 50 MB.
- Several saves at once are shown to the collection and tag pickers as one save that has what all of
  them have (`asOne`), and each change is an action for each of them.
- The lists' covers are kept small, for as long as the save is (`LibraryStore.cover`). Those of what's to
  read are fetched ahead over Wi-Fi, and any other as it's shown, as are sites' icons (from the service
  the web app uses), kept for all saves at once under `LibraryStore.icons`. A finished book's cover
  waits for its text, which only comes when it's opened.
- A place is kept to the letter on the phone, and shared as a paragraph when the reader leaves the
  text. The phone's own is used until the library's says something else.
- A public highlight's Margin note is deleted before the highlight is (`updateMargin(for:)`).
- Raise `LibraryStore.version` when a `Save` or `ShelfCollection` gets a new field: the library is
  then fetched anew, and the queue kept.

## Rules

- **The page keeps nothing.** The app owns highlights, notes and the reader's place, and hands them
  over with `open`. A web view's process can be ended at any time; the page says `ready` again and
  is given the text where it was.
- **The page must never change shape while someone reads.** A resize lays out a whole book again. On
  the iPhone it's laid out for the whole screen (`PageHost`, by the window's insets) and the bars
  come and go over it. It runs up under the clock, and is told how far (`top`): scrolling text goes
  through there, and pages keep clear of it. The keyboard doesn't resize it either.
- **Reading shows the text and a line for how far through**, which only says so. A tap on the text
  (`touched`) shows the rest, and a tap or a turned page puts it away. On the iPhone, scrolling
  back up a little shows it too, and on down hides it (`ReaderController.scrolled`).
- **On the iPhone the page is a card on a ground** (`ReaderStage`, moved by `StepBack`). What shows
  the controls lifts it a little, and so does the end of the text: under it are its collections,
  the time left and Done. Pulled up from there, pinched, or pulled on at the end of the text, it
  steps right back: tap to read on, flick up when done with it. In pages, which nothing scrolls, pulling up
  anywhere does it. Pulled further, it goes into the corner. The top bar has only Back.
- **What can be done with a save is on that ground** (`Ground`): the collections and buttons wanted
  most once the page is back, and the rest once it's in the corner. Appearance opens while the page
  is still large enough to show each change; the lists open in the corner. Dragging a button moves
  the ground (`GroundTouch`), so its buttons ignore a finger that did.
- **A text's discussion is on the ground too** (`DiscussionList`), opened from a button at the end of
  the text, or from the corner. How many people there are is asked as a text opens, and who they are
  only at its end or in the list: that costs the server a request for each. Beside it at the end are Done
  and Come back to this, if the last page has room for them (`atEnd`). It's the web app's
  conversation (`useAtmosphere`), to read only, and is kept nowhere.
- **What goes public goes now or not at all.** Everything else waits for a connection; a recommend,
  a linkblog post, a Bluesky post and a highlight on Margin (`PublicSharing` in the kit,
  `PublicActs` in the app) are done while the reader looks on, or fail and say so. The panel under
  Share says that anyone can see them. A permission belongs to a session, so one that's missing means
  signing in again with `features` (`Session.allow`), and the new session takes the old one's place.
- **Beside the page is the Desk** (`Desk` in the kit, `DeskCards`; readers never see the name, only "Pin" and "Unpin", and "Close" on the loose one), by the web app's rules. What's opened lies there loose (`loose`), drawn at a slight angle, and the next one
  opened takes its place. Going on from it to another keeps it, and so does Pin on Home, on the
  small page or under More. One the reader unpinned isn't kept by moving along the Desk from it (`Desk.goOn`), only by opening a new page from a link in it. Not going back from a link's page to the one the link was in, and not a
  highlight only looked at. One screen shows them all in turn, each with a `ReaderController` of its
  own; the last few stay loaded. Everything a swipe does along it can also be done with a tap or a
  VoiceOver action.
- **What's kept on the Desk is the same on all devices**, and its order (`Save.deskPlace`); the loose one
  is the phone's own. Change it only through `changeDesk`, which sends the pieces that moved, by the
  rules in `frontend/.claude/rules/reader.md` ("Syncing the Desk"). Once the whole library has come,
  `settleDesk` lays it as the places say. One taken off elsewhere stays while it's open
  (`openPiece`), loose, and isn't pinned again by going on from it. Only saves can be pinned here.
- **Home is the Desk from a step further back** (`ios/Skyreader/Home/`). What's opened there isn't
  pushed: `OpenedPage` is over the tabs, a `ReaderScreen` that grows out of its place (`HomeReading`
  says from where and how far, `spot` where each place is) and goes back to it, under a finger or by
  itself. It's only drawn smaller, never laid out again. Home's cards show pictures of the pages
  (`PagePictures`): the one just closed leaves its own, and the rest are taken in `PageStudio`,
  behind everything. A highlight opened from there is only looked at (`ReaderController.look`):
  until the reader goes on from it, their place and the Desk stay as they were.
- **The design is shared with the web app's phone pages**: Home, Feeds, Queue and Shelf are the
  tabs, with Search beside them (the last tab before iOS 26). Before anything is typed, Search has **Look
  around**: the ways to what has no tab (`SearchPage.ways`), where a new view goes. A list page lies on `Color(.ground)`
  with cards of `Color(.chip)`, never the system's greys, and words straight on the ground that aren't the
  first to be read are `.groundDim`. A page's name opens the menu of what it can show (`TitleMenu`). The
  reader's notes are in `Font.hand`: Kalam, one file made of the web app's two. Switches are blue.
- **The page of all highlights** (`ios/Skyreader/Highlights/`) is the Shelf's other side (`ShelfSide`; the tab itself always
  opens the collections), also reached from Home's "See all" and from Search, and follows the web
  app's rules (`Highlights.swift` in the kit). A passage opens there as Home's does, from its own
  `Listing`, and is only looked at. A pinned one is also still in the list. Look back is the web's Look back (`HighlightReview`): five, dealt once, each seen
  when it's gone on from. The library has only saves' highlights, so one on a feed post that was
  never saved isn't there.
- **Feeds is made of sites, not posts** (`ios/Skyreader/Feeds/`). Each site has a card with its latest
  few, however often it posts, and as much room as the reader gives it: by pinching the card, or from
  its menu. No counts, and nothing to clear. The page is what `GET /api/sites` last sent, kept on the
  phone, with what the reader did since on top (`FeedsModel`), and a site's rules are applied here.
  A post opens as a save on Home does (`OpenedPage`), in `PostScreen`: the same page and ground
  (`ReaderStage`), with the site's other posts beside it where a save has the Desk's. It has no place,
  highlights or Desk until it's saved. Filing or tagging one saves it: what's done to it is kept with
  the page to be saved (`SharedPage.then`), and done to the save once the library has it. Its text comes when it's opened, and isn't kept. A site's own page (`SitePage`) has all its
  posts, also the hidden ones, with the reason. Room "None" takes a site off the page; the folded list
  (`SiteNames`) is where it still is. The one long list (`LongList`) is the same sites by time.
- **An unfollow is held for 30 seconds** (`FeedChange.isHeld`): only the server has a site's folder and
  name, so Undo is never sending it, not following again. Leaving the app or signing out sends it.
- **Folded down, the page is the app's own view** (`FoldedPage`), over the text: its highlights with
  room for notes, or its headings. `outline.ts` says what's in it and where on the screen each is,
  so each can move between there and its place in the text, and `show` puts one at a height on the
  screen for the way back. It opens from the marker under the page, or the ground.
- **A PDF's printed pages are PDFKit's** (`OriginalPages`), over its text and opened from the ground,
  where Original has Share's place. The file is fetched when it's opened and kept with the text's
  pictures, so an archived one's goes at the next sync. `PrintedText` finds the text's highlights on the pages, which only show them;
  the place there is the web's own (`pdfPlace`), apart from the one in the text.
- **The small lift never touches the page.** It's drawn over it (`Ring`): moving, resizing or
  clipping the web view under a finger that's scrolling it can end the scroll. With VoiceOver or
  Switch Control on, it's always lifted, and the text is laid out clear of it.
- **A pull at the end counts once the text has been still for 0.6 s** (`isDoneScrolling`), or a few
  quick flicks to get there would set it off.
- **Reading aloud belongs to the text that's open** (`Listening`): it goes on with the screen locked, and
  ends when that text is left. The page gives all its words at once (`speech`), since it's stopped while
  the app is off the screen; `Narration` in the kit says which come next. The speech is made with
  `AVSpeechSynthesizer.write` and played by the app's own audio engine, a little ahead. While it reads,
  the reader's place is the voice's, and the page goes along (`follow`) until the reader looks elsewhere.
  Pausing throws the sound away and playing starts afresh from the sentence, whatever stopped it.
- **Letting go makes the highlight.** Holding a word and dragging is the page's own doing
  (`press.ts`), with the system's selection turned off: no handles, no menu. The highlight comes up
  with its controls, which sit beside it (`highlightAt` says where, whenever it's still).
- **An article is data.** The page's content policy allows its own script and styles by hash and
  nothing else but pictures, and no link navigates it. `article.ts` cleans it with the web app's
  sanitizer (`shared/reader/sanitize.ts`), so its words and paragraphs are the same in both, then
  takes its classes off and puts a link in place of a player. No tokens go into the page.
- **A footnote opens beside its marker**, in the page (`footnotes.ts`), by the web app's rules for what
  is one (`shared/reader/footnotes.ts`). A link to anywhere else in the text goes there, and the app
  offers the way back (`leapt`).
- **Nothing may be over a YouTube player**, or it smaller than 200 points: YouTube's terms. So it
  moves down for the bar, and is closed from there. The text is laid out again below it (`top`).
- What the page adds to the article (its title, a video's label) is never text of the article:
  `data-marginalia`, or drawn by CSS.
- A place counts paragraphs as the web app's reading progress does (`useParagraphTracking`), plus a
  character offset.
