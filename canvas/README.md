# Skyreader Canvas

A visual canvas for thinking, built on atproto, at [canvas.skyreader.app](https://canvas.skyreader.app) (staging: canvas-staging.skyreader.app). It began as its own app, epsilon, and came into the Skyreader monorepo with its history. You arrange things that already live in your account (Bluesky posts, Semble cards and collections, Skyreader saves and highlights) next to your own notes, draw connections between them, and the canvas itself is kept in your own private space, readable only by you and the people you share it with.

## Running it

```sh
npm install
npm run dev      # http://127.0.0.1:5173 (must be 127.0.0.1, not localhost, for the OAuth loopback client)
npm test         # model and parsing tests
npm run check    # svelte-check + tsc
```

Sign in with your handle. In development the app is an atproto OAuth loopback client, so nothing has to be hosted.

Deployed, the OAuth `client_id` is `<origin>/client-metadata.json`, served by a Cloudflare Pages Function (`functions/client-metadata.json.ts`) from the origin it's requested on. Nothing about the address is baked into the build, so production, staging and any other address all work as they are.

### Cloudflare Pages

`.github/workflows/canvas-deploy.yml` (at the monorepo root) deploys staging (`skyreader-canvas-staging`, canvas-staging.skyreader.app) on every push to `main` that touches `canvas/`, and production (`skyreader-canvas`, canvas.skyreader.app) on every Skyreader release. Before deploying, `scripts/ensure-pages.sh` creates the Pages project if it's missing and attaches its domain. The domain's CNAME to the project's pages.dev address is added by hand, once. After deploying it checks that `/client-metadata.json` names itself on pages.dev (and warns if the custom domain doesn't yet). It uses Skyreader's `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets.

`.github/workflows/canvas-ci.yml` runs the type check, tests and build on every PR that touches `canvas/`.

## Using the canvas

