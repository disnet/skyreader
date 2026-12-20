# epsilon

A visual canvas for thinking, built on atproto. You arrange things that already live in your account (Bluesky posts, Semble cards and collections, Skyreader saves and highlights) next to your own notes, draw connections between them, and the canvas itself is saved as a record in your own repo.

## Running it

```sh
npm install
npm run dev      # http://127.0.0.1:5173 (must be 127.0.0.1, not localhost, for the OAuth loopback client)
npm test         # model and parsing tests
npm run check    # svelte-check + tsc
```

Sign in with your handle. In development the app is an atproto OAuth loopback client, so nothing has to be hosted.

Deployed, the OAuth `client_id` is `<origin>/client-metadata.json`, served by a Cloudflare Pages Function (`functions/client-metadata.json.ts`) from the origin it's requested on. Nothing about the address is baked into the build, so production, a custom domain and preview deploys all work as they are.

### Cloudflare Pages

`.github/workflows/deploy.yml` deploys production on every push to `main` (or by hand) and a preview for every PR from this repo, creating the Pages project on its first run. After deploying it checks that `/client-metadata.json` names itself. It needs, once, the secrets `CLOUDFLARE_API_TOKEN` (with Cloudflare Pages: Edit) and `CLOUDFLARE_ACCOUNT_ID`, and optionally a `PAGES_PROJECT` variable (default `epsilon`).

`.github/workflows/ci.yml` runs the type check, tests and build on every PR.

## Using the canvas

