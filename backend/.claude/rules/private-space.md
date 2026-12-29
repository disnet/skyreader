---
paths:
  - 'src/services/spaces/**'
  - 'src/services/archive/**'
  - 'src/routes/{spaces-intro,dev-spaces,lexicons}.ts'
---

# The reader's private space

A reader who backs their saves with Semble or Margin has no saves, text or files mirrored here (`backfill.ts`,
`snapshots-sync.ts`).

The lexicons (in the repo-root `lexicons/`) behind the private spaces, and what keeps each one
(`services/spaces/`, `docs/plans/SPACES_SAVES_SPIKE.md`):

```
feed/saved.json             - Saved article — METADATA ONLY, and only ever written
                              into a user's personal atproto Space (never the
                              public repo). Mirrored for sessions that
                              granted the space scope.
  - savedAt (required)
  - url, title, description, author, domain, image
  - contentType, wordCount, publishedAt, source, itemGuid
  - NO article body: content stays in D1

space/saved.json            - the space type's declaration (type: "space", key
                              literal:self, collections feed.saved,
                              archive.snapshot and archive.file). An auth server
                              needs it published before a `space:` scope may name
                              app.skyreader.space.saved instead of `*`.

space/subscriptions.json    - the subscriptions space's declaration (collection
                              feed.subscription). With the feed list not public, the
                              subscription sync runs against this space instead of
                              the public repo (services/spaces/subscription-store.ts:
                              SpaceSubscriptionStore answers PDSClient's four calls),
                              two ways, with removals told apart by
                              spaces_subscription_state, mass removals held back,
                              and another app's edits to a feed pulled in when
                              its record's CID moves from the agreed one.

space/highlights.json       - the highlights space's declaration (collections
                              at.margin.note, highlight.meta). Each highlight
                              is Margin's own note there plus Skyreader's
                              sidecar under the same derived TID key, kept two
                              ways by services/spaces/highlights-sync.ts (paced
                              passes; spaces_highlight_state /
                              spaces_highlight_runs). See
                              docs/plans/SPACES_HIGHLIGHTS.md.

archive/snapshot.json       - one capture of a save's text, in the saved-space
                              beside its save: save (rkey), capturedAt, url,
                              sha256, size, method, and the HTML as a
                              text/html `body` blob. One way (Skyreader writes
                              and deletes), first and latest capture per save,
                              100 MB a reader, paced to the upload budget:
                              services/spaces/snapshots-sync.ts. Needs
                              SNAPSHOTS_SPACE_SCOPE + blob:text/html, which
                              sign-in asks for (SAVED_SPACE_REQUEST_SCOPE);
                              sessions from before keep mirroring saves.

archive/file.json           - a save's PDF or EPUB in the saved-space: save
                              (rkey, also the record's key), savedAt, title,
                              url, filename, sha256, size, and the file as a
                              `body` blob. Unless the reader turned it off
                              (user_settings.space_files, POST /api/spaces/files);
                              same pass and state (spaces_archive_state) as
                              snapshots, 250 MB a reader. Needs
                              FILES_SPACE_SCOPE + FILE_BLOB_SCOPES, which sign-in
                              asks for; sign-in steps down to saves and text
                              (SAVED_SPACE_TEXT_SCOPE), then saves alone, when
                              an auth server refuses.

highlight/meta.json         - that sidecar: highlightId, the item it's filed under,
                              pins, review state, full tags, Margin linkage,
                              and `extra` for fields it doesn't name yet.

space/savedAccess.json      - permission-set lexicon naming the space access an
                              OAuth client would request as
                              `include:app.skyreader.space.savedAccess`.
                              Not requested: sign-in asks for the bare
                              `space:app.skyreader.space.saved` scope.
```
