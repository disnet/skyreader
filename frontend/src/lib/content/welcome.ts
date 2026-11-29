// The welcome piece: a short tour a new reader opens from first-run Home. It
// opens in the real reader as an article that lives in the app, not as a save,
// so highlighting and the link menu work on it and nothing is put in the
// reader's library. Its example links are ordinary links: tapping one offers
// Save, so the reader's first save is one they chose. Resolved by its key in
// utils/readerLink.ts, so `?read=skyreader:welcome` opens it on any surface.
//
// Its text is the docs page (docs-site/src/content/docs/welcome.md), bundled at
// build time and rendered the first time the tour is asked for, so the two can't
// drift: edit the page and the app follows on its next deploy. That page is
// also the article's url: a highlight published to Margin or quoted on Bluesky, a
// recommend or a share all point at a page that holds the words, and saving the
// tour saves that page.
import { Marked } from 'marked';
import type { Article } from '$lib/types';
import WELCOME_DOC from '../../../../docs-site/src/content/docs/welcome.md?raw';

export const WELCOME_KEY = 'skyreader:welcome';
// Tapped in the reader, this one goes straight to the in-app board (no link menu).
// The docs page links it as written here; welcome.test.ts holds the two together.
export const WELCOME_FEEDBACK_URL = 'https://skyreader.app/feedback';

/**
 * The docs page as the reader's article: its frontmatter `title`, and its body
 * (less the frontmatter and HTML comments, which are notes for editors) as HTML.
 */
export function welcomeFromMarkdown(doc: string): { title: string; html: string } {
  const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(doc);
  const raw = front?.[1].match(/^title:\s*(.+?)\s*$/m)?.[1];
  // YAML allows the title quoted (as it must be if it holds a colon).
  const title = raw?.replace(/^(['"])(.*)\1$/, '$2') ?? 'Welcome to Skyreader';
  const body = (front ? doc.slice(front[0].length) : doc).replace(/<!--[\s\S]*?-->/g, '');
  return { title, html: (new Marked().parse(body, { async: false }) as string).trim() };
}

export const WELCOME_URL = 'https://docs.skyreader.app/welcome/';

/**
 * The welcome piece as an article for the reader, at its docs page. One object for the app's life: the reader
 * re-resolves its key as the stores change, and a new object each time would
 * read as a new item, resetting it under the reader (closing the link menu).
 */
let welcome: Article | null = null;

export function welcomeArticle(): Article {
  if (welcome) return welcome;
  const { title, html } = welcomeFromMarkdown(WELCOME_DOC);
  return (welcome = {
    subscriptionId: 0,
    guid: WELCOME_KEY,
    url: WELCOME_URL,
    title,
    author: 'Tim',
    content: html,
    // Undated: the reader shows no date for it.
    publishedAt: '',
    fetchedAt: 0,
    wordCount: html
      .replace(/<[^>]+>/g, ' ')
      .split(/\s+/)
      .filter(Boolean).length,
  });
}

/** Whether a reader key is the welcome piece. */
export function isWelcomeKey(key: string | null | undefined): boolean {
  return key === WELCOME_KEY;
}
