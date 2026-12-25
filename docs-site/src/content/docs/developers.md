---
title: Building on a reader's private space
description: For app developers. What Skyreader keeps in a reader's private space on the Atmosphere, how your app can ask for access, and the rules for reading and writing there.
---

This page is for people building apps. If you use Skyreader and want to know what it stores and
who can see it, read [Your data](/your-data/) instead.

Skyreader keeps a reader's saves, feed list and highlights in their **private space**: a part of
their Atmosphere account that only they, and apps they allow, can read. It lives on the reader's
own server (their PDS), not on Skyreader's. If a reader allows your app in, you can read their
library there and write to it, and much of what you change comes back into Skyreader. That's
the point of it: a reader's library should be able to go where they go.

Some ways in that may suit you better:

- **An AI app or agent:** connect over MCP. See [AI apps](/guide/ai-apps/).
- **A feed reader app:** use the Google Reader API. See [Other reader apps](/guide/other-reader-apps/).
- **Public data** (linkblogs, recommends, and feed lists the reader made public) is in the
  reader's public repo, readable like any other atproto record.

## What a private space is

Private spaces are built on [atproto Spaces](https://atproto.com/blog/the-spaces-public-beta-is-now-live): records
kept in a permissioned repo on the reader's PDS instead of their public one. Nothing in a space goes
out on the firehose, and the PDS serves it only to the reader and the apps they've signed in to
with permission for it.

A few things to know before you start:

- **Spaces are new.** The protocol is in public beta, and changes should be few from here, but
  there may still be some. Skyreader's client matches the beta's reference implementation
  (`@atproto/space` 0.1.0).
- **Not every PDS supports them.** A reader whose PDS doesn't has no private space, and their
  library stays on Skyreader alone.
- **Not every reader has one yet.** Readers who signed in before Skyreader asked for this
  permission have to allow it first. Skyreader asks them in the app.
- **Skyreader keeps its own copy.** The space is two-way, not the only copy. Skyreader's servers
  still hold the library, and keep both sides in step.

## The three spaces

Each reader has up to three spaces. All are **personal spaces**
(`com.atproto.personalspace.policy`): the reader is the authority, the space lives on their PDS,
and the space key is always `self`. So you can work out a space's reference from the reader's DID
alone:

```
at:space/<reader's DID>/<space type>/self
```

| Space type                          | What it holds  | Collections                                                                                |
| ----------------------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `app.skyreader.space.saved`         | Saved articles | `app.skyreader.feed.saved`, `app.skyreader.archive.snapshot`, `app.skyreader.archive.file` |
| `app.skyreader.space.subscriptions` | The feed list  | `app.skyreader.feed.subscription`                                                          |
| `app.skyreader.space.highlights`    | Highlights     | `at.margin.note`, `app.skyreader.highlight.meta`                                           |

They're separate so a reader can allow your app one without the others.

The lexicons are published on the network (`goat lex resolve app.skyreader.space.saved`, for
example), and their source is in the
[`lexicons/` folder of Skyreader's repository](https://github.com/disnet/skyreader/tree/main/lexicons/app/skyreader).

### Saves

One `app.skyreader.feed.saved` record per save: the save's **metadata only**. `savedAt` is
required; the rest are optional: `url`, `title`, `author`, `description`, `image`, `domain`,
`contentType`, `wordCount`, `publishedAt`, `source` (`url`, `feed`, `share`, `document` or
`upload`), and `itemGuid` for a save that came from a feed. An uploaded PDF or EPUB has no `url`. The article's text is never in the save record. It's
in the snapshot records beside it.

### Article text

One `app.skyreader.archive.snapshot` record per capture of a save's text, in the same space. Its
`body` is a blob (`text/html`): the article as reader HTML, the text and its markup without the page
around it. `save` is the record key of its `app.skyreader.feed.saved` record. The rest:
`capturedAt`, `url` (the page it came from), `sha256` and `size` of the body, and `method` (how it
was captured: `live-dom` from the browser extension, `server`, `feed`, `record` or `upload`; `backfill` is text
Skyreader already had for an older save, with `capturedAt` the day it was copied, not the day it was saved).

Fetch a body with `com.atproto.space.getBlob?space=…&repo=<DID>&cid=<body.ref>`. Like every record
in the space it's private: the public `com.atproto.sync.getBlob` won't serve it.

A save keeps two captures here at most: its first and its latest, often the same one. Skyreader
writes these records and deletes them; it doesn't read changes back, so don't edit them. Not every
capture is here: the space holds 100 MB of text at most, filled newest saves first and then left
as it is (a full space keeps its records rather than evicting old ones for new, except `backfill`
ones, which make way), and none larger
than the reader's PDS takes as one blob.

### PDFs and EPUBs

One `app.skyreader.archive.file` record per save that has a PDF or EPUB, in the same space, for a
reader who hasn't turned it off (it's on by default). Its record key is the save's, and so is `save`.
Its `body` is the file as a blob (`application/pdf` or `application/epub+zip`). The rest: `savedAt`,
`title`, `url` (where it was saved from; absent for an upload), `filename`, and `sha256` and `size`
of the file. The title is the save's, repeated so the record stands on its own.

Fetch the file the same way as an article's text. Skyreader writes and deletes these records one way
too, and deletes them all when the reader turns them off. The space holds 250 MB of files at most,
filled the same way, and none larger than the reader's PDS takes as one blob.

Not in the space:

- pictures in an article;
- a reader's saves while they back them with Semble or Margin. Those are a **public** collection in
  that app instead, readable there like any public record. A Margin save is a
  `community.lexicon.bookmarks.bookmark` (no tags) that the collection's `at.margin.collectionItem`
  points at; sessions without that scope still write an `at.margin.note` with motivation `bookmarking`;
- read state, Shelf collections and the reader's other organization of their Library.

### The feed list

One `app.skyreader.feed.subscription` record per feed, in the same lexicon Skyreader uses for the
public copy. The folder is `category`. An atproto source (a linkblog, a standard.site publication)
has `sourceType` and `subjectDid` as well as `feedUrl`.

The feed list is in the space only while the reader hasn't made it public (the **Make my feed
list public** switch, once called Atmospheric sync, is off). With it on, the same records are in their public repo instead, and the space isn't kept up. Feeds the reader keeps
private (a feed whose link carries a personal key, say), newsletters, push feeds, and their Bluesky
likes and bookmarks never go in either place.