- A new account starts on an example canvas, "Getting started" (`src/lib/canvas/example.ts`): a few cards and connections that show how it works. It's made on arrival when your space has no canvases and this browser hasn't opened one before; after that it's an ordinary canvas.
- Drag items from the left panel onto the canvas, or click **+** to drop one in the middle of the view.
- The panel opens on **Inbox**: your Skyreader highlights and saves, Semble cards, bookmarks, Bluesky likes and your own posts in one list, newest first. The menu beside the filter box narrows it to one kind (only kinds you have show up) or switches to browsing one source. **Filter**, beside it, leaves kinds out of the list (likes, say); what you hide stays hidden on this device, though a search still finds it. By default it hides what's already on the open canvas, so it reads as what's left to sort. Likes are read from the `app.bsky.feed.like` records in your repo, so they need no extra permission.
- A Semble collection (or a Popfeed list) lands as one card that lists what's in it, read live from its owner's repo (**Read it again** in its menu, or its ↻, reads it afresh). Where it sits never says what's in it: drag a row out (or click its +) for a copy of that card, and the collection doesn't change. **Copy as group** in its menu lays its cards out beside it as an ordinary group, to arrange freely.
- A Skyboard board (from the **Skyboard** source in the panel, or a pasted skyboard.dev link) lands the same way: a card that lists its tasks under their columns, with a count for each. Drag a task out for its own card, which shows its column, labels and description. Boards are read, never changed. Skyboard keeps every edit as a record of its own, in the repo of whoever made it, so Canvas works out where each task is now from the owner's records and those of people they trust (`src/lib/sources/skyboard.ts`, which follows Skyboard's own `materialize.ts`; a change to one is a change to both).
- A Lichen wiki (from the **Lichen** source in the panel, which has the public wikis you own or write in, or a pasted lichen.wiki link) lands as a card that lists its notes, its front page first. Drag a note out, or paste a note's link, for its own card with the whole text, which can be highlighted like an article's. Wikis are read, never changed. A note's record holds only its title, and its text is spread over a diff per edit, so Canvas asks Lichen's public API for it (`wiki.lichen.getNote`, `src/lib/sources/lichen.ts`), with no sign-in: private wikis don't show. It's asked which wikis are yours, by your DID, only when you open that source, search everything, or mention something in a note. What Lichen adds to Markdown (wikilinks, callouts, highlights, comments, properties, footnotes, images) is read in `src/lib/sources/lichenMarkdown.ts`, which follows Lichen's own renderer; math and diagrams show as their source.
- **Bookmarks** in the panel lists your public bookmarks: `community.lexicon.bookmarks.bookmark` records, the format kipclip and Margin (and Skyreader, when it saves to Margin) share. The tag menu beside the source narrows them to one tag. A bookmark's card shows the page, its tags, and the title and note kipclip keeps with it (`com.kipclip.annotation`); without those it reads the page as a link card does. A page that's also a Skyreader save or a Semble card is listed once in the Inbox and search, as that. Bookmarks are read, never changed.
- What's embedded in a Bluesky post (its link, or the post it quotes) or in a standard.site article (link previews and Bluesky posts) can come out as its own card. Select the card, then drag the embed out, or click its +. A link to a standard.site article lands as the article: Bluesky names the article's record in the post (`associatedRefs`), and otherwise the page is asked. The new card is joined to the one it came from; if that card is on the canvas already, the two are just joined.
- Your own Semble collections change only when you ask: **Add to collection** in a card's menu ticks the collections that hold its page and puts it in (or takes it out of) one, and **Remove from collection** in a row's menu (its … or a right-click) on your collection's card takes that card out. Each change says so at the foot of the canvas, with Undo. Semble collects cards in your own library, so adding a page you have no Semble card of (a link, a save, someone else's card) first makes your own card of it, as Semble does. Someone else's collections and Popfeed lists are read-only.
- A Semble card shows chips for the collections it's in (yours that hold its page, and anyone's that hold the card): two, then a +N chip that opens out to the rest. A chip shows that collection's card beside it. Canvases from before keep a collection's old frame as a plain group of what it held.
- A card of a web page can be shown as whatever else that page is to you: your Skyreader save of it, your Semble card, your bookmark, the article or Bluesky post it is, or a plain link. Its kind label shows the icons of what else it is; click the label for the menu. It stays where it is, with its colour, notes and connections, and takes the new kind's size. Your saves, Semble cards and bookmarks are matched as soon as they've loaded; whether the page is an article or a post is looked up when the menu opens. With only a link to swap to, just a chevron shows, on the card under the pointer or selected. On a shared canvas a save is only readable by you, so it isn't offered on other members' cards (`src/lib/canvas/cardKinds.svelte.ts`).
- Double-click empty space to write a note; double-click a note (or press Enter) to edit it.
- Drag on empty space to draw a selection box. It stays around what it selected: drag it to move them, or use its Group and Delete buttons. Shift-click adds to the selection.
- A dragged card (or selection, or group) snaps into line with the edges and middles of the cards around it, and a soft line runs to the nearest card it lines up with, which gets a faint ring. Inside a group it lines up with that group's cards, outside with what's on the open canvas. Once you're dragging, hold Ctrl/⌘ to place it freely.
- Right-button drag pans, from cards too (article text keeps its usual menu, for copying). Shift-drag, Space-drag or middle-button drag pans too. Scrolling pans too.
- Press **G** (or the Group button) to draw a group around the selection, or start an empty one. Name it by double-clicking its title, and move it by its title. Membership is explicit: drop a card onto a group to add it (the group lights up), drag it out to take it out. Moving a group over other cards doesn't pick them up. Ungroup removes the group and keeps its contents.
- Drag the blue dot on a node's right edge onto another node to connect them. On a touch screen, tap the card, **Connect** in its toolbar, then the other card; you can pan and pinch to find it first. A new or clicked connection offers labels (supports, contradicts, example of, leads to, questions, any you've used before, or your own).
- A connection added from a card's Backlinks panel stays the Semble connection it is. Someone else's shows who made it, and its type, label and note can't be changed; you can still bend the line or take it off your canvas. Changing your own changes it on Semble too (Canvas asks for permission first, if it hasn't yet). Taking either off the canvas leaves it on Semble. Connections added before this was kept (`sembleBy` on the connection) are ordinary private ones.
- On a highlight, **Show in article** finds the Skyreader save it came from (placing it beside the highlight if it isn't on the canvas yet), scrolls its text to the passage and marks it.
- Pinch or Ctrl/⌘-scroll to zoom. Delete removes the selection.
- On a touch screen, two fingers zoom and pan wherever they land, inside a PDF too (`src/lib/pinch.ts`), and never change the canvas: what the first finger had begun is put back. One finger pans, from cards and connections as well, until a tap has selected one; the selected card then drags (and a second tap goes into a PDF). Press and hold a card (or tap its toolbar's …) for its menu, where **Select more** adds cards to the selection a tap at a time.
- Every canvas has its own address, `/c/{rkey}` (a shared one: `/shared/{owner did}/{rkey}`), and with one card selected the address names it too (`?card={id}`): open either in another tab, bookmark it or send it, and it opens there with the card selected and in view. Opening another canvas is a step Back returns from; selecting cards isn't (`src/lib/canvas/address.ts`, `navigate.svelte.ts`). Opened signed out, the address is kept through sign-in. Cloudflare Pages serves the app for any path, since it has no `404.html`.

### Installing it

Canvas installs as an app of its own: **Install** in the address bar in Chrome and Edge, **Install app** or **Add to Home screen** in Chrome's menu on Android, **Share → Add to Home Screen** on an iPhone or iPad, **File → Add to Dock** in Safari on a Mac. It opens on your last canvas. On an iPhone, iPad or in the Dock it keeps its own storage, so you sign in once more there.

It needs a connection to open a canvas, since canvases live on your PDS. Opened offline it says so, and carries on once you're back online. `sw/sw.js` is the service worker behind that: pages come from the network first, so a deploy shows on the next open, and the app's own files are kept only as the fallback. It never caches anything of yours. It runs in builds only (`npm run build && npm run preview`), not in `npm run dev`.

The icon is `public/icons/icon-512.svg`; `node scripts/icons.mjs` draws the PNGs from it.

### Reading a save

- A Skyreader save, at its large size, shows its article text, read from your private space; when the text isn't there (Skyreader is still copying it, the space is full, or Skyreader never got it), the card says so. **Aa** picks the reading font (Skyreader's four: Serif, Literata, Sans and Mono) and size for every save's text; it's kept in this browser, apart from what you chose in Skyreader. Cards show it scaled down to card size.
- **Read** opens the save over the whole window, a page at a time (two columns to a page on a wide screen). Turn pages with the arrow keys, Page Up/Down or Space, the arrows at the sides, a scroll or a swipe. Esc or × goes back to the canvas.
- Select text, on the card or in Read, to **Highlight** it or **Add note**. It's written into your private highlights space as Skyreader writes its own (an `at.margin.note`, `src/lib/sources/highlightWrite.ts`), so Skyreader picks it up within a couple of minutes of you next opening or coming back to it and files it under your save of that page. Click a highlight with a note in Read to see the note. Only saves of a web page can be highlighted: Skyreader can't place a note without one.
- Click one of your Skyreader highlights (in the text, in Read, or in the comments beside a save) to **Add note** or **Edit note**. Canvas rewrites that highlight's note in your highlights space, leaving the rest of it as Skyreader wrote it, and Skyreader takes the change on its next sync. Margin highlights are shown but not changed here.
- A standard.site article (Leaflet, pckt, Offprint and the like) at its large size can be highlighted and noted the same way, if it has a web address: the highlight goes into your highlights space on that address, and Skyreader files it under your save of the page, or under the page itself if you haven't saved it.
- **Make public** on one of your Skyreader highlights (in the same places, and on a highlight's own card) publishes it to Margin, where anyone can see it: a copy of its passage and note (not its tags) goes into your public repo as an `at.margin.note`, under the same record key as the private one, and once Skyreader has the highlight, its sidecar records it as published, as Skyreader does when you publish one there. **Make private** deletes the copy. Editing the note of a public highlight changes the copy too. A highlight that came from Margin is your Margin note already: it shows as public, and only Margin can change that. Whether a highlight is public is read from Skyreader's sidecar (a highlight Skyreader published) or your repo at its key (one Canvas published). Skyreader links a copy Canvas published to the highlight it came from (by that key, or by the passage on the same page) rather than importing it as a new highlight (`planMarginHighlightLinks` in the frontend).
- Your place is kept in this browser: where you'd scrolled a save's text to (the card and Read share it), and the page you last read a PDF on, offered as **Continue on page N** when you go into the PDF.
- In a PDF's reader, select text to highlight it or add a note, as in a save's text. Only PDFs saved from a web address can be highlighted.
- Your highlights are found in the text by their quote and its context (`shared/reader/textSelector.ts` at the monorepo root, the same code Skyreader's reader uses), else by the passage alone.

## Data

One `app.skyreader.canvas.board` record per canvas (`lexicons/app/skyreader/canvas/board.json` at the monorepo root). It holds positioned nodes, the connections between them, and comments clipped to them.

The record is shaped to be one member's *layer* of a canvas, so the same lexicon can later carry a canvas shared in a space, where each member writes only to their own repo (`src/lib/canvas/record.ts`):

- Each member's nodes, connections and comments live in their own layer. Their changes to someone else's items go in their `patches`.
- Fields are merged in groups: a node's place, size, colour and content; a connection's meaning and route; a comment's resolved flag; and whether an item was removed. Each group comes from whichever layer stamped it last (`stamps`, in ms), with ties going to the later DID.
- Note text on a shared canvas also merges character by character: each layer keeps its own Yjs edits per note (`texts`), and a note's text is everyone's edits applied together, so two people typing in one note both keep their words (`src/lib/canvas/noteText.ts`). `text` is still written beside them for older builds. Comments work the same way: anyone can edit one, and concurrent edits merge.
- Stamps are worked out when saving, by comparing with what was last written, so only groups that changed get a new one.
- Which comments are shown open (`view.notesOpen`) is per viewer and isn't merged.

A canvas kept by one account is simply a single layer. Records written before this kept comments inside their node (`notes`, `notesOpen`); those are still read, and are written in the new shape on the next save.

Each canvas is either:

- **Private** (the default): stored in your personal canvas space, `at:space/{your did}/app.skyreader.space.canvases/self` (`lexicons/app/skyreader/space/canvases.json`), which the app creates the first time it saves one. Only your own session can read it.
- **Shared**: a memberspace of its own, `at:space/{owner did}/app.skyreader.space.sharedCanvas/{rkey}` (`lexicons/app/skyreader/space/sharedCanvas.json`). The owner adds members by handle; each member writes their own layer, under the same rkey, into their own repo in that space. Everyone's view is the merge of all layers.

Shared canvases (`src/lib/canvas/shared.ts`):

- Reading other members' layers takes a space credential: a delegation token from your own PDS, traded at the owner's PDS (`authorizeSpaceSync`) for a short-lived credential signed with a P-256 key that stays in the tab (`src/lib/atproto/spaceCredential.ts`). `listWriters` on the owner's PDS says who has a layer and at what rev, and `listRecords` on each member's PDS reads it.
- An open shared canvas polls every 3 seconds for two minutes after someone else's change (or opening it), then every 15 seconds; it pauses while the tab is hidden and looks again as soon as you come back. Whose layers to read comes from `listWriters`, the owner's `listMembers`, and for other members the `members` list the owner's app publishes in the owner's layer (only the owner can list members); layers that haven't changed are ignored. Remote changes are merged in while you're not dragging, typing or saving; your unsaved edits are kept, and undo history starts over.
- The owner's "Copy link for members" gives `/shared/{owner did}/{rkey}` (older `/?shared={owner did}/{rkey}` links still work). Opening it after being added joins: the app asks for the shared grant if needed and writes your (empty) layer.
- Removing a member drops their repo from the space, so their cards disappear for everyone. Leaving deletes your layer; the owner deleting the canvas deletes the whole space.
- Known limits: a shared canvas can't go back to private; canvas cards inside it point at your own canvases, which other members can't open; comments written by someone else can't be edited.

The visibility button in the top bar shares the open canvas. It keeps the same rkey, writes the new copy first and then deletes the old one. Spaces have no `swapRecord` yet, so writes are last-write-wins. Canvases are never written to the public repo. A node is a free note, or a pointer to a record:

| Node content     | Points at                                                                                 | Read from                                             |
| ---------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `#recordRef`     | `at://` URI: a Bluesky post, a Semble card or collection, a Margin note, a bookmark, a Skyboard board or task, a Lichen wiki or note | Public appview (posts), Lichen's API (wikis and notes) or the owner's PDS (the rest) |
| `#spaceRecordRef`| `at:space/…` URI: a Skyreader save or highlight                                            | Your PDS's `com.atproto.space.getRecord`, your session |
| `#group`         | Nothing: a titled region. Nodes name it in their `parent` to belong to it                   | The canvas record itself                              |

Nodes store addresses only, never copies, so what a node shows is always the record as it is now. For Skyreader items that also means a canvas never leaks the private save it points to: only its address is in the canvas record.

Edits are written back with `com.atproto.space.putRecord` after a short debounce.

## Permissions

Sign-in asks for `atproto`, `space:app.skyreader.space.canvases?skey=self&collection=app.skyreader.canvas.board&manage=create` (your canvases), and read-only `space:` grants on `app.skyreader.space.saved` and `app.skyreader.space.highlights` (your Skyreader saves and highlights, same shape Skyreader itself asks for). It asks for no `repo:` access (sharing to Semble and making a highlight public ask for theirs when you first do them). If the auth server refuses those, the app remembers that and asks again without Skyreader's spaces, then, if that's refused too, with `atproto` alone: you can look around, but no canvas can be made.

**Before canvases work against a real PDS**, the space declarations have to be published: the auth server resolves every space type in a `space:` scope and answers `invalid_scope` if it can't. The monorepo's `.github/workflows/lexicons.yml` lints `lexicons/` on every PR and publishes it on main. The `canvas` lexicon group needs a `_lexicon.canvas.skyreader.app` TXT record before it can publish (see `docs/OAUTH_SCOPES.md`); the `space` group already has one.

Making or opening a shared canvas asks, the first time, for `space:app.skyreader.space.sharedCanvas?authority=*&collection=app.skyreader.canvas.board&manage=create&manage=update&manage=delete`: write your own layer in any shared canvas you're a member of, and create, update and delete the shared spaces you own.

Making your first highlight or note asks, the first time, for `space:app.skyreader.space.highlights?skey=self&collection=at.margin.note&collection=app.skyreader.highlight.meta&manage=create`, the same grant Skyreader asks for, so Canvas can write notes into your highlights space. Leaving to ask loses nothing: the highlight waits in the tab and is written when you come back.

Making your first highlight public asks for `repo:at.margin.note`, so Canvas can write and delete Margin notes in your public repo, only ever for copies of highlights you make public.

Changing one of your Semble collections asks, the first time, for `repo:network.cosmik.collectionLink` and `repo:network.cosmik.card?action=create&action=delete`: the links that put a card in a collection, and your own card of a page when you add one you have none of. Semble collections are public, so these are public records, written only when you add to or take out of a collection.

A session signed in before sign-in asked for Skyreader gets a Connect button in the Skyreader tab, which asks for the same grants. Bluesky and Semble data, and bookmarks, are public, so reading them needs nothing.

## Code map

- `src/lib/atproto/` OAuth session, scopes, client metadata, URI parsing, public identity and record reads, plain XRPC.
- `src/lib/sources/` one module per data source: `bluesky.ts`, `semble.ts`, `skyreader.ts`.
- `src/lib/canvas/` the record model (`model.ts`, pure and tested), saving (`store.svelte.ts`), live record lookups (`resolve.svelte.ts`), placement (`insert.ts`) and camera (`view.svelte.ts`).
- `src/components/` the Svelte UI.
