---
paths:
  - 'src/lib/components/shelf/{SharedHead,WhoCanSee,ReadAlong,NearbyPiles,Pile,PileGrid,Faces,ShelfPiles,ShelfPage}.svelte'
  - 'src/lib/components/rooms/**'
  - 'src/lib/hooks/useSharedCollection.svelte.ts'
  - 'src/lib/services/{readAlong,rooms,roomCache,finish}.ts'
  - 'src/lib/stores/{rooms,readingAlong,followingRooms}.svelte.ts'
  - 'src/lib/utils/sharedCollection.ts'
  - 'src/routes/rooms/**'
---

# Shared collections

A collection on Semble or Margin, read together. They were reading rooms with a page of their own; now they're
piles on the Shelf. The code still says `room`; **the app and its docs never do**. The words are **Share**,
**Who can see it** (`library.md`), **Read along**, **Stop reading along** and "N reading along".

Three things are kept apart, so that reading along can move to a private group later:

- **The list** is the Semble or Margin collection, named by its at-uri. The reader's own is also a linked
  Shelf collection, whose members are saves. In someone else's, the pieces are `RoomItem`s, **not saves**
  (`pieceAsSave` draws one, with no rkey): anything that needs a save must ask for one first.
- **Who reads along** is a public `readAlong` record per reader, counted through Constellation
  (`readingAlongStore`). Its write and delete go through `services/readAlong.ts`.
- **Read counts** are anonymous, on Skyreader (`room_reads`). Only **Done** pressed on a piece opened from the
  collection adds one (`finishShared`); never count from read state, and never name anyone.

Rules:

- **Never sign anyone up.** Only **Read along** and making a collection public on a new one write the record, and
  both say it's public first. An owner who picked a collection they had isn't shown on it until they press Read along.
- One on the reader's own Shelf opens as their collection, not as someone else's (`sharedByOthers` leaves it out),
  so it's never two piles.
- Its pin and place come from `shelf_shared`, with no row until it's moved. No row means pinned: that's how
  rooms the reader had joined kept their Home lane.
- Two pieces can be one save (a tracking link, and the page it goes to), so a list keyed by `pieceKey` goes
  through `eachOnce` first.
- A collection linked to a bookmark tag is public but has no at-uri, so it can't be read along with.

Addresses: `/shelf?shared=<at-uri>` opens one, `?collection=read-along` is where to find them, `?collection=…&share=<app>`
asks who can see it, back from a permission grant with what they'd chosen (`everything` too; empty, as it is now). `/rooms` redirects, and must go on doing so: people have sent those links.
