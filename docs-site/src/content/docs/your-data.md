---
title: Your data
description: What Skyreader stores, where it lives, and exactly what is public.
---

The short version: **your reading is private to you by default.** A few things are public, or can be made public, so they're portable across the Atmosphere.

Most of the public things live in your **PDS**: the part of your Atmosphere account that holds what you publish, readable by anyone and by any Atmospheric app. Your account can also hold a [private space](#your-private-space) for your saves, feed list and highlights, which only you, and apps you allow, can read. Backing them with Semble or Margin publishes them as a public collection in that app. Everything else stays on Skyreader's servers and your devices, private to you.

## At a glance

| What                      | Where it lives                                                               | Visibility                                      |
| ------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------- |
| Read state                | Skyreader's servers + your devices                                           | Private                                         |
| Subscriptions             | Skyreader's servers (+ your PDS: public if you opt in, else a private space) | Private; public if Atmospheric sync is on       |
| Saved articles            | Skyreader's servers + your devices (+ a private space on your PDS)           | Private; public if backed by Semble or Margin   |
| Uploaded PDFs and EPUBs   | Skyreader's servers                                                          | Private, even when your saves are backed        |
| Newsletters               | Skyreader's servers                                                          | Private                                         |
| Search and saved searches | Skyreader's servers                                                          | Private                                         |
| Highlights and notes      | Skyreader's servers + your devices (+ a private space on your PDS)           | Private; a highlight you publish is public      |
| Shared links (linkblog)   | Your PDS                                                                     | Always public                                   |
| Recommends                | Your PDS                                                                     | Always public                                   |
| Reading rooms             | Your PDS (joins); Skyreader's servers (reads)                                | Joining is public; reads are an anonymous count |
| Links from your follows   | Skyreader's servers, for a week                                              | Private                                         |
| Bluesky likes/bookmarks   | Skyreader's servers (the links in them)                                      | Private                                         |

## Your private space

Your Atmosphere account (the one you sign in with) can hold private data as well as public. Skyreader keeps your saves, feed list and highlights in your **private space** there: a part of your account that only you, and apps you allow, can read. Nothing in it is public, and nothing is posted. It lives with your account, not with Skyreader, so you decide which apps can read it, and if you ever try another Atmospheric app, your library can come with you. Skyreader keeps its own copy too, so the app works the same either way. The sections below say what your private space holds for each.

If you signed in before Skyreader offered this, a ribbon at the top of the app asks for the extra permission they need. **Allow access** asks your account for it. If your feed list or saves are public, Skyreader then asks whether to keep them that way or move them to your private space, opening on what you have now. Then it starts copying your library over in the background; Skyreader works the same while it does. **Dismiss** hides the ribbon on every device, and Settings still offers it. If your account doesn't support a private space yet, Skyreader doesn't ask.

Allowing alone changes nothing that's public. Switching your feed list turns Atmospheric sync off: it moves to your private space, and the copy already public on your PDS stays there. Switching your saves unlinks them from Semble or Margin: all your saves, the ones in the collection included, go into your private space, and the collection keeps what it has. Settings offers both switches later too.

## Subscriptions and Atmospheric sync

Your feed list is private, stored on Skyreader. Turning on **Atmospheric sync** (**Settings → Library & privacy → Subscriptions**) also stores it on your PDS, where it's backed up, portable to any Atmospheric app, and **publicly visible**. That last part is the tradeoff to weigh: sync makes your subscription list something anyone can look up.

![The Subscriptions settings panel: marked Private, with the Atmospheric sync switch, its public-visibility note, and import and export](../../assets/screenshots/atmospheric-sync.png)

Your folders go along with the list, so an Atmospheric app that reads it can group your feeds the same way. If another app already put some of these feeds on your PDS, sync adds your Skyreader folder to any that has none, and leaves alone a folder set elsewhere. This happens when you turn sync on, and whenever you choose **Check for changes** in the same panel.

Sync also treats a feed's `http://` and `https://` addresses as the same feed. If another app saved a feed you follow under the other address, you'd see that feed twice. Sync keeps one copy. On your PDS it keeps the `https://` record. In Skyreader it keeps the copy you put in a folder, along with any name you gave the feed, and the kept record gets that folder. If another app already put the record in a folder, that folder stays, here as well as there.

Sync covers subscriptions. It does not touch your saves, highlights, or read state.

### Your feed list in your private space

With Atmospheric sync off, and if your account supports it, Skyreader keeps your feed list in your **private space** instead, where only you, and apps you allow, can read it. Nothing in it is public. It works both ways: a feed another app you allow adds or removes there is added or removed in Skyreader too. The Subscriptions panel shows whether your list is there, with a button to check straight away. If you signed in before Skyreader asked for this, the panel asks you to allow it. Feeds you keep private, newsletters, and your Bluesky likes and bookmarks stay out of it.

Either way, you can walk away with your list at any time: **Settings → Library & privacy → Export OPML**.

### Private feeds

Some feeds are meant for you alone: a member-only podcast from Patreon or Supercast, or a feed whose link carries a personal key. Anyone who has that link can read the feed as you, so publishing the link gives the access away.

You can keep any such feed off your PDS. It stays on Skyreader's servers and works on all your devices; only Atmospheric sync leaves it out, and the rest of your list syncs as usual. Skyreader spots the likely ones from their links:

- **Adding one** from the **+** button or a subscribe link while sync is on, Skyreader asks first: **Keep it private**, or **Sync it publicly**.
- **Turning sync on** in Settings, Skyreader lists the feeds you already have that look private and asks the same question before anything is published.
- **Importing an OPML file**, or adding from another reader app, nothing stops to ask, so a feed that looks private is kept private.

To change your mind about a feed, right-click it in the sidebar, choose **Edit**, and check or uncheck **Keep private, even with Atmospheric sync on**. That works for any RSS or Atom feed, including one Skyreader didn't flag.

Skyreader judges from the link alone, so it can miss one. If a private link does reach your PDS, treat it as seen: get a new feed link from the service if it offers one. Keeping the feed private, or unsubscribing, removes the old link from your PDS.

## Saved articles

Saves live on Skyreader, private to you. They are **not** published to your PDS.

If your account supports it, Skyreader also keeps your saves in your **private space**, where only you, and apps you allow, can read them. Each save's entry holds its link, title, author, description, picture, site and when you saved it. Article text stays on Skyreader. Highlights and notes have a place of their own there, below. It works both ways: a save another app you allow adds, edits or removes there is added, changed or removed in Skyreader too. **Settings → Library & privacy → Saved articles** shows how much of your Library is in your private space. If you signed in before Skyreader asked for this, it asks you to allow it there.

The copy of each article captured when you saved it stays with the save, just as private, and is deleted when you remove the save.

The one way a save becomes public is choosing it: linking your saves to **Semble or Margin** ([from the Library](/guide/saving-and-highlights/#backing-your-saves-with-semble-or-margin)) turns the list into a public collection in that app, in place of your private space. Saved newsletters and uploaded PDFs and EPUBs stay private either way.

## Highlights and notes

Highlights are private. They sync across your devices through Skyreader.

If your account supports it, Skyreader also keeps your highlights in your **private space**, in a part of their own that only you, and apps you allow, can read. Nothing in it is public. Each highlight is kept as the passage, the page it's on, your note and its tags, in the same format [Margin](https://margin.at) uses for a note, so an app that reads that format and that you allow could read them too. Skyreader's own details, like pins and review settings, sit beside each one.

It works both ways: a highlight another app you allow adds, edits or deletes there is added, changed or deleted in Skyreader too. A new one lands on your save of that page, or on the page itself if you haven't saved it. If you edit a highlight in both places before they catch up, your Skyreader edit is kept. If many disappear from your private space at once, Skyreader puts them back rather than deleting them here, in case it was reset.

Highlights on uploaded PDFs and EPUBs, and on anything else without a web address, aren't kept there yet, since the format needs a page to point to. **Settings → Reading → Highlights** shows how many are in your private space and how many aren't. If you signed in before Skyreader asked for this, it asks you to allow it there.

If you'd like to share a highlight publicly, you can share an individual highlight to **Margin**, which publishes that one highlight to your public PDS. Your private space doesn't change that: publishing is still one highlight at a time, and only when you choose it.

You can take your saves, highlights, and notes with you at any time, as Markdown or BibTeX: see [Exporting](/guide/saving-and-highlights/#exporting).

## Your linkblog

Shared links are always public. That's their point: a linkblog is a publication in your PDS, readable across the Atmosphere, with a public page and RSS feed. See [Sharing](/guide/sharing-and-your-linkblog/).

## Recommends

Recommending an article writes a public record to your PDS, so anyone can see what you've recommended. Take a recommend back and the record is deleted. See [Recommending](/guide/sharing-and-your-linkblog/#recommending).

## Reading rooms

Joining a room writes a public record to your PDS, so anyone can see you're reading along. What you read in a room shows up only as an anonymous count, stored on Skyreader. See [Reading rooms](/guide/reading-rooms/).

## Links from your follows

If you turn on [From your follows](/guide/from-your-follows/), Skyreader reads your Bluesky Following timeline and keeps the links it finds for a week, privately. Reading your follows never posts anything; Skyreader posts to Bluesky only when you tick **Also on Bluesky** on a share, post a highlight there, or post from an article's **Discussion**.

## Your Bluesky likes and bookmarks

If you add [your Bluesky likes or bookmarks](/guide/adding-sources/#your-bluesky-likes-and-bookmarks) as a source, Skyreader reads them and keeps the posts that link somewhere as articles, privately. Removing the source deletes them. Reading your bookmarks needs your permission, because they're private on Bluesky; your likes are already public there.

## Seeing for yourself

The Atmosphere is inspectable. **Settings → Library & privacy** links to a viewer showing everything in your public PDS data, so you can verify what's there rather than take this page's word for it.

## Taking it with you, or deleting it

- **Subscriptions:** **Settings → Library & privacy → Export OPML**.
- **Saves, highlights, and notes:** **Download a copy**, as Markdown or BibTeX. See [Exporting](/guide/saving-and-highlights/#exporting).
- **Your linkblog:** **Settings → Linkblog → Delete linkblog** removes every link post from your PDS.
- **Your account:** email [privacy@skyreader.app](mailto:privacy@skyreader.app) to ask for a copy of what Skyreader holds about you, or to delete it. Deleting your account removes your data from Skyreader's servers. What you put on your PDS stays there, under your control, and anything in Semble or Margin stays with that app.