### Highlights

Each highlight is two records under the same record key:

- **`at.margin.note`**, [Margin](https://margin.at)'s own lexicon, unchanged: the passage as a
  `TextQuoteSelector` in `target.selector`, the page in `target.source` (and its title in
  `target.title`), the reader's note in `body`, and up to ten `tags`. If your app already reads
  Margin notes, it can read these.
- **`app.skyreader.highlight.meta`**, Skyreader's sidecar: what only Skyreader needs, like which
  item the highlight is filed under, pins, review state, and the full tag list when there are more
  than ten.

Only highlights on a page with a web address are there. Highlights in uploaded PDFs and EPUBs, and
on feed items with no web address, aren't. A highlight the reader published to Margin is also a
separate, public `at.margin.note` in their public repo; the private one doesn't change that.

## Asking for access

The reader grants access when they sign in to your app with atproto OAuth. Ask for a `space:`
scope for each space you need, naming its type, its key and its collections. To read saves:

```
space:app.skyreader.space.saved?skey=self&collection=app.skyreader.feed.saved&action=read
```

Reads cover the whole space, whatever collections the scope names, so a grant to read saves reads their article text, and their PDFs and EPUBs, too.

To read the feed list, or the highlights:

```
space:app.skyreader.space.subscriptions?skey=self&collection=app.skyreader.feed.subscription&action=read
space:app.skyreader.space.highlights?skey=self&collection=at.margin.note&collection=app.skyreader.highlight.meta&action=read
```

To write, add `action=create`, `action=update` and `action=delete` as you need them. Leaving the
authority out means the reader's own space. Ask only for what your app uses: the consent screen
shows the reader what they're allowing, and they can say no.

Some things that can go wrong at sign-in:

- **`invalid_scope` for the whole request:** the reader's auth server couldn't look up the space
  type, or doesn't know `space:` scopes. Sign in again without them, and treat the reader as having
  no private space.
- **App passwords:** they can't reach a space. Use OAuth.

## Reading and writing

With the reader's session, call the `com.atproto.space.*` methods on their PDS, like the
`com.atproto.repo.*` ones but with a `space` parameter. The `repo` is the reader's DID.

```
GET  com.atproto.space.listRecords?space=…&repo=<DID>&collection=app.skyreader.feed.saved&limit=100&cursor=…
GET  com.atproto.space.getRecord?space=…&repo=<DID>&collection=…&rkey=…
POST com.atproto.space.putRecord     { space, repo, collection, rkey, record }
POST com.atproto.space.deleteRecord  { space, repo, collection, rkey }
```

What the answers mean:

- **`SpaceNotFound` or `SpaceDeleted`:** the reader has no such space. They may not use
  Skyreader, may not have allowed it, or may have nothing to put there yet.
- **`NotAuthorized`, `InsufficientScope` or `RepoNotFound`:** your session's scope doesn't cover
  the space, or the `repo` isn't the reader's own DID.
- **The method isn't there at all:** their PDS doesn't support Spaces.
- **Records without values:** some servers list records without them. Fetch those one at a time
  with `getRecord`.

**Don't create, change or delete these spaces.** Skyreader creates each one the first time it has
something to put there. It doesn't check the policy of a space it finds, so a space made with any
policy but `com.atproto.personalspace.policy` would put the reader's library where others could
read it. If your app truly must create one first, ask for `manage=create` in its scope, and use
the same type, `skey` `self`, and exactly that policy.

## What comes back into Skyreader, and when

Spaces have no firehose, so Skyreader looks at a reader's spaces from time to time, when the reader
opens Skyreader:

| Space         | What your app can change in Skyreader   | When                                                     |
| ------------- | --------------------------------------- | -------------------------------------------------------- |
| The feed list | Adding, editing and removing feeds      | Within minutes of the reader next loading their feeds    |
| Highlights    | Adding, editing and removing highlights | Within a couple of minutes of the reader next opening it |
| Saves         | Adding, editing and removing saves      | Within about half an hour of the reader next opening it  |

If the reader and your app both change the same thing before Skyreader looks: for a feed or a
highlight, the reader's change in Skyreader wins; for a save, yours does.

The other way, Skyreader writes new saves, removed saves and changes to the feed list as they
happen, and highlights a couple of minutes after. Edits to a save's details go out the next time
Skyreader looks at the space. Skyreader paces what it writes, so a big change (a new reader's
whole library, say) can take a day or two to arrive.

## Rules for writing

Skyreader treats the space as the reader's own, so it takes in what your app writes. These rules
are how it tells a change the reader made from a mistake.

**For every record:**

- **Use a TID for every new record key.** Skyreader brings in a save or a highlight only under a
  TID key, and leaves anything else alone. A feed under another key comes in, but the reader can't
  then edit or remove it in Skyreader.
- **Delete only what the reader asked you to.** Deleting a save's record takes the save out of
  Skyreader. It waits in a trash for 30 days, where the reader can put it back, then it's deleted
  for good with the article text and any file it kept. Deleting a highlight's note, or a feed's
  record, removes it too.
- **Don't count on a bulk delete.** Skyreader takes a lot of records going missing at once for a
  fault, and puts them back: more than about a quarter of a reader's saves or highlights, or every
  one of them, and for the feed list more than a quarter (at least five, at most half). It also
  puts back anything missing before it has once gone through the whole space.
- **Mind the write budget.** A space has its own write budget on the reader's PDS (on the
  reference PDS, 5,000 points an hour and 35,000 a day; a create costs 3, an update 2, a delete
  1). Your app, Skyreader and the reader's other apps share it. When Skyreader is bringing a whole
  library in, it can use up to three quarters of the day's budget. Please pace your writes, and
  back off on a `429`.
