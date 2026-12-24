# CLAUDE.md

The start of Skyreader's native phone apps: two bare apps, SwiftUI and Kotlin, that show a long
article and a whole book, to find out whether reading and highlighting feel right on real phones
before anything is built around them. They have no sign-in and no network.

```bash
npm ci
npm run build    # bundles the reader page into dist/, and into each app's assets
npm run check    # tsc and prettier
npm test         # build, then Playwright over the page (chromium and webkit)
npm run ios      # build, generate the Xcode project (needs `brew install xcodegen`), open it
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
- `ios/`, `android/`: the apps. Each has a controller (sends commands, keeps what the page
  reports), a web view that adds Highlight and Note to the system's selection menu, and a screen.
- `content/`: Thoreau's _Walking_ and _Walden_, both in the public domain, from Project Gutenberg's
  text with its header, footer and styling taken out.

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
