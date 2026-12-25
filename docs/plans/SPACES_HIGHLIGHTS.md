# Highlights in a private space

Status: shipped behind the `space:app.skyreader.space.highlights` sign-in scope. Design discussion:
the "Highlights and notes in spaces" Claude Doc in the project thread. Code:
`backend/src/services/spaces/highlights-sync.ts` (the sync) and `highlight-records.ts` (the
mapping, pure).

## What it is

A reader's highlights and notes, kept in their own **highlights space**
(`app.skyreader.space.highlights`, key `self`) on their PDS, two ways. Private: readable only by the
reader and apps they allow. D1 stays canonical for what the app reads; the space is never awaited
by a request.

Each highlight is two records under one record key:

- **`at.margin.note`**, Margin's own lexicon, unchanged: the passage (`TextQuoteSelector`), the
  page (`target.source`, its title), the note (`body`), tags (Margin's limits: 10, 64 bytes / 32
  graphemes each), `motivation` `highlighting` or `commenting`, `generator` Skyreader. Reusing it
  means an app that reads Margin notes can read these, once it can read a space.
- **`app.skyreader.highlight.meta`**, Skyreader's sidecar (same rkey, the lexinomicon sidecar
  pattern): the highlight's id, the item it's filed under (`subject.itemKey`/`itemType`), the full
  tag list, pins, review state (`lastReviewedAt`, `rereadAt`, `reviewIntent`), source metadata,
  Margin linkage, and `extra` (canonical JSON of any field this lexicon doesn't name yet, so a new
  per-highlight field round-trips with no lexicon change).

Its own space, not the saves space: decided in the design doc, so a reader (or another app) can be
allowed one without the other.

## Record keys

Derived, not stored: `highlightSpaceRkey` makes a TID from the highlight's `createdAt` (so keys sort
by time) and a hash of its id (the low microseconds and the clock id), so every device and every
pass agrees on a highlight's key with no D1 write-back and no frontend change. A highlight that came
from a record (`margin:<tid>` from the Margin import, `space:<tid>` from this space) keeps that tid.

Publishing to Margin still writes its own public record with its own key; the private note and the
public one are separate records.

## The sync

A pass per reader, as a chain of queued `spaces.highlights` jobs (the chain mechanics of
`spaces/backfill.ts`: token + seq claims, paced hops, back-off then stall):

1. `scan_notes`, `scan_meta`: list both collections, noting each record's CID in
   `spaces_highlight_state.seen_*` (listing is free).
2. `reconcile`: load the reader's live highlights (merged across alias rows by id, newest row wins,
   as the client does), map each to its two records and their CIDs, and compare key by key with
   what the space listed and what the two last agreed on (`note_cid`/`meta_cid`, and
   `d1_note_cid`/`d1_meta_cid`, the records D1 mapped to then):
   - D1 moved from its agreed CIDs: put the records (edited here). If the space moved too,
     Skyreader's edit is kept, as the Margin sync keeps it.
   - Only the space moved: fetch and apply to D1 (edited elsewhere). A note edit changes the
     passage, note and tags; a sidecar edit changes Skyreader's fields. The D1 write is a
     compare-and-swap on each row's props as the hop read them, so a device's write in between
     wins, and it leaves `client_updated_at` alone, so a device's queued write from before still
     lands. A record Skyreader can't read back (no longer a passage note, a sidecar that isn't
     its own) gets Skyreader's copy put back.
   - Agreed, unlisted, highlight still here: deleted elsewhere, so the highlight is removed from
     D1. Only when the scan saw the whole space and a pass has finished before (`synced_at`), and
     not in bulk: more than 2 and more than a quarter of the agreed notes missing at once, or every
     one of them gone with its sidecar too (a reset space, however few), puts them back instead.
   - Imports and refusals keep a hop inside the invocation: at most 100 fetches, 50 puts' worth of
     write points and about 400 D1 statements, checked between keys.
   - Agreed, highlight gone here: delete both records.
   - A listed note no one agreed on and no highlight owns: another app wrote it. A passage note on
     a web page is imported (`space:<rkey>`, onto the reader's save of that URL, else onto the URL
     as an article key), additively via `MERGE_HIGHLIGHTS_CONFLICT`. Only a note whose key is a TID: its
     id has to name the same key again. Anything else (a bookmark, a
     note with no passage) is left alone and remembered with `highlight_id` NULL, so it's never
     taken for a deleted highlight.
   - A record the PDS refuses (400) is skipped, doesn't count as work, and is remembered by CID
     (`refused_*_cid`) so it isn't tried again until Skyreader's copy changes. A record gone since
     the scan (RecordNotFound) has its listing forgotten; any other read error fails the hop, which
     backs off.

   Writes are paced to `HIGHLIGHTS_POINTS_PER_HOUR` (a quarter of the 35,000-a-day space budget,
   spread over the day); a 429 ends the hop. The pass ends when a reconcile hop does nothing.

**When a pass runs.** A write that touches highlights (`POST /api/highlights`, a `/api/labels*` write
whose body names the `highlights` label, and `/api/saved/import`) asks for one, debounced 2 minutes; a
write during a pass marks it `dirty`, and it runs again when it ends. `GET /api/labels` is how other
apps' changes arrive: at most once a minute it has the space's notes listed and compared with what the
last pass saw, and asks for a pass when they differ (up to 2,000 notes; a larger space waits for the
next line). The web app pulls labels again 30 and 90 seconds after each pull, to fetch what came in. Every 30 minutes it asks for one regardless, which
is what picks up a sidecar another app edited. `GET /api/spaces/highlights`
starts the first pass; `POST` asks for one now. The 15-minute cron restarts chains that stopped.

## What stays out

- **Highlights with no web address** (uploaded PDFs and EPUBs, feed items with only a guid): a
  Margin note needs `target.source`. Tracked as an atplan goal to revisit.
- Field limits beyond tags are left to the PDS: a record it refuses is skipped and counted as not
  backed up.

## Setup

- Publish `lexicons/app/skyreader/space/highlights.json` before the scope works: sign-in drops a
  `space:` scope whose type it can't resolve.
- `app.skyreader.highlight.meta` is a new NSID group: it needs a `_lexicon.highlight.skyreader.app`
  TXT record before `goat lex publish` can publish it (see `docs/OAUTH_SCOPES.md`).
- Readers signed in before this ask for the scope from Settings → Library & privacy → Highlights (**Allow**).

## Tables

`spaces_highlight_state` (per reader and record key: the agreed and seen CIDs, and the highlight id)
and `spaces_highlight_runs` (per reader: the pass's chain state and counts). Migration 0135.
