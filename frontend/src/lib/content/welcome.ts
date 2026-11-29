// The welcome piece: a short tour a new reader opens from first-run Home. It
// opens in the real reader as an article that lives in the app, not as a save,
// so highlighting and the link menu work on it and nothing is put in the
// reader's library. Its example links are ordinary links: tapping one offers
// Save, so the reader's first save is one they chose. Resolved by its key in
// utils/readerLink.ts, so `?read=skyreader:welcome` opens it on any surface.
//
// The same text is a page on the docs site (docs-site/src/content/docs/welcome.md),
// and that page is the article's url: a highlight published to Margin or quoted
// on Bluesky, a recommend or a share all point at a page that holds the words,
// and saving the tour saves that page. Change one, change both.
import type { Article } from '$lib/types';

export const WELCOME_KEY = 'skyreader:welcome';
// Tapped in the reader, this one goes straight to the in-app board (no link menu).
export const WELCOME_FEEDBACK_URL = 'https://skyreader.app/feedback';

const WELCOME_HTML = `
<p>Skyreader is a reading app that helps you track the articles, people, and publications you care about and want to deeply read.</p>
<p>With Skyreader you can:</p>
<ul>
  <li>save articles from anywhere on the web to read later</li>
  <li>highlight and take notes to deepen your understanding while reading</li>
  <li>discover connections and conversations happening on the articles you read</li>
  <li>follow authors and publications to find new articles to read</li>
</ul>
<h2>Highlighting and note taking</h2>
<p>Double-tap or double-click any paragraph to quickly make a highlight. Take a note in the margin to start deeply engaging with the text. Try it here!</p>
<p>Your highlights and notes are private by default, but you can also share them publicly to start a conversation. Tap the Margin button to make it public or the Bluesky button to draft a Bluesky post with the quoted text.</p>
<h2>Saving articles to read later</h2>
<p>Tapping a link lets you save the article to Skyreader to read later. Try it on these articles you might want to read:</p>
<ul>
  <li><a href="https://andymatuschak.org/books/">Why books don’t work</a></li>
  <li><a href="https://maggieappleton.com/garden-history">A Brief History &amp; Ethos of the Digital Garden</a></li>
  <li><a href="https://augmentingcognition.com/ltm.html">Augmenting Long-term Memory</a></li>
  <li><a href="https://overreacted.io/a-social-filesystem/">A Social Filesystem</a></li>
  <li><a href="https://www.robinsloan.com/notes/home-cooked-app/">An app can be a home-cooked meal</a></li>
  <li><a href="https://blog.cosmik.network/change-world-tft">From Users to Sense-Makers</a></li>
</ul>
<p>Saved articles wait in your Library queue with their full text. You can even read them offline. When you're done with one, archive it. If you want to organize your reading material you can also create collections in the Library shelf.</p>
<h2>Saving from anywhere</h2>
<p>Save an article from anywhere by pasting the link into Skyreader or by installing the Chrome or Firefox extension.</p>
<h2>Discover connections and conversations</h2>
<p>At the end of a saved article you can see the conversations about it happening across the web. This includes posts from Bluesky, connections to other articles and links made on Semble, and citations for papers.</p>
<h2>Much more</h2>
<p>Skyreader has many more features to help you get more out of your reading that you will eventually discover, but this should be enough to get you going. Let me know if you run into any issues by posting in <a href="${WELCOME_FEEDBACK_URL}">Feedback</a> or emailing <a href="mailto:support@skyreader.app">support@skyreader.app</a>.</p>
<p>I hope Skyreader is helpful for you and happy reading!</p>
`.trim();

export const WELCOME_URL = 'https://docs.skyreader.app/welcome/';

/**
 * The welcome piece as an article for the reader, at its docs page. One object for the app's life: the reader
 * re-resolves its key as the stores change, and a new object each time would
 * read as a new item, resetting it under the reader (closing the link menu).
 */
let welcome: Article | null = null;

export function welcomeArticle(): Article {
  return (welcome ??= {
    subscriptionId: 0,
    guid: WELCOME_KEY,
    url: WELCOME_URL,
    title: 'Welcome to Skyreader',
    author: 'Tim',
    content: WELCOME_HTML,
    // Undated: the reader shows no date for it.
    publishedAt: '',
    fetchedAt: 0,
    wordCount: 360,
  });
}

/** Whether a reader key is the welcome piece. */
export function isWelcomeKey(key: string | null | undefined): boolean {
  return key === WELCOME_KEY;
}
