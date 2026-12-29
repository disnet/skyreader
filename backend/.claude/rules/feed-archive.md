---
paths:
  - 'src/routes/{timeline,ingest,documents,feeds-v2,sync,subscriptions}.ts'
  - 'src/services/{document-store,document-flags,standard-site,subscription-sync,firehose-subscription,jobs,backlog-skip}.ts'
  - 'src/durable-objects/jetstream-poller.ts'
  - 'src/services/{atmosphere-graph-import,atmosphere-subscription-sync}.ts'
---

# The feed archive and the document store

**Feed reads are served from D1, not the proxy.** The Fly.io proxy is the crawler: it pushes new
and edited items into `feed_items` (`POST /api/internal/ingest`), pulls the set of feeds to
crawl (`GET /api/internal/crawl-set`), and reports which feeds are failing to crawl
(`POST /api/internal/feed-health`) — all authenticated with the shared `FEED_PROXY_SECRET`
(fail-closed when unset). A client refresh is one `GET /api/v2/timeline` — a single query joining
subscriptions and read state. Because reads never touch the crawler, a broken feed just goes quiet;
the health report is the only thing that tells a reader its feed is dead rather than idle, and its
payload is the COMPLETE unhealthy set (recovery = absence from the next report). All three internal
endpoints stamp `sync_state.crawler_heartbeat_at`, and the timeline reports `ingestActive` as the
AND of that heartbeat and `sync_state.timeline_enabled` — the operator's rollout gate. A crawler
heartbeat only says a crawler is attached; it arrives seconds into a backfill that takes hours, so
the gate is what actually admits readers to the archive (and, set back to `'0'`, is the fast
rollback that returns every client to the legacy batch path with no deploy). Either half false and
clients stay on `/batch`; the request short-circuits rather than building a page they will discard.
See `docs/plans/D1_FEED_TIMELINE.md`. The proxy is still on the path for `/api/extract`, feed
discovery, and social context — plus the one crawl per new subscription (`warmFeedIntoArchive`)
and the subscription-gated pull-through in `/api/v2/feeds/fetch`.

**standard.site documents are in D1 too.** The JetstreamPoller DO drains
`site.standard.document` (+ its `app.standard-reader.collection` sidecar) straight into
`documents_v2`, filtered server-side to the subscribed-author DID set; `/api/v2/documents/batch`
and `/api/v2/documents/get` serve from D1 once `sync_state.documents_v2_enabled` is `'1'` and from
the proxy until then, wire-identical either way. Writes have their own switch
(`documents_ingest_enabled`) so a flood can be paused without touching reads or the subscriptions
stream; it stops every background write — the drain, the poller's back catalogues and the cron's
reconcile — leaving only the operator backfill endpoint. Every path that creates an
`atproto.documents` subscription — the API, the Atmosphere subscribe button, the Atmosphere graph
import, the PDS→local subscription pull, and a subscription mirrored in by the poller — queues a
`documents.backfill` job (`services/jobs.ts`), which runs `ensureAuthorDocuments` in its own
invocation, because a subscription whose author was never listed serves
`status:'error'` on every poll until something lists them. (Those subscribe/sync paths are
deliberately **not** gated by `documents_ingest_enabled`: a reader subscribing during an incident
should still see their linkblog, and each walk is one author, deduped to one an hour. The switch
governs the background loops — the drain, the poller's held authors, the cron's reconcile.)

**The budget everything here is sized against** is `D1_QUERIES_PER_INVOCATION`: 1,000 per Worker
invocation, counting each statement inside a `batch` separately _and_ sharing that ceiling with
outbound `fetch()`es (it is the read-subrequest limit), so `document-store.ts` counts both as
subrequests. A `QueryLedger` is per invocation, not per loop: the cron's two reconcile passes
share one, the operator endpoint's batch shares one, and `/api/sync` threads one through both of
its halves so the walks it schedules are admitted against what the request has already spent.
Each fan-out asks `canAffordBackfill` before starting an author and leaves the rest in the
reconcile queue rather than throwing halfway through a walk that has already written rows.
`BACKFILL_QUERY_COST` is a true worst case — every per-row term is either one statement (the
prune is a single `updated_at`-scoped DELETE; the sidecars are one read plus one capped batch) or
capped (`MAX_SITE_RESOLVES_PER_BACKFILL`, `MAX_COLLECTION_WRITES_PER_BACKFILL`,
`MAX_BLOB_INFLATIONS_PER_BACKFILL`). A walk resolves
the author's DID once for both of its listings and every blob it fetches (`PdsMemo`, now on the
apply context) — `resolvePdsUrl` is an uncached fetch,
and the second one is a subrequest the listing term does not budget. A Leaflet post over ~100 KB
offloads its pages to a blob (`content.blobPages`), as a long Offprint post does its `items` (`content.blob`); `inflateBlobContent` fetches either at write
time; that is the one per-row PDS fetch here, so a walk spends at most
`MAX_BLOB_INFLATIONS_PER_BACKFILL` of them and stamps `updated_at` on a row it already inflated
rather than overwriting it with the listing's stub — which is what lets successive reconcile passes
converge on a whole offloaded back catalogue instead of re-fetching the same ten bodies. The sidecar cap is the floor
that arithmetic leaves at every other cap at once, not a flat limit: a walk spends its unspent
headroom on sidecars and records what it still couldn't afford as `collections_pending`, which
keeps the author in the reconcile queue instead of parking them for an interval. The same ceiling
is why an applied event costs a single statement: the cap eviction and bookkeeping settle once per
author at the end of a cycle. The drain also reads each author's kept set once per cycle and skips
a write the cap would evict straight away (older than everything kept), so a subscribed author's
archive import costs one read, not a write per document. **Still unbounded:** the PDS→local subscription pull's insert batch
is one statement per restored row, capped only by the plan's mirror limit (1000/5000), so a very
large restore can exhaust the invocation on its own — it charges the ledger (which is what stops
walks being scheduled on top of it) and logs `subscription_pull_batch_large`, but nothing chunks
it. See `docs/plans/DOCUMENTS_TO_D1.md` and RUNBOOK §4e.
