---
paths:
  - 'src/lib/components/shelf/{SharedHead,ShowReading,WhoCanSee,ReadAlong,NearbyPiles,Pile,PileGrid,Faces,ShelfPiles,ShelfPage}.svelte'
  - 'src/lib/components/rooms/**'
  - 'src/lib/hooks/useSharedCollection.svelte.ts'
  - 'src/lib/services/{readAlong,rooms,roomCache,finish}.ts'
  - 'src/lib/stores/{rooms,readingAlong,followingRooms}.svelte.ts'
  - 'src/lib/utils/sharedCollection.ts'
  - 'src/routes/rooms/**'
---

# Shared collections

A public collection on Semble or Margin, which others can read together. They were reading rooms with a page of their own; now they're
piles on the Shelf. The code still says `room`; **the app and its docs never do**. The words are **Share**,
**Who can see it** (`library.md`), **Add to my Shelf**, **Take off my Shelf**, **Show you're reading**,
**Stop showing you're reading** and "N reading". A collection is a list first: reading together is said only
once somebody is.

Four things are kept apart, so that showing you're reading can move to a private group later:

- **The list** is the Semble or Margin collection, named by its at-uri. The reader's own is also a linked
  Shelf collection, whose members are saves. In someone else's, the pieces are `RoomItem`s, **not saves**
  (`pieceAsSave` draws one, with no rkey): anything that needs a save must ask for one first.
- **On the Shelf** is private: `added` in `shelf_shared`. Making one public, or adding one, tells nobody.
- **Who's shown reading** is a public `readAlong` record per reader, counted through Constellation
  (`readingAlongStore`). Someone shown on one has it on their Shelf too (`roomsStore` is both, each with `shown`), and hiding keeps it
  there. All of it goes through `services/readAlong.ts`.
- **Read counts** are anonymous, on Skyreader (`room_reads`). Only **Done** pressed on a piece opened from the
  collection adds one (`finishShared`); never count from read state, and never name anyone.

Rules:

- **Never sign anyone up.** Only **Show me** and **Show me too** write the record, each beside a line saying
  anyone can see it. Not adding one to the Shelf, and not making one public.
- **Say it's public once.** Its owner's page has the **Anyone** button, and nothing else on the page repeats it.
  Where it's kept, who adds and when it synced are in that button's dialog; the rest is in the ⋯ menu.
- One on the reader's own Shelf opens as their collection, not as someone else's (`sharedByOthers` leaves it out),
  so it's never two piles.
- Its pin and place come from `shelf_shared`, where one they're shown on has no row until it's moved. No row means pinned: that's how
  rooms the reader had joined kept their Home lane.
- Two pieces can be one save (a tracking link, and the page it goes to), so a list keyed by `pieceKey` goes
  through `eachOnce` first.
- A collection linked to a bookmark tag is public but has no at-uri, so nobody can be shown reading it.

Addresses: `/shelf?shared=<at-uri>` opens one, `?collection=read-along` is where to find them, `?collection=…&share=<app>`
asks who can see it, back from a permission grant with what they'd chosen (`everything` too; empty, as it is now). `/rooms` redirects, and must go on doing so: people have sent those links.