- **Keep it private.** The reader chose a space because it's private. Don't publish what you read
  there to their public repo, or anywhere else, unless they ask you to.

**Saves:**

- A new save needs `savedAt` and either an `http`/`https` `url` or an `itemGuid`. Skyreader adds it
  from the record's metadata alone, and skips one whose URL or `itemGuid` the reader already has
  saved.
- An edit to a save's title, author, description, picture, site, type, word count, dates or
  `itemGuid` comes into Skyreader. A change to its `url` or `source` doesn't: a different link is
  a different save.
- Skyreader writes a save's whole record when it changes one, so a field it doesn't know about is
  dropped then.

**The feed list:**

- A new feed needs `feedUrl` and `createdAt`. A feed is matched by its `feedUrl` (and, for an
  atproto source, its `sourceType` and `subjectDid`). Skyreader treats a feed's `http://` and
  `https://` addresses as one feed, and keeps the `https://` record.
- An edit to a feed's `title`, `customTitle`, `customIconUrl` or `category` (its folder) comes into
  Skyreader, and so does a new `siteUrl` (removing one doesn't). Don't change a feed's `feedUrl`,
  `sourceType` or `subjectDid`: that's a different feed, and Skyreader writes the old address back.
  Add a new record and delete the old one instead.
- When Skyreader edits a feed, it writes its own values for the fields it uses (`feedUrl`,
  `title`, `siteUrl`, `category`, `sourceType`, `subjectDid`, `customTitle`, `customIconUrl` and
  `collectionNsid`), and leaves everything else on the record, including `createdAt`. If the
  record has an `updatedAt`, Skyreader moves it to the time of the edit. It may also fill in
  `category` on a feed that has none.

**Highlights:**

- A new highlight is an `at.margin.note` with a `TextQuoteSelector` (a non-empty `exact`) in
  `target.selector` and an `http`/`https` page in `target.source`. Skyreader files it under the
  reader's save of that page, or the page itself, and writes its own sidecar beside it. Don't
  write one yourself: Skyreader writes its own over it.
- Notes that aren't a passage on a page (a bookmark, a note on a whole page) are left alone.
- An edit to a note's passage, `body` or `tags` comes into Skyreader. An edit that leaves it no
  longer a passage on a page gets Skyreader's copy put back.
- To delete a highlight, delete its note and its sidecar.
- Leave the sidecar to Skyreader. A sidecar with a field the lexicon doesn't name, or another
  highlight's id, gets Skyreader's copy put back.
- Skyreader writes a highlight's whole note when the reader changes it, so a field it doesn't know
  about is dropped then.
