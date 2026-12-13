# Spike: saved articles on atproto Spaces

**Status:** on. The `SPACES_SAVES_ENABLED` dev flag was removed after the Spaces
public beta (Dec 1): every sign-in asks for the saved-space scope, and the mirror
runs for each session that granted it. The memo below is the spike's record.
**Protocol findings:** [`experiments/spaces-saves/FINDINGS.md`](../../experiments/spaces-saves/FINDINGS.md)

## Why

Skyreader's saves sit in two corners of a quadrant, and the interesting one is
empty:

|                           | Private                         | Public                           |
| ------------------------- | ------------------------------- | -------------------------------- |
| **Skyreader-only**        | D1 `saved_articles` (canonical) | —                                |
| **Portable (Atmosphere)** | **nothing — this is the gap**   | Semble / Margin external backing |

Saves live only in D1. The old `app.skyreader.feed.saved` PDS export was removed
because a public repo made every save publicly visible, which is why the copy
rules say never to claim saves live on the PDS. The one portability path today is
external backing, and it makes the whole Saved list a _public_ foreign
collection.

[atproto Spaces](https://atproto.com/blog/atproto-spaces-alpha) is non-public data
on the protocol: records in per-space permissioned repos on the author's PDS,
gated by a space authority and a membership policy. That is exactly the missing
quadrant. This spike stores saved-article records in a personal space to find out
whether it's real.

## Shape

One personal space per user, owned by the user:

- **Authority** = the user's own DID; the space is hosted on their PDS.
- **Space ref** `at:space/{did}/app.skyreader.space.saved/self` — derivable
  from the DID, so no lookup table.
- **Policy** `com.atproto.personalspace.policy`: only the owner reads, and no
  other writer is tracked. No app allow-list, by choice: which apps may touch a
  reader's saves is decided by the OAuth `space:` scopes they grant, and
  portability to those apps is the point.
- **Records** in `app.skyreader.feed.saved` — the retired collection name, which
  inside a permissioned repo finally means what it says. **Metadata only**: the
  article body stays in D1, same content split the removed export observed. The
  text rides beside it since, as `app.skyreader.archive.snapshot` records with an
  HTML blob (`services/spaces/snapshots-sync.ts`, ARCHIVE_RECORDS.md § Snapshots).
- **rkey identical to the D1 rkey**, so the mapping between the stores is
  implicit and no migration is needed.
- **D1 stays canonical.** The space is a best-effort mirror written under
  `ctx.waitUntil`. A space failure never fails a save.

## What was built

| Piece                                                                                     | Where                                                                                                                   |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Protocol lifecycle experiment (11 checks, incl. outsider-denial and the portability read) | `experiments/spaces-saves/`                                                                                             |
| Record lexicon (metadata-only) + the OAuth permission set                                 | `lexicons/app/skyreader/feed/saved.json`, `.../space/savedAccess.json`                                                  |
| Space refs, record mapping, HTTP signatures, credential flow, XRPC client, transports     | `backend/src/services/spaces/`                                                                                          |
| Flag gate, capability probe, mirror hooks                                                 | `backend/src/services/spaces/mirror.ts`                                                                                 |
| Dual-write on save/delete                                                                 | `backend/src/routes/saved.ts`                                                                                           |
| Dev read-back diff                                                                        | `GET /api/dev/spaces/saved-diff` (`backend/src/routes/dev-spaces.ts`)                                                   |
| Paced backfill + reconciliation of existing saves                                         | `backend/src/services/spaces/backfill.ts`, `migrations/0131_spaces_backfill.sql`, `GET`/`POST /api/dev/spaces/backfill` |
| Tests                                                                                     | `backend/test/spaces-{record,protocol,mirror,backfill}.spec.ts`                                                         |

The backend takes no `@atproto/*` dependency: the alpha SDK assumes Node, and the
Worker already hand-rolls its XRPC. The Node experiment imports the _same_
modules, so Phase 0 exercises the code Phases 1–3 ship rather than a parallel
implementation.

## What the alpha turned out to be

Three findings changed the plan (details and citations in FINDINGS.md):

1. **Writing to your own repo in a space needs no space credential** — plain
   session auth against your own PDS. So the mirror is an ordinary authenticated
   XRPC POST. The credential flow (delegation → key-bound credential → HTTP
   message signature on every request, 2 round trips, 10-minute reusable
   credential) is needed only for reading a space from somewhere that isn't the
   author's session — which is precisely the portability proof. Since Oct 22 a
   credentialed `getRecord` also negotiates a MAC against the author's
   `#atproto_kem` DID-doc key, so the second client needs that public key too.
2. **Space access is requested through a permission set.** As
   `include:<nsid>` naming a **permission-set lexicon** — the reference app's
   shape, though a bare `space:` scope also parses. Ours is committed as
   `app.skyreader.space.savedAccess` (`authority: self`), and is deliberately
   _not_ requested by the live OAuth flow.
3. **`createSpace` takes no member list** — read/write policies and app access
   only, membership afterwards. A personal space needs no `putMember` call.

The alpha has broken the wire format six times since the spike was written
(read/write policies and `putMember` in September; `spaceType`, and HTTP message
signatures replacing DPoP for credentials, on Oct 1; an unsigned credential
exchange, renamed signature and auth scheme, and MAC-authenticated reads on Oct
22; `simplespace` replaced by a single space `policy` on Oct 29; renamed methods,
fields and errors, and MACs as HPKE-keyed HTTP signatures, on Nov 12; space URIs
moved to `at:space/…` on Nov 24). The client tracks
`0.0.0-spaces-alpha-20261124235736`; FINDINGS.md lists each change. Bluesky's Oct
22 notes called Oct 29 the last breaking alpha, and its Nov 12 post said the same
of Nov 12 except for the URI format, which then changed on Nov 24. The public beta
starts Dec 1. That churn is itself evidence for the recommendation below.

## Narrowing the consent screen

The sign-in asks for `space:*?…`, and the reference PDS's consent screen shows a
wildcard type as "All spaces you own". Naming the type needs its declaration
published: `lexicons/app/skyreader/space/saved.json` (`type: "space"`, key
`literal:self`, collection `app.skyreader.feed.saved`). The lexicons workflow
publishes it once `_lexicon.space.skyreader.app` exists; then
`SAVED_SPACE_SCOPE` can name `app.skyreader.space.saved`. The scope asks to
create spaces only (not update or delete them), since Skyreader never changes
or deletes the saved-space.

## Backfill

The live mirror writes only the save in front of it, so a reader's existing
saves need a backfill, and a write the PDS refused needs repairing.
`services/spaces/backfill.ts` does both as one pass, a chain of queued
`spaces.backfill` jobs (the mechanics of the Semble/Margin copy queue):

1. **Scan** pages through the space and reconciles each record with D1.
2. **Settle** deletes the saves another app deleted.
3. **Write** walks `saved_articles` by id and puts each save the space lacks or
   that changed here.

**The space is the source of truth**, so another app can write, edit and delete
a reader's saves there. `spaces_mirror_state` holds what the two sides last
agreed on per save: the space record's CID and the CID of the record D1's row
maps to. That tells a scan which side moved:

| In the space | In D1   | Agreed before?        | Means              | Pass does                |
| ------------ | ------- | --------------------- | ------------------ | ------------------------ |
| record       | save    | yes, same CID         | in step            | nothing                  |
| record       | save    | yes, other CID        | edited elsewhere   | pull it into D1          |
| record       | save    | no                    | first pass         | agree if equal, else put |
| record       | no save | no                    | written elsewhere  | import it as a save      |
| record       | no save | yes                   | deleted here       | delete the record        |
| no record    | save    | yes                   | deleted elsewhere  | trash the save (settle)  |
| no record    | save    | no / D1 changed since | new or edited here | put it (write)           |

Skyreader never deletes a record it didn't write, and never deletes a save whose
record a scan listed (even one it couldn't read). Guards keep a lost space from
deleting saves: until a reader's first pass finishes, nothing the space lacks is
deleted from D1 (it's put back); a scan that finds every agreed record gone, or
more than a quarter of them (and more than 2), treats the space as reset and
puts them back; and a listing that stops short of its end (a stuck cursor)
deletes nothing. What settle takes out goes to `saved_trash` for 30 days (the row whole, its
collection places, its files and snapshots left where they are), restorable from Settings, then
the hourly cron deletes it for good (`services/saved-trash.ts`). Uploaded PDFs and EPUBs are mirrored like other saves, with no `url` (an edit from another app keeps their kind). Imports take only
TID-shaped rkeys (Skyreader's routes can't edit or delete any other) and skip a
URL or feed item already saved here. Known gaps: imports don't count against the
monthly save limit, a pull overrides a local edit the live mirror failed to
send, and migration 0131 was edited in place (unshipped; a dev database that
applied an earlier version needs a reset). An imported save gets the metadata only, with no article body or snapshot yet
(whether the reader fetches one on open is untested). A URL already saved here under another rkey
isn't imported (and the record is left alone). Pulling an edit leaves the URL as
it was. Other apps' writes reach D1 at the next pass (the firehose doesn't carry a
space). A device loading its saves (`GET /api/saved`) starts one at most every
half hour, once the first pass has finished (`maybePullSaves`), and that pass
also sends out edits made here, which the live mirror doesn't write. A pulled
edit or an imported save stamps `updated_at`, so devices that already hold the
list see it through `GET /api/saved/updates`.

Pacing: since the Nov 24 alpha a space has its own write budget on the reference
PDS (5,000 points an hour, 35,000 a day; a create costs 3, a delete 1), apart
from the public repo's. A pass spends at most half the daily budget, spread
evenly: about 240 new records an hour, so 10,000 saves take about two days. It
also stops while the PDS reports less than half its budget left, or on a 429,
and resumes when the window resets. Reads cost nothing against the budget, so a
pass over an up-to-date space writes nothing.

The first mirrored save starts a pass, once per reader; `POST
/api/dev/spaces/backfill` starts another and `GET` reports progress. The
15-minute cron restarts a chain that went quiet. Whether a PDS reports the space
budget in its own RateLimit headers is unknown until a live run.

Settings shows it, with the flag on and saves kept on Skyreader: a "Private
Atmospheric backup (preview)" row under Saved articles, from the same `GET`
(how many saves the space holds, out of how many, and whether a pass is under
way, waiting on the budget, stalled or done), with a button that `POST`s a new
pass when saves are missing. With the flag off the route isn't mounted and the
row isn't drawn. Its copy is in `frontend/src/lib/utils/spaceBackup.ts`. It
asks the reader to sign in again when their session lacks the space scope
(a reader who signed in before the flag was on), says "checking" rather than
showing a count during the scan (which rebuilds the count from the space), says
a pass is retrying when its last hop failed, offers "Check again" when the PDS
had no Spaces, and names the saves a turned-off Semble/Margin backup left
behind, which have no record uri and so are never mirrored.

## Demo checklist

Start from an account with **backing off** (a backed save skips the mirror by
design, so the space would look broken).

1. Run a spaces PDS: `docker run -p 2583:2583 ghcr.io/bluesky-social/atproto:pds-spaces-alpha`.
2. `cd experiments/spaces-saves && SPACES_PDS_URL=http://localhost:2583 npm run lifecycle`
   — 15/15 is the gate. If the outsider is _not_ denied, stop the spike.
3. Point a session at the spaces PDS and `./scripts/dev-local.sh` (the
   diagnostic routes below answer on localhost only).
4. Save an article in the reader; delete another.
5. `GET /api/dev/spaces/saved-diff` → `inSync: true`.
6. Read the same record back with the Phase 0 script's credential path — a second
   client, its own credentials, the same data. That is the portability claim,
   demonstrated outside Skyreader.

## Recommendation

**(c) too early to ship — revisit at beta, and revisit as option (a).**

The protocol fits the gap better than expected, and the integration cost is lower
than the plan assumed: writes are ordinary session-authed XRPC, records map to D1
rows one-to-one, and the whole path is one env var wide. Nothing about the design
argues against it.

Everything blocking is operational:

- **No user can use it.** No production PDS implements Spaces. Until PDS coverage
  is real, a user-facing "private Atmospheric backup" toggle would be a switch
  that fails for every account.
- **Alpha terms forbid it.** Weekly breaking changes, no backups, destructive
  migrations, the sandbox is deleted at the end of the alpha, production use
  explicitly prohibited.
- **Best-effort mirroring drifts.** D1 is canonical and `saved-diff` makes drift
  visible. The spike now has the backfill and reconciliation pass a ship needs
  (see "Backfill" below), but it has only run against fakes.

When it does land, it should land as **(a) a third backing option — "private
Atmospheric backup" — alongside Semble and Margin**, not as (b) the canonical
store. Backing is already the concept "your saves also live somewhere portable";
Spaces adds the private variant of it, and the settings surface, the enable/
disable flow, and the user's mental model all exist. Making the space canonical
would mean betting the Saved list on an alpha protocol for no reader-visible gain.

Before any user-facing ship:

- request `include:app.skyreader.space.savedAccess` in `config/scopes.ts` and the
  client metadata — kept out of `GRANULAR_SCOPES` so it doesn't force existing
  users through re-auth, and checked against the scope-string reconstruction on
  the refresh path;
- the backfill below, measured against a real PDS's space write budget, and a
  schedule for its reconciliation passes (today only the first save and the dev
  route start one);
- decide the interaction with external backing (both on at once?);
- and update the CLAUDE.md copy rule. Today "saves never live on the PDS" is
  exactly true. A shipped space mirror makes saves live in a _permissioned_ repo
  on the PDS — still not public, still not the public repo the old export used.
  The copy would need to say that precisely, or it will read as the thing we
  removed.
