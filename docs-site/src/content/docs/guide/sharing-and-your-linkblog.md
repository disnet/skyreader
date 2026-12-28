---
title: Sharing and your linkblog
description: Post links with commentary to a public linkblog that's portable across the Atmosphere.
---

Sharing in Skyreader means posting a link, with your commentary, to your **linkblog**: a public publication that anyone can read, follow, or subscribe to by RSS.

## Recommending

**Recommend** is the quick version: one tap, no note. It says "this is worth reading" and nothing more. Tap it again to take it back. On a phone or in a narrow window, an article card keeps Recommend in its **⋯** menu. In the reader on a computer, it's at the end of the article, and in the **⋯** menu.

A recommend is a public record in your PDS, so anyone can see it, and other Atmospheric apps can read it. When the article is itself published on standard.site (in Leaflet, for example), the recommend also reaches its author through standard.site.

Recommends don't appear on your linkblog. When you have something to say about an article, share it instead.

## The composer

On an article's card, at the end of an article, or in the reader's **⋯** menu, **Share** opens a short menu: share to your linkblog, post to Bluesky, or open the article's discussion page. Posting to Bluesky can carry up to four of your highlights on the article as images (see [Posting a highlight to Bluesky](/guide/saving-and-highlights/#posting-a-highlight-to-bluesky)). Sharing to your linkblog opens the composer, a card docked at the bottom of the screen. The article stays readable behind it, so you can draft on one side and gather quotes with the other, and you can minimize the composer to a slim bar while you read.

![The share composer docked over an article, holding a quoted passage and a line of commentary in one box, the article's link card below them, and an optional "Posted from skyreader.app" line](../../../assets/screenshots/linkblog-composer.png)

A post is your commentary plus any **quoted passages** you pull in, written together in one box. **Add quote** offers your highlights on that article, shown with their surrounding context, and the article's own excerpt; while the composer is open, the quote button on a selection in the article adds that passage to the end. A quote is any line that starts with `>`, and the composer marks it with a gold rule, the way it will look in the post. You can type the `>` yourself to quote something, or delete it to turn a quote back into your own words.

Because it's all one text, you rearrange a post the way you'd edit anything else: cut, paste, undo. With a keyboard, **Alt+↑** and **Alt+↓** (**Option** on a Mac) move the paragraph or quote you're in up or down, and **⌘⇧9** (**Ctrl+Shift+9** on Windows and Linux) turns the selected lines into a quote or back.

Drafts save locally as you type and survive closing the reader; nothing is public until you choose **Post**.

You can edit a post's note after publishing, or take a post down.

## Also posting to Bluesky

Tick **Also on Bluesky** in the composer to post the share to Bluesky as well, from your own account. The box stays ticked for your next share until you untick it. The first time, Skyreader asks for permission to post for you.

A Bluesky post holds 300 characters, so the composer shows what yours will carry before you post:

- **Your commentary** becomes the post's text, trimmed to fit if it runs long.
- **Quoted passages** go out as images (text shots): each quote set in the article's type, signed with the article's title and site. Bluesky takes up to four. The image's description is the quote itself, so it stays readable to screen readers. Switch **Quotes as** to **Text** to put the quotes in the text instead.
- **The link.** Without images, the post carries the article's link card. With them, Bluesky can't show a card too, so the link goes in the text.
- **The discussion link.** The post ends with a link to the article's [discussion page](#discussion-across-the-atmosphere), where anyone, signed in or not, can see who else on Bluesky and the Atmosphere wrote about it. It's added to the article's card or link, never in place of it, and counts toward the 300 characters.

The Bluesky post is separate from your linkblog post: editing or removing the share here doesn't change it. Manage it in Bluesky.

## Where your linkblog lives

Your linkblog is a publication stored in your PDS, which means it's yours in a concrete way: it's readable across the Atmosphere and it outlives Skyreader.

Every linkblog gets a public page at `linkblogs.skyreader.app/your-handle`, with its own RSS feed, so anyone can follow it, in Skyreader or in any feed reader. Each post there, and in the feed, also links the article's discussion page, so a reader can see what others said about it.

If you already publish on the Atmosphere, you can point sharing at a standard.site publication you own (in Leaflet or similar) instead of the Skyreader-made one (**Settings → Linkblog**). An optional toggle keeps a page of just your links on linkblogs.skyreader.app.

## How your posts read

Your link posts are Atmosphere records, so other apps can render them too. On a connected publication they sit beside that site's own writing. **Settings → Linkblog** shapes how a post reads:

![The "How your posts read" settings: a post title select, a link card position select, and the "Posted from Skyreader" offer toggle](../../../assets/screenshots/linkblog-post-settings.png)

- **Post title.** Marks the post as a link rather than a copy of the article: 🔗 before the article title (the default), the title in quotes, or the title exactly as written. The marker is for other apps; Skyreader and your linkblog page always show the plain title.
- **Link card.** Where the article's card sits in the post: with the quote, above your commentary (the default), first, or last. With the quote, a reader knows what you're responding to before they read the response. The composer shows the card above or below your writing.

Changing either applies to new posts; posts you already published keep the shape they were written in.

If you'd like your posts to say where they came from, turn on **Offer a "Posted from Skyreader" line when sharing**. That adds a checkbox to the composer.

## Discussion across the Atmosphere

Every article has a public page showing what people across the Atmosphere said about it: who posted it on Bluesky, noted it on a linkblog, commented on Leaflet, highlighted it on Margin, or saved it to Semble (with the collections they filed it in), plus the other articles people have connected it to on Semble. Put `read.skyreader.app/` in front of any link to open it, for example `read.skyreader.app/https://example.com/a-post`, and send that page instead of the bare link. From the page, anyone can save the article or subscribe to its publication in Skyreader, signing in first if they need to.

You can also reach it from wherever you are:

- **On an article's card**, choose **Open discussion page** from the **Share** menu.
- **In the reader**, open **Share** in the **⋯** menu (under the page on a phone) and choose **Open discussion page** or **Copy discussion link**, or open **Public page** next to the Discussion heading.
- **In the browser extension**, choose **See the conversation** in its popup, or right-click any link or page.
- **On a linkblog post**, follow **See the conversation across the Atmosphere**.
- **With a bookmarklet**, in any browser: drag <a href="javascript:void(window.open('https://read.skyreader.app/'+location.href.split('#')[0]))">See the conversation</a> to your bookmarks bar, then click it on any article.

The page gathers posts and notes that are already public, credited to the people who wrote them. It leaves out anyone who has asked Bluesky not to show their account to logged-out viewers.

## What's public

Shared links and recommends are **always public**. They're the parts of Skyreader that are public by design; everything else you do while reading is private by default (see [Your data](/your-data/)).

Deleting your linkblog removes every link post from your PDS. You can restore the linkblog afterward to start sharing again, but deleted posts don't come back.
