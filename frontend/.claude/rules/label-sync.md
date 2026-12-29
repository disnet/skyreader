---
paths:
  - 'src/lib/stores/itemLabels.svelte.ts'
  - 'src/lib/services/{readDelta,readSync,sync-queue}.ts'
  - 'src/lib/utils/{readProgressKeys,keyedSignals.svelte}.ts'
  - 'src/lib/hooks/useParagraphTracking.svelte.ts'
  - 'src/lib/components/feed/SavedReader.svelte'
---

# Label sync

Two forward deltas, both in `itemLabels.svelte.ts`: `GET /api/reading/positions` for `read`, and
`GET /api/labels?labels=…` for tagged/archived/readProgress/highlights. Four rules keep them from
diverging across devices — each one is a bug that was actually shipped:

- **The cursor is compound `(updated_at, id)`**, base64 on the wire, and it is the last row
  _delivered_, never a clock reading. `updated_at` has one-second resolution, so a timestamp-only
  cursor with a strictly-greater predicate silently dropped every row written in its own second and
  never offered them again. A legacy numeric cursor is still accepted (read as `(seconds, 0)`).
- **The cursor moves only after the Dexie write succeeds.** It used to be committed in a separate
  `try`, so a failed IndexedDB write lost the batch _and_ skipped past it — permanently, since the
  delta is forward-only. Both deltas are paged; drain until `hasMore` is false.
- **Conflicts resolve by user time, not arrival time.** Every write carries `updatedAt` (unix ms —
  the sync queue's own enqueue time, or `Date.now()` for an optimistic call), and the server keeps
  the later one. Without it, a queue draining an hour late re-marked-unread something the user had
  since read elsewhere. `planReadDelta` applies the same comparison inbound; `readProgress` merges
  by `props.lastReadAt` (never `paragraphIndex` — re-reading legitimately moves backwards).
- **Timestamps are milliseconds everywhere in the label store.** Server rows arrive in seconds and
  are converted once, at the boundary (`localTimestamps`).

**Reactivity is per key, not per map.** `labelMap` / `labelsByItem` are plain Maps; per-item
reads (`hasLabel`, `getLabel`, so `isRead`, `getTagsForItem`, …) track that item's signal and the
whole-map scans (`readPositions`, `allTags`, …) track the label they scan for
(`utils/keyedSignals.svelte.ts`). A mutation must go through `addToState` / `removeFromState` and
then `triggerReactivity()`, which bumps only what changed — so marking one item read re-runs that
card, not every card on screen. A new query method must read through `getLabel`/`hasLabel` (or
track the label) or it won't update.

**A save's reading position is restored across its aliases.** `readProgress` is written under the
open reader's display key, which depends on the surface (a save's AT-URI, a link URL, an unsynced
save's guid or rkey), so the reader restores the newest position across the save's keys
(`utils/readProgressKeys.ts` → `getLatestReadProgress`), as Home's Continue reading already did. A
feed article or document keeps its own key: a paragraph index only means something in the body it
was counted in. Opening an item also pulls the deltas, and restores a place that lands late only if
the reader hasn't scrolled, stepped or turned a page yet (`readerMoved`, `pagedLandedPage`). A
queued position is written at once when the page is hidden or the reader closes, and the store
debounces per item, stamping `lastReadAt` when the position is handed over.

Freshness: `refreshFromBackend` pulls both, plus `itemLabelsStore.pullDelta()` on `online` (after
the queue drains), on `visibilitychange`, and on a 5-minute while-open timer — all gated to one
pull a minute — and on opening an item in the reader (gated to one per 10 seconds). There is deliberately **no push channel**: a no-change delta is one indexed query
returning zero rows, and the product is calm.
