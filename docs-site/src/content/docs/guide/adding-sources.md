---
title: Adding sources
description: Follow RSS feeds, Atmosphere publications, and email newsletters, import OPML, and save from anywhere.
---

:::note[This page shows the new design]
Turn it on in **Settings → Reading → Use the new design**. Without it, some things are in another place: [where to find them](/getting-started/#try-the-new-design).
:::

Skyreader reads three kinds of sources:

- **RSS and Atom feeds**: any blog, news site, or site that publishes a feed.
- **standard.site publications**: writing published on the Atmosphere, from apps like Leaflet.
- **Email newsletters** (Supporter): sent to a private address, read in Skyreader.

## Add a feed

The **+** button (or the **a** key) opens **Add to Skyreader**. It has one box for any address, and Skyreader works out what it is:

- **A website**, like `example.com`: choose **Follow**, and its new posts come to you in **Feeds**. A feed's own address works too.
- **A link to an article**: choose **Read now** or **Save to Queue**. **Follow**, just below, follows the site it's from instead.
- **A person**, like `@ada.example` on Bluesky: choose **Follow**, then pick what of theirs to follow. If you only know their name, type it and choose **Find people called…**

Under the box are the things that don't have an address: **Upload a PDF or EPUB**, **Get newsletters by email**, **Find people to follow** and **Bring your feeds over**.

When you follow a site, Skyreader looks for the feeds on that page. One match subscribes you directly, several gives you a picker. When a site publishes both a standard.site publication and an RSS feed, the publication is listed first, since it usually carries the full text.

A feed you add starts with its newest 10 articles unread. Its older ones are there to scroll back through, already marked read, so a feed's back catalogue doesn't bury what's new. The same goes for every feed in an OPML import. Anything it publishes after you add it arrives unread as usual.

![Following a site that has several feeds: a standard.site publication listed first, RSS feeds below it](../../../assets/screenshots/add-feed.png)

A paid or member-only feed (Patreon, Supercast, a link with a personal key in it) is meant for you alone. If you've made your feed list public, Skyreader asks before publishing a link like that and lets you keep that one feed private. An OPML import keeps such feeds private without asking. See [Private feeds](/your-data/#private-feeds).

## Follow a site from an article you saved

You don't have to hunt for feeds. Open an article you saved, and if its site can be followed, **Follow** and the site's name appear in the line under its title, after the date. One tap and that site's new posts come to you in **Feeds**. Afterwards the same place reads **Following**, which opens the site in Feeds.

When the site publishes on the Atmosphere (a standard.site publication, from apps like Leaflet), Skyreader follows the publication rather than its RSS feed, since it usually carries the full text. When Skyreader finds nothing to follow, nothing extra shows.

**Home** offers the same thing for the sites you save from most. Once you've saved three or more articles from a site you don't follow, **Authors and publications you frequently read** lists it with a **Follow** button (up to three sites at a time, and only ones Skyreader found something to follow on). Links that only pass through, like a newsletter's tracked links or a shortened link, don't count toward any site. **×** stops suggesting that site, and **Not now** hides the list for a month, on that device.

Following a site doesn't mean reading everything it posts. Its newest post shows up on Home under [New from what you follow](/guide/reading/#home), one per site, and the rest wait in **Feeds** for when you want them.

It's offered on saved web pages, not on PDFs, books, or uploads. To follow a site you haven't saved anything from, use [Add a feed](#add-a-feed).

## Follow a person

Choose **+**, then **Find people to follow**, to follow an Atmosphere account (Bluesky, Blacksky, and others). Search by handle or name, pick the account, and Skyreader finds their standard.site publications for you to subscribe to.

## Publications you follow in other apps

If you follow publications in Leaflet or another app that reads standard.site, you don't have to follow them again here. Skyreader adds them to your sources by itself: a new follow shows up within a few minutes, and the ones you already had come in the first time Skyreader checks your account. They also reach any [other reader app](/guide/other-reader-apps/) you've connected.

- **Unsubscribing here sticks.** If you unsubscribe in Skyreader, the publication won't come back, even though you still follow it in the other app. Following it again there brings it back. With your [feed list public](/your-data/#subscriptions-and-a-public-feed-list), unfollow in the other app too, or the next **Check for changes** adds it back.
- **Unfollowing there removes it here**, if Skyreader added it for you. A publication you followed in Skyreader first stays until you unsubscribe here.
- **They count toward your plan's active sources.** At the limit, a new one is added parked and gathers nothing until you make room. If you're at the most sources your plan keeps, parked included, it waits in the other app and comes in once there's room.

Follows like these are public already, so Skyreader reading them shares nothing new, and it never changes what you follow in the other app.

## Email newsletters

Supporters get a private email address for newsletters. Choose **+**, then **Get newsletters by email**, to see it (it's also in **Settings → Newsletters**). Use it when you sign up for a newsletter, or forward issues to it. Each sender becomes a source under **Manage Sources → Newsletters**, and each issue arrives as an article. A signup confirmation arrives the same way, so you can click its link right in the reader.

- **Keep the address to yourself.** Anything sent to it lands in your reader. If it leaks, **Get a new address** replaces it; newsletters you already have stay, and the old address stops working.
- **The email is the article.** Skyreader shows the issue as it arrived and never fetches a web copy, so there's no **Fetch full article** for a newsletter. Saving one keeps the email too, and the save stays private to Skyreader even when [all your saves are public](/guide/saving-and-highlights/#who-can-see-your-saves).
- **Newsletters stay private.** They aren't shared with anyone, and never appear in your public feed list.
- **Removing a newsletter** stops its mail reaching Skyreader, but it doesn't unsubscribe you with the sender. Blocked senders are listed in **Settings → Newsletters**, where you can let one back in.
- **If you leave the Supporter plan**, the address stops receiving mail. Newsletters you already have stay readable.

## Your Bluesky likes and bookmarks

Like or bookmark a post on Bluesky, and the article it links to can be waiting in your reader. Go to **Manage Sources**, find **Your Bluesky likes** or **Your Bluesky bookmarks** under **The Atmosphere**, and choose **Add**. Bookmarks are private on Bluesky, so the first time Skyreader asks for permission to read them: choose **Allow** and confirm on your account provider's page.

- **Only posts with a link.** A post that links somewhere becomes an article: its card shows the post's words, then the card for the page it links to. Open either to read the page. Posts without a link are left out, and so are links back to Bluesky.
- **Newest first, by when you liked or bookmarked it.** New ones arrive within a few minutes while you read.
- **Read it, save it.** Open one to read the full article. Save it like any other article.
- **Un-liking leaves it here.** Remove the article by marking it read, or remove the source to clear them all.
- **They stay private.** Skyreader never posts anything with them, and they never appear in your public feed list.
- **They count toward your plan's active sources.** At the limit, a new one is added parked and gathers nothing until you make room.

## Folders

Any source can go in a folder: a website's feed, a blog you follow in the Atmosphere, a newsletter, even your Bluesky likes or bookmarks. One folder can hold all of these, so a folder called "Climate" can gather a website, a newsletter and a friend's linkblog.

To file sources, go to **Manage Sources**, choose **Select**, check the ones you want, then choose **Add to folder** and pick a folder or make a **New folder…**. **Remove from folder** takes them out again.

To rename a folder, choose **Rename** beside its name in **Manage Sources**. Give it the name of a folder you already have and the two merge: everything in it moves into the other folder, and the empty one goes away. If you end up with two folders whose names differ only in capitalization, like "Tech" and "tech" (an import from another reader can do this), **Manage Sources** offers to merge them in one tap. A new folder spelled like one you have joins it instead. Channels, and the **Sources** filter on your feeds, that included the old folder include the merged one.

Each folder is listed with your sources: press the arrow on the first tab of **Feeds** (on a phone, tap the name **Feeds** at the top of the page). Open it to read just what's filed there. In the **Sources** filter and in a channel, a checked folder takes in whatever you file there later too.

With your feed list public, a feed's or blog's folder goes along with it to your PDS, so other Atmospheric apps can group it the same way. Like the rest of the list, the folder's name is public. Newsletters and your Bluesky likes and bookmarks stay private to Skyreader, folder and all.

## Import and export

Most feed readers can export your feeds as an OPML file. Choose **+**, then **Bring your feeds over** (it's also in **Settings → Library & privacy → Import Feeds**). It takes that file, or a plain text file with one feed URL per line. You pick which feeds to bring in. Folders from your old reader come across as Skyreader folders.

Feeds you already follow are skipped. If some you're reading have no folder yet (parked feeds aside), the import offers to put them into the file's folders, so importing the same file again fills in folders that didn't come across the first time. It never moves a feed out of a folder you chose.

**Export OPML** hands your whole subscription list back at any time, folders included. It's at the top of **Manage Sources**, and in **Settings → Library & privacy**. Your feeds are never locked in.

## Save and subscribe from anywhere

You don't have to be in Skyreader to add to it:

- **Browser extension** ([Chrome](https://chromewebstore.google.com/detail/skyreader/kdefpnnpmajcclfepekgdkcdiklfooed) or [Firefox](https://addons.mozilla.org/firefox/addon/skyreader/)): a toolbar button that saves the page you're reading and lists the feeds it publishes, each with a subscribe button.
- **Bookmarklets** (desktop): drag **Save to Skyreader** and **Subscribe in Skyreader** from **Settings → Save from anywhere** to your bookmarks bar.
- **iPhone / iPad:** add the Save and Subscribe shortcuts from the same settings section; they appear in the share sheet.
- **Android:** install Skyreader to your home screen and it appears in the system share sheet.

## Discover

The **Discover** page suggests the writing of the people you follow on Bluesky, on two tabs: their publications, and their Skyreader linkblogs. Publications covers their standard.site publications and the blogs and newsletters Skyreader finds at their sites: the site at a domain handle (someone.com), the links on their Bluesky profile and their [Sifa](https://sifa.id) profile, and sites mentioned in their bio, like a Substack or Ghost blog. Each has a one-tap subscribe. One search covers both tabs, and each tab shows how many match. To stop seeing an account's suggestions, choose **Hide account** on its row.

**Manage Sources** shows a few of these suggestions under **Find more**, after your own sources, and so does Home while your library is still empty.

## Channels

Channels group your library into views: by topic, by kind of source, or by any filter you like. Skyreader suggests some (a Newsletters channel for your newsletter-ish feeds, for example) and you can create your own. See [Reading](/guide/reading/).

## Limits

The free plan includes 100 active feeds. Supporters get 1,000. See [Supporter](/supporter/).
