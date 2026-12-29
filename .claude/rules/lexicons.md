---
paths:
  - 'lexicons/**'
  - 'backend/src/routes/lexicons.ts'
  - 'docs/OAUTH_SCOPES.md'
  - '.github/workflows/lexicons.yml'
---

# Lexicons

Skyreader's lexicons live in one place, the root `lexicons/app/skyreader/` directory (the backend
imports them from there and serves them at `/.well-known/lexicons/`). Merging to main
publishes them (`.github/workflows/lexicons.yml`); never publish from a branch. A new group needs its
`_lexicon` DNS record first. See `docs/OAUTH_SCOPES.md`.

- `feed/subscription.json` - RSS/atproto subscription record
- `social/follow.json` - In-app follow relationship
- `social/recommend.json` - One-tap public recommendation of an article (any URL)
- `reading/readAlong.json` - Reading-room join record
- `authFull.json` - OAuth permission set covering Skyreader's own collections (see `docs/OAUTH_SCOPES.md`)
- `feed/saved.json` - Saved article record — **metadata only, and not part of the public PDS
  sync.** Written only into a reader's personal _permissioned_ space (never the public repo): the
  reader's private space. See [the spaces memo](../../docs/plans/SPACES_SAVES_SPIKE.md)
- `space/saved.json` - The saved-space type's declaration; sign-in's `space:` scope names it
- `archive/snapshot.json` - One capture of a save's text in that space, its body a `text/html` blob.
  Written one way by `backend/src/services/spaces/snapshots-sync.ts`
- `archive/file.json` - A save's PDF or EPUB in that space, its body the file as a blob, unless the
  reader turned it off. Written one way by the same pass
- `space/savedAccess.json` - Permission set for that space (not requested by OAuth)
- `space/subscriptions.json` - The subscriptions space's declaration: the feed list, kept privately
  (and two ways) for a reader whose feed list isn't public. See `backend/src/services/spaces/subscription-store.ts`
- `space/highlights.json` - The highlights space's declaration: each highlight as Margin's own
  `at.margin.note` plus Skyreader's sidecar, kept privately and two ways. See
  [the plan](../../docs/plans/SPACES_HIGHLIGHTS.md)
- `highlight/meta.json` - That sidecar (`app.skyreader.highlight.meta`, same rkey as the note): pins,
  review state, the full tag list, and the item the highlight is filed under
- `canvas/board.json` - One Skyreader Canvas (`canvas/`), or one member's layer of a shared one:
  positioned cards that hold only addresses, connections, and comments
- `space/canvases.json` - The reader's private canvas space (one per reader, key `self`)
- `space/sharedCanvas.json` - A shared canvas's member space (one per canvas, keyed by its rkey);
  each member writes their own layer there