- Drag items from the left panel onto the canvas, or click **+** to drop one in the middle of the view.
- The panel opens on **Inbox**: your Skyreader highlights and saves, Semble cards, Bluesky likes and your own posts in one list, newest first. The menu beside the filter box narrows it to one kind (only kinds you have show up) or switches to browsing one source, and by default it hides what's already on the open canvas, so it reads as what's left to sort. Likes are read from the `app.bsky.feed.like` records in your repo, so they need no extra permission.
- A Semble collection lands as a frame with its cards in it.
- Double-click empty space to write a note; double-click a note (or press Enter) to edit it.
- Drag on empty space to draw a selection box. It stays around what it selected: drag it to move them, or use its Group and Delete buttons. Shift-click adds to the selection.
- Right-button drag pans, from cards too (article text keeps its usual menu, for copying). Shift-drag, Space-drag or middle-button drag pans too (and on a touch screen, a one-finger drag). Scrolling pans too.
- Press **G** (or the Group button) to draw a group around the selection, or start an empty one. Name it by double-clicking its title, and move it by its title. Membership is explicit: drop a card onto a group to add it (the group lights up), drag it out to take it out. Moving a group over other cards doesn't pick them up. Ungroup removes the group and keeps its contents.
- Drag the blue dot on a node's right edge onto another node to connect them. A new or clicked connection offers labels (supports, contradicts, example of, leads to, questions, any you've used before, or your own).
- On a highlight, **Show in article** finds the Skyreader save it came from (placing it beside the highlight if it isn't on the canvas yet), scrolls its text to the passage and marks it.
- Pinch or Ctrl/⌘-scroll to zoom. Delete removes the selection.

## Data

One `com.disnetdev.epsilon.canvas` record per canvas (`lexicons/com/disnetdev/epsilon/canvas.json`). It holds positioned nodes, the connections between them, and comments clipped to them.

The record is shaped to be one member's *layer* of a canvas, so the same lexicon can later carry a canvas shared in a space, where each member writes only to their own repo (`src/lib/canvas/record.ts`):

- Each member's nodes, connections and comments live in their own layer. Their changes to someone else's items go in their `patches`.
- Fields are merged in groups: a node's place, size, colour and content; a connection's meaning and route; a comment's resolved flag; and whether an item was removed. Each group comes from whichever layer stamped it last (`stamps`, in ms), with ties going to the later DID.
- Note text on a shared canvas also merges character by character: each layer keeps its own Yjs edits per note (`texts`), and a note's text is everyone's edits applied together, so two people typing in one note both keep their words (`src/lib/canvas/noteText.ts`). `text` is still written beside them for older builds. Comments work the same way: anyone can edit one, and concurrent edits merge.
- Stamps are worked out when saving, by comparing with what was last written, so only groups that changed get a new one.
- Which comments are shown open (`view.notesOpen`) is per viewer and isn't merged.

A canvas kept by one account is simply a single layer. Records written before this kept comments inside their node (`notes`, `notesOpen`); those are still read, and are written in the new shape on the next save.

Each canvas is either:

- **Private** (the default): stored in your personal epsilon Space, `at:space/{your did}/com.disnetdev.epsilon.space/self`, which epsilon creates the first time it saves one. Only your own session can read it.
- **Public** (no longer offered): an ordinary record in your repo, readable by anyone. Canvases made public before still open, and can be moved to private or shared, but no canvas can be made public any more.
- **Shared**: a memberspace of its own, `at:space/{owner did}/com.disnetdev.epsilon.shared/{rkey}` (`lexicons/com/disnetdev/epsilon/shared.json`). The owner adds members by handle; each member writes their own layer, under the same rkey, into their own repo in that space. Everyone's view is the merge of all layers.

Shared canvases (`src/lib/canvas/shared.ts`):

- Reading other members' layers takes a space credential: a delegation token from your own PDS, traded at the owner's PDS (`authorizeSpaceSync`) for a short-lived credential signed with a P-256 key that stays in the tab (`src/lib/atproto/spaceCredential.ts`). `listWriters` on the owner's PDS says who has a layer and at what rev, and `listRecords` on each member's PDS reads it.
- An open shared canvas polls every 3 seconds for two minutes after someone else's change (or opening it), then every 15 seconds; it pauses while the tab is hidden and looks again as soon as you come back. Whose layers to read comes from `listWriters`, the owner's `listMembers`, and for other members the `members` list the owner's app publishes in the owner's layer (only the owner can list members); layers that haven't changed are ignored. Remote changes are merged in while you're not dragging, typing or saving; your unsaved edits are kept, and undo history starts over.
- The owner's "Copy link for members" gives `/?shared={owner did}/{rkey}`. Opening it after being added joins: epsilon asks for the shared grant if needed and writes your (empty) layer.
- Removing a member drops their repo from the space, so their cards disappear for everyone. Leaving deletes your layer; the owner deleting the canvas deletes the whole space.
- Known limits: a shared canvas can't go back to private; canvas cards inside it point at your own canvases, which other members can't open; comments written by someone else can't be edited.

The visibility button in the top bar moves the open canvas to private or shared. It keeps the same rkey, writes the new copy first and then deletes the old one. Public writes use `swapRecord`; Spaces have no equivalent yet, so private writes are last-write-wins. A node is a free note, or a pointer to a record:

| Node content     | Points at                                                                                 | Read from                                             |
| ---------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `#recordRef`     | `at://` URI: a Bluesky post, a Semble card or collection, a Margin note                   | Public appview (posts) or the owner's PDS (the rest)  |
| `#spaceRecordRef`| `at:space/…` URI: a Skyreader save or highlight                                            | Your PDS's `com.atproto.space.getRecord`, your session |
| `#group`         | Nothing: a titled region. Nodes name it in their `parent` to belong to it                   | The canvas record itself                              |

Nodes store addresses only, never copies, so what a node shows is always the record as it is now. For Skyreader items that also means a canvas never leaks the private save it points to: only its address is in the public record.

Edits are written back with `putRecord` after a short debounce, guarded by `swapRecord` so two open tabs can't silently overwrite each other.

## Permissions

Sign-in asks for `atproto repo:com.disnetdev.epsilon.canvas` (public canvases) and `space:com.disnetdev.epsilon.space?skey=self&collection=com.disnetdev.epsilon.canvas&manage=create` (private canvases). If the auth server refuses the space scope, epsilon remembers that, signs in again with the repo scope alone: older public canvases still open, but no new canvas can be made.

**Before private canvases work against a real PDS**, the space declaration (`lexicons/com/disnetdev/epsilon/space.json`) has to be published: the auth server resolves every space type in a `space:` scope and answers `invalid_scope` if it can't. `.github/workflows/lexicons.yml` lints `lexicons/` on every PR and publishes it on main. It needs, once: a `_lexicon.epsilon.disnetdev.com` TXT record (`did=<publishing account's DID>`), a `LEXICON_ACCOUNT` repo variable with that DID, and a `LEXICON_APP_PASSWORD` repo secret. After the DNS record exists, run the workflow by hand on main.

Making or opening a shared canvas asks, the first time, for `space:com.disnetdev.epsilon.shared?authority=*&collection=com.disnetdev.epsilon.canvas&manage=create&manage=update&manage=delete`: write your own layer in any shared canvas you're a member of, and create, update and delete the shared spaces you own. `shared.json` needs publishing like `space.json` before this works.

The Skyreader tab asks, the first time you open it, for read-only `space:` grants on `app.skyreader.space.saved` and `app.skyreader.space.highlights` (same shape Skyreader itself asks for). Bluesky and Semble data is public, so reading it needs nothing.

## Code map

- `src/lib/atproto/` OAuth session, scopes, client metadata, URI parsing, public identity and record reads, plain XRPC.
- `src/lib/sources/` one module per data source: `bluesky.ts`, `semble.ts`, `skyreader.ts`.
- `src/lib/canvas/` the record model (`model.ts`, pure and tested), saving (`store.svelte.ts`), live record lookups (`resolve.svelte.ts`), placement (`insert.ts`) and camera (`view.svelte.ts`).
- `src/components/` the Svelte UI.
