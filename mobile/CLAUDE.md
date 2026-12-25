# CLAUDE.md

Skyreader's native phone apps: the Library in your pocket. The iPhone app (`ios/Skyreader`) comes
first, and Android follows one step behind. So far it signs in, keeps the Library on the phone, and
archives, shelves and deletes; reading comes next.

Beside it are two bare apps, SwiftUI (`ios/App`) and Kotlin (`android/`), that show a long article
and a whole book. They were made to find out whether reading and highlighting feel right on real
phones, and have no sign-in and no network. Their reader moves into the real apps.

```bash
npm ci
npm run build    # bundles the reader page into dist/, and into each app's assets
npm run check    # tsc and prettier
npm test         # build, then Playwright over the page (chromium and webkit)
npm run ios      # build, generate the Xcode project (needs `brew install xcodegen`), open it
cd ios/SkyreaderKit && swift test   # on Linux too, with libsqlite3-dev
cd android && ./gradlew installDebug   # after `npm run build`; needs the Android SDK
```

To run on an iPhone, pick your team in Xcode, or put `DEVELOPMENT_TEAM = …` in
`ios/Local.xcconfig` (gitignored) so it survives regenerating the project.

## How it fits together

The article is a web page inside the app; everything around it is native.

- `reader/`: the page. No framework; plain TypeScript over `../shared/reader/`, which the web app
  uses too (quote selectors, the paginator, selection steps). `scripts/build.mjs` makes it one
  self-contained HTML file.
- `reader/messages.ts`: every message between the page and an app. `ReaderMessages.swift` and
  `ReaderMessages.kt` mirror it by hand, so a change to one is a change to all three.
- `ios/App`, `android/`: the bare apps. Each has a controller (sends commands, keeps what the page
  reports), a web view that adds Highlight and Note to the system's selection menu, and a screen.
- `ios/SkyreaderKit/`: what the iPhone app does that isn't a screen, as a Swift package of
  Foundation and SQLite only. `SkyreaderClient` (requests, sign-in), `LibraryStore` (the copy on
  disk), `Library+Actions` (what each action does), `LibraryModel` (what the screens show, and sync).
- `ios/Skyreader/`: its screens, the session in the keychain (`Session`), and in debug builds a
  sample library with no server (`--sample-library`), which the UI tests use.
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
- Raise `LibraryStore.version` when a `Save` or `ShelfCollection` gets a new field: the library is
  then fetched anew, and the queue kept.

## Rules

- **The page keeps nothing.** The app owns highlights, notes and the reader's place, and hands them
  over with `open`. A web view's process can be ended at any time; the page says `ready` again and
  is given the text where it was.
- **The page must never change shape while someone reads.** Bars around it have one height, and the
  keyboard doesn't resize it: a resize lays out a whole book again.
- **An article is data.** The page's content policy allows its own script and styles by hash and
  nothing else but pictures, and no link navigates it. HTML given to `open` must already be
  sanitized; the bundled texts are ours, so nothing sanitizes yet. No tokens go into the page.
- A place counts paragraphs as the web app's reading progress does (`useParagraphTracking`), plus a
  character offset.
