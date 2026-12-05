---
title: Building on a reader's private space
description: For app developers. What Skyreader keeps in a reader's private space on the Atmosphere, how your app can ask for access, and the rules for reading and writing there.
---

This page is for people building apps. If you use Skyreader and want to know what it stores and
who can see it, read [Your data](/your-data/) instead.

Skyreader keeps a reader's saves, feed list and highlights in their **private space**: a part of
their Atmosphere account that only they, and apps they allow, can read. It lives on the reader's
own server (their PDS), not on Skyreader's. If a reader allows your app in, you can read their
library there, and write to it, and Skyreader picks up what you change. That's the point of it: a
reader's library should be able to go where they go.

Some ways in that may suit you better:

- **An AI app or agent:** connect over MCP. See [AI apps](/guide/ai-apps/).
- **A feed reader app:** use the Google Reader API. See [Other reader apps](/guide/other-reader-apps/).
- **Public data** (linkblogs, recommends, and feed lists with Atmospheric sync on) is in the
  reader's public repo, readable like any other atproto record.

## What a private space is

Private spaces are built on [atproto Spaces](https://atproto.com/blog/atproto-spaces-alpha): records
kept in a permissioned repo on the reader's PDS instead of their public one. Nothing in a space goes
out on the firehose, and the PDS serves it only to the reader and the apps they've signed in to
with permission for it.

A few things to know before you start:

- **Spaces are new.** The protocol is in public beta and its API has changed often. Skyreader's
  client tracks the `0.0.0-spaces-alpha-20261124235736` release of the reference implementation.
  Expect changes.
- **Not every PDS supports them.** A reader whose PDS doesn't has no private space, and their
  library stays on Skyreader alone.
- **Not every reader has one yet.** Readers who signed in before Skyreader asked for this
  permission have to allow it in Settings first.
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

| Space type                          | What it holds  | Collections                                      |
| ----------------------------------- | -------------- | ------------------------------------------------ |
| `app.skyreader.space.saved`         | Saved articles | `app.skyreader.feed.saved`                       |
| `app.skyreader.space.subscriptions` | The feed list  | `app.skyreader.feed.subscription`                |
| `app.skyreader.space.highlights`    | Highlights     | `at.margin.note`, `app.skyreader.highlight.meta` |

They're separate so a reader can allow your app one without the others.

The lexicons are published on the network (`goat lex resolve app.skyreader.space.saved`, for
example), and their source is in the
[`lexicons/` folder of Skyreader's repository](https://github.com/disnet/skyreader/tree/main/lexicons/app/skyreader).

### Saves

One `app.skyreader.feed.saved` record per save: the save's **metadata only**. `savedAt` is
required; the rest are optional: `url`, `title`, `author`, `description`, `image`, `domain`,
`contentType`, `wordCount`, `publishedAt`, `source` (`url`, `feed`, `share` or `document`), and
`itemGuid` for a save that came from a feed. The article's text is never in the record: it stays on
Skyreader.

Not in the space:

- uploaded PDFs and EPUBs;
- a reader's saves while they back them with Semble or Margin. Those are a **public** collection in
  that app instead, readable there like any public record;
- read state, Shelf collections and the reader's other organization of their Library.

### The feed list

One `app.skyreader.feed.subscription` record per feed, in the same lexicon Skyreader uses for the
public copy. The folder is `category`. An atproto source (a linkblog, a standard.site publication)
has `sourceType` and `subjectDid` as well as `feedUrl`.

The feed list is in the space only while the reader has **Atmospheric sync off**. With it on, the
same records are in their public repo instead, and the space isn't kept up. Feeds the reader keeps
private (a feed whose link carries a personal key, say), newsletters, and their Bluesky likes and
bookmarks never go in either place.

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

To read the feed list, or the highlights:

```
space:app.skyreader.space.subscriptions?skey=self&collection=app.skyreader.feed.subscription&action=read
space:app.skyreader.space.highlights?skey=self&collection=at.margin.note&collection=app.skyreader.highlight.meta&action=read
```

To write, add `action=create`, `action=update` and `action=delete` as you need them. Leaving the
authority out means the reader's own space. Ask only for what your app uses: the consent screen
shows the reader what they're allowing, and they can say no.

App passwords can't reach a space. It takes an OAuth session.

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

- **`SpaceNotFound`:** the reader has no such space yet. They may not use Skyreader, may not have
  allowed it, or may have nothing to put there.
- **The method isn't there at all:** their PDS doesn't support Spaces.
- **Records without values:** some servers list records without them. Fetch those one at a time
  with `getRecord`.

Don't change a space's policy, and don't delete a space. If you need to create one that doesn't
exist yet, create it the way Skyreader would: the same type, `skey` `self`, and
`com.atproto.personalspace.policy`, which keeps it readable by the reader alone.

## When your changes reach Skyreader

Skyreader reads the space on its own schedule, so your changes don't show up straight away:

- **The feed list:** within a few minutes, the next time the reader opens Skyreader.
- **Highlights:** within about half an hour, the next time the reader opens Skyreader.
- **Saves:** at Skyreader's next pass over the space, which can be much later.

The other way, Skyreader writes a reader's changes to the space soon after they make them. It
paces its writes, though, so a big change (a new reader's whole library, say) can take a day or
two to arrive.

## Rules for writing

Skyreader treats the space as the reader's own, so it takes in what your app writes. These rules
are how it tells a change the reader made from a mistake.

**For every record:**

- **Use a TID for every new record key.** Skyreader brings in a save or a highlight only under a
  TID key, and leaves anything else alone. A feed under another key comes in, but the reader can't
  then edit or remove it in Skyreader.
- **Delete only what the reader asked you to.** Deleting a record deletes the save, feed or
  highlight in Skyreader. When a large share of a space goes missing at once (about a quarter of
  it, or everything), Skyreader takes it for a fault and puts the records back.
- **Mind the write budget.** A space has its own write budget on the reader's PDS (on the
  reference PDS, 5,000 points an hour and 35,000 a day; a create costs 3, an update 2, a delete
  1). Your app, Skyreader and the reader's other apps share it, and Skyreader leaves room for the
  others. Please pace your writes too.
- **Keep it private.** The reader chose a space because it's private. Don't publish what you read
  there to their public repo, or anywhere else, unless they ask you to.

**Saves:**

- A new save needs `savedAt` and either an `http`/`https` `url` or an `itemGuid`. Skyreader adds it
  from the record's metadata alone, and skips one whose URL the reader already has saved.
- An edit to a save's title, author, description, picture, site, type, word count, dates or
  `itemGuid` comes into Skyreader. A change to its `url` or `source` doesn't: a different link is a different save.
- Skyreader writes a save's whole record when it changes one, so a field it doesn't know about is
  dropped then.

**The feed list:**

- A feed is matched by its `feedUrl` (and, for an atproto source, its `sourceType` and
  `subjectDid`). Skyreader treats a feed's `http://` and `https://` addresses as one feed, and keeps
  the `https://` record.
- When Skyreader edits a feed, it changes only its own fields (`feedUrl`, `title`, `siteUrl`,
  `category`, `sourceType`, `subjectDid`, `customTitle`, `customIconUrl`). Everything else on the
  record, and its `createdAt`, stays. If the record has an `updatedAt`, Skyreader moves it to the
  time of the edit.

**Highlights:**

- A new highlight is an `at.margin.note` with a `TextQuoteSelector` (a non-empty `exact`) in
  `target.selector` and an `http`/`https` page in `target.source`. Skyreader files it under the
  reader's save of that page, or the page itself, and writes its own sidecar beside it. You don't
  need to write one.
- Notes that aren't a passage on a page (a bookmark, a note on a whole page) are left alone.
- An edit to a note's passage, `body` or `tags` comes into Skyreader. An edit that leaves it no
  longer a passage on a page gets Skyreader's copy put back.
- Leave the sidecar to Skyreader. A sidecar with a field the lexicon doesn't name, or another
  highlight's id, gets Skyreader's copy put back.
- Skyreader writes a highlight's whole note when the reader changes it, so a field it doesn't know
  about is dropped then.
