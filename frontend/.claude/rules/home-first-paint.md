---
paths:
  - 'src/lib/components/feed/Home*.svelte'
  - 'src/lib/components/feed/homeLane.ts'
  - 'src/lib/utils/{homeSnapshot,homeLayout,laneSort}.ts'
  - 'src/lib/services/cardImages.ts'
  - 'src/service-worker.ts'
---

# Home's first paint

A cold start paints Home's lanes as they were last time, not skeletons. `HomePage` writes what it
shows (titles, sources, image URLs; no reader items) to `localStorage['skyreader-home-snapshot:<did>']`
(`utils/homeSnapshot.ts`) once the live lanes settle, and on a cold start reads it synchronously
and paints it until every store behind it has hydrated (saves and labels from the cache; rooms,
collections and follows from their own loads), or 4s pass. A tile tapped meanwhile opens once its
live lane is there. Random picks for the next start are drawn when the snapshot is written, so the
live lane opens on the same tiles. Those tiles' pictures go into the `skyreader-card-images-v1`
Cache API cache (`services/cardImages.ts`: CORS where the host allows it, opaque otherwise (at most
24, refetched once a session), kept to exactly the snapshot's set), which the service worker answers image requests from; anything not in
it goes to the network. `clearAllData` drops both.

A lane's own order (`HomeLayout.sorts`, `utils/laneSort.ts`) is part of the device's layout, for
Recently saved and collections: Recently saved sorts only the newest it holds, a collection is
sorted whole before it's cut to a lane.
