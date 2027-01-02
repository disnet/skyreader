---
title: Your data
description: What Skyreader stores, where it lives, and exactly what is public.
---

The short version: **your reading is private to you by default.** A few things are public, or can be made public, so they're portable across the Atmosphere.

Most of the public things live in your **PDS**: the part of your Atmosphere account that holds what you publish, readable by anyone and by any Atmospheric app. Your account can also hold a [private space](#your-private-space) for your saves, feed list and highlights, which only you, and apps you allow, can read. If you make your saves public, they're kept in a public collection on Semble or Margin instead. Everything else stays on Skyreader's servers and your devices, private to you.

## At a glance

| What                                              | Where it lives                                                               | Visibility                                 |
| ------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------ |
| Read state                                        | Skyreader's servers + your devices                                           | Private                                    |
| Subscriptions                                     | Skyreader's servers (+ your PDS: public if you opt in, else a private space) | Private; public if you make it public      |
| Saved articles                                    | Skyreader's servers + your devices (+ a private space on your PDS)           | Private; public if you make them public    |
| PDFs and EPUBs                                    | Skyreader's servers (+ your private space, unless you turn it off)           | Private, even when your saves are public   |
| What you've pinned, and the last piece you opened | Skyreader's servers (what's pinned) + your devices                           | Private                                    |
| Newsletters                                       | Skyreader's servers                                                          | Private                                    |
| Search and saved searches                         | Skyreader's servers                                                          | Private                                    |
| Highlights and notes                              | Skyreader's servers + your devices (+ a private space on your PDS)           | Private; a highlight you publish is public |
| Shared links (linkblog)                           | Your PDS                                                                     | Always public                              |
| Recommends                                        | Your PDS                                                                     | Always public                              |
| Shared collections                                | Your PDS (sharing, showing you're reading); Skyreader's servers (the rest)   | Public; what's on your Shelf is private    |
| Links from your follows                           | Skyreader's servers, for a week                                              | Private                                    |
| Bluesky likes/bookmarks                           | Skyreader's servers (the links in them)                                      | Private                                    |

## Your private space

Your Atmosphere account (the one you sign in with) can hold private data as well as public. Skyreader keeps your saves, feed list and highlights in your **private space**: a part of your Atmosphere account that only you, and apps you allow, can read. Nothing in it is public. It lives with your account, not with Skyreader, so you decide which apps can read it, and if you ever try another Atmospheric app, your library can come with you. Skyreader keeps its own copy too, so the app works the same either way. The sections below say what your private space holds for each. (Building an app that could use it? See [Building on a reader's private space](/developers/).)

## <span id="subscriptions-and-atmospheric-sync"></span>Subscriptions and a public feed list

Your feed list is private, stored on Skyreader. Turning on **Make my feed list public** (**Settings → Library & privacy → Subscriptions**) also stores it on your PDS, with the standard.site publications you follow, where it's backed up and any Atmospheric app can use it, and where **anyone can look it up**. That's the tradeoff to weigh: other apps can read your list because it's public. (This switch used to be called **Atmospheric sync**.)

If you want your list in your Atmosphere account without making it public, leave the switch off: where your account supports it, Skyreader keeps it in your [private space](#your-feed-list-in-your-private-space) instead.

Turning the switch off later stops publishing changes, but it doesn't take down what's already on your PDS.

![The Subscriptions settings panel: marked Private, with the Make my feed list public switch, its note on who can see the list, and import and export](../../assets/screenshots/public-feed-list.png)

Your folders go along with the list, so an Atmospheric app that reads it can group your feeds the same way. If another app already put some of these feeds on your PDS, Skyreader adds your folder to any that has none, and leaves alone a folder set elsewhere. This happens when you make the list public, and whenever you choose **Check for changes** in the same panel.

Skyreader also treats a feed's `http://` and `https://` addresses as the same feed. If another app saved a feed you follow under the other address, you'd see that feed twice. Skyreader keeps one copy. On your PDS it keeps the `https://` record. In Skyreader it keeps the copy you put in a folder, along with any name you gave the feed, and the kept record gets that folder. If another app already put the record in a folder, that folder stays, here as well as there.

The switch covers subscriptions only. It does not make your saves, highlights, or read state public.

### Your feed list in your private space

With your feed list not public, and if your account supports it, Skyreader keeps your feed list in your **private space** instead, where only you, and apps you allow, can read it. Nothing in it is public. It works both ways: a feed another app you allow adds, renames, moves to another folder or removes there is added, changed or removed in Skyreader too. The Subscriptions panel shows whether your list is there, with a button to check straight away. If you signed in before Skyreader asked for this, the panel asks you to allow it. Feeds you keep private, newsletters, and your Bluesky likes and bookmarks stay out of it.

Either way, you can walk away with your list at any time: **Settings → Library & privacy → Export OPML**.

### Private feeds

Some feeds are meant for you alone: a member-only podcast from Patreon or Supercast, or a feed whose link carries a personal key. Anyone who has that link can read the feed as you, so publishing the link gives the access away.

You can keep any such feed out of your public feed list. It stays on Skyreader's servers and works on all your devices; only your public list leaves it out, and the rest of the list is published as usual. Skyreader spots the likely ones from their links:

- **Adding one** from the **+** button or a subscribe link while your feed list is public, Skyreader asks first: **Keep it private**, or **Publish this feed**.
- **Making your list public** in Settings, Skyreader lists the feeds you already have that look private and asks the same question before anything is published.
- **Importing an OPML file**, or adding from another reader app, nothing stops to ask, so a feed that looks private is kept private.

To change your mind about a feed, open **Manage Sources**, choose **⋯** beside it, then **Edit**, and check or uncheck **Keep private, even with my feed list public**. That works for any RSS or Atom feed, including one Skyreader didn't flag.

Skyreader judges from the link alone, so it can miss one. If a private link does reach your PDS, treat it as seen: get a new feed link from the service if it offers one. Keeping the feed private, or unsubscribing, removes the old link from your PDS.

## Saved articles

Saves live on Skyreader, private to you. They are **not** published to your PDS.

If your account supports it, Skyreader also keeps your saves in your **private space**, where only you, and apps you allow, can read them. Each save's entry holds its link, title, author, description, picture, site and when you saved it. A PDF or EPUB you uploaded is there too, with its title but no link. Highlights and notes have a place of their own there, below. It works both ways: a save another app you allow adds, edits or removes there is added, changed or removed in Skyreader too. **Settings → Library & privacy → Saved articles** shows how much of your Library is in your private space. If you signed in before Skyreader asked for this, it asks you to allow it there.

The copy of each article captured when you saved it stays with the save, just as private, and is deleted for good when the save is.

When you delete a save, or an app you allow removes one from your private space, Skyreader keeps it for 30 days in case it was a mistake, still private to you. Then the save, its text and any file are deleted for good. To have them gone sooner, open **Settings → Library & privacy → Saved articles** and choose **Delete them for good** under **Recently deleted**. [Getting back something you deleted](/guide/your-library/#getting-back-something-you-deleted) says how to put one back. While all your saves are public, nothing is kept: deleting one is final.

The text of those copies goes in your private space too, so the article itself comes with your library, not just its link: the copy from when you saved it, and the latest one if the text changed since. Articles you saved before Skyreader kept these copies get one from the text it already has, a few at a time, so a big library can take several days. It's the article's words and their formatting, without the page around them. An app you allow to read your saves can read this text too. Pictures stay on Skyreader. To keep the space in your account small, Skyreader puts in at most 100 MB of text, newest saves first. Once that's full, it stops adding: what's there stays (only those later copies of older saves make way for new ones), and the text of saves that don't fit, or of any article too long for your account to take, stays on Skyreader. Deleting saves makes room again. **Settings → Library & privacy → Saved articles** shows how much space it takes. If you signed in before Skyreader asked for this, it asks you to allow it there.

Your PDFs and EPUBs go there too, the files themselves, whether you uploaded them or saved them from a link. Like the text, they're private, and an app you allow to read your saves can read them. Skyreader puts in at most 250 MB of files, newest saves first, and stops adding once that's full, the same way as the text; files that don't fit, or are too large for your account to take, stay on Skyreader. Files take more of your account's storage than text, so if you'd rather keep them out, choose **Remove them** under **Saved articles** in Settings; **Add them** puts them back. Either way, Skyreader keeps its own copy, so nothing changes in the app.

A save becomes public only when you choose it, on your Shelf. You can make [all your saves public](/guide/saving-and-highlights/#who-can-see-your-saves), with **Everything**, which includes each one you save from then on. They're then kept in a public collection on **Semble or Margin**, in place of your private space. Or you can make [one collection public](/guide/your-library/#who-can-see-a-collection), with the articles in it, on Semble or Margin or in your Atmospheric bookmarks. Saved newsletters and uploaded PDFs and EPUBs stay private either way. Making them private again doesn't delete what's already in the other app: that stays public until you delete it there.

## Highlights and notes

Highlights are private. They sync across your devices through Skyreader.

If your account supports it, Skyreader also keeps your highlights in your **private space**, which only you, and apps you allow, can read. Nothing in it is public. Each highlight is kept as the passage, the page it's on, your note and its tags, in the same format [Margin](https://margin.at) uses for a note, so an app that reads that format and that you allow could read them too.

If you'd like to share a highlight publicly, you can share an individual highlight to **Margin**, which publishes that one highlight to your public PDS. Your private space doesn't change that: publishing is still one highlight at a time, and only when you choose it.

You can take your saves, highlights, and notes with you at any time, as Markdown or BibTeX: see [Exporting](/guide/saving-and-highlights/#exporting).

## Your linkblog

Shared links are always public. That's their point: a linkblog is a publication in your PDS, readable across the Atmosphere, with a public page and RSS feed. See [Sharing](/guide/sharing-and-your-linkblog/).

## Recommends

Recommending an article writes a public record to your PDS, so anyone can see what you've recommended. Take a recommend back and the record is deleted. See [Recommending](/guide/sharing-and-your-linkblog/#recommending).

## Shared collections

<span id="reading-rooms"></span>

Sharing a collection puts its name, description and links in a public Semble or Margin collection in your PDS. Your uploads, highlights and notes aren't in it. Choosing **Only you** ends the connection, but the public collection stays until you delete it in that app.

Adding someone's collection to your Shelf is private, and stored on Skyreader. **Show you're reading** writes a public record to your PDS, so anyone can see it. **Stop showing you're reading** deletes it. The pieces you add to a collection are public too. What you read there shows up only as an anonymous count, stored on Skyreader. Which collections you've pinned, and their order, are private. See [Shared collections](/guide/shared-collections/).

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
- **Your account:** **Settings → Account → Delete account**. The next section says what goes and what stays.
- **Anything else:** email [privacy@skyreader.app](mailto:privacy@skyreader.app) to ask for a copy of what Skyreader holds about you.

### Deleting your account

You have two accounts in play: your Skyreader account, and the Atmosphere account you sign in with (for many people, their Bluesky account). Deleting your Skyreader account never deletes the other one.

**What's deleted:** everything Skyreader's servers keep for you. That's your subscriptions, saves, PDFs and EPUBs, highlights, notes, collections, newsletters, saved searches, settings and reading history. You're signed out on every device, and apps you connected with an app password or as an AI app stop working. A paid Supporter plan ends straight away and isn't charged again; the rest of the period isn't refunded automatically. It usually takes a few minutes, and it can't be undone.

**What stays, in your Atmosphere account:**

- Anything you made public: the links you shared, your recommends, the collections you shared or show you're reading, and your feed list if you published it. Other apps can still show these. Your page at linkblogs.skyreader.app closes, but the posts behind it stay on your PDS. To remove them too, use **Settings → Linkblog → Delete linkblog** before you delete your account.
- Your [private space](#your-private-space), if you have one: its copy of your saves, feed list and highlights. It's still private to you and the apps you allow.
- Anything in Semble or Margin, which stays with that app.

Skyreader keeps copies of public posts from across the Atmosphere so the people who follow them can read them. That includes posts you made public, until you delete them from your PDS.

You can sign in again later and start a new Skyreader account. If you still have a private space and allow Skyreader to use it, what's in it comes back into your library.
