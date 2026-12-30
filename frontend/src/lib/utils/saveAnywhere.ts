import { docsUrl } from '$lib/constants/docs';
import { escapeHtml } from '$lib/utils/html';

export const CHROME_EXTENSION_URL =
  'https://chromewebstore.google.com/detail/skyreader/kdefpnnpmajcclfepekgdkcdiklfooed';
export const FIREFOX_EXTENSION_URL = 'https://addons.mozilla.org/firefox/addon/skyreader/';
export const SAVE_ANYWHERE_SETTINGS_URL = '/settings/save-anywhere';
export const SAVE_ANYWHERE_LABEL = 'Save from anywhere';

function isMobile(userAgent: string): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
}

/**
 * Send supported desktop browsers straight to their extension. Mobile browsers
 * use the settings instructions instead: Chrome and Firefox both identify
 * themselves in their iOS/Android user agents, but cannot use these desktop
 * extension listings there.
 */
export function saveAnywhereUrl(userAgent: string): string {
  if (isMobile(userAgent)) return SAVE_ANYWHERE_SETTINGS_URL;

  if (/Firefox\//i.test(userAgent)) return FIREFOX_EXTENSION_URL;
  if (/Chrome\//i.test(userAgent) && !/Edg\/|OPR\//i.test(userAgent)) {
    return CHROME_EXTENSION_URL;
  }

  return SAVE_ANYWHERE_SETTINGS_URL;
}

export function saveAnywhereLabel(userAgent: string): string {
  const url = saveAnywhereUrl(userAgent);
  if (url === CHROME_EXTENSION_URL) return 'Install Chrome extension';
  if (url === FIREFOX_EXTENSION_URL) return 'Install Firefox extension';
  return SAVE_ANYWHERE_LABEL;
}

export interface SaveAnywhereOffer {
  /** What fits here: the extension, a bookmarks-bar button, or the phone's share menu. */
  way: 'extension' | 'bookmark' | 'share';
  /** The button's words. */
  action: string;
  href: string;
}

/** The quicker way to save, where a reader is pasting a link (add/ExtensionOffer). */
export function saveAnywhereOffer(userAgent: string, touchPoints = 0): SaveAnywhereOffer {
  // An iPad says it's a Mac, and no Mac has a touch screen.
  const mobile = isMobile(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
  const href = mobile ? SAVE_ANYWHERE_SETTINGS_URL : saveAnywhereUrl(userAgent);
  if (href === CHROME_EXTENSION_URL) return { way: 'extension', action: 'Add to Chrome', href };
  if (href === FIREFOX_EXTENSION_URL) return { way: 'extension', action: 'Add to Firefox', href };
  return { way: mobile ? 'share' : 'bookmark', action: 'Set it up', href };
}

export function openSaveAnywhere(): void {
  const url = saveAnywhereUrl(window.navigator.userAgent);
  // Extension listings leave the app, so keep the reader open behind them.
  if (url === SAVE_ANYWHERE_SETTINGS_URL) {
    window.location.assign(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * The one-time tip after a reader's first save by pasting a link: the quicker
 * way to save that fits this device, at the moment it pays off (rather than a
 * tour beforehand). Settings keeps the full list.
 */
export function firstSaveTip(userAgent: string): { message: string; label: string; href: string } {
  const href = saveAnywhereUrl(userAgent);
  if (href === CHROME_EXTENSION_URL || href === FIREFOX_EXTENSION_URL) {
    const browser = href === FIREFOX_EXTENSION_URL ? 'Firefox' : 'Chrome';
    return {
      message: 'Saved. Next time, save straight from the page.',
      label: `Get the ${browser} extension`,
      href,
    };
  }
  if (isMobile(userAgent)) {
    return {
      message: "Saved. Next time, save from any app's share menu.",
      label: 'Set it up',
      href,
    };
  }
  return { message: 'Saved. You can also save from anywhere you read.', label: 'See how', href };
}

/** localStorage: the first-save tip has been shown on this device. */
export const FIRST_SAVE_TIP_KEY = 'skyreader-first-save-tip';

/**
 * What a reader is told when the site refused the server's fetcher. Deliberately
 * not an apology and not a technical account of bot filters: the page is open in
 * their browser, so there is a way through, and the line's whole job is to point
 * at it.
 */
export const BLOCKED_SAVE_LINE = 'That site blocks automated readers.';

/**
 * The sentence that follows BLOCKED_SAVE_LINE. It has to match where the action
 * actually points. On a phone there is no extension to install here, but the
 * extensions are still the way to the full text, so the hint names them and
 * where they run (the settings the action opens link both). Desktop browsers with
 * no listing of ours get no extension promise.
 */
export function saveAnywhereHint(userAgent: string): string {
  if (isMobile(userAgent)) {
    return 'On a computer, the Chrome or Firefox extension can save it from the page itself.';
  }
  if (saveAnywhereUrl(userAgent) === SAVE_ANYWHERE_SETTINGS_URL) {
    return "Saving it from the page you're on still works.";
  }
  return 'The extension saves it from the page you already have open.';
}

/** Where a blocked save sends the reader, and what they are told about it. */
export interface BlockedSaveAction {
  label: string;
  href: string;
  hint: string;
}

/** The way through, labelled for whatever browser the reader is in. */
export function blockedSaveAction(): BlockedSaveAction {
  const ua = window.navigator.userAgent;
  return { label: saveAnywhereLabel(ua), href: saveAnywhereUrl(ua), hint: saveAnywhereHint(ua) };
}

/**
 * Why a URL save came back without the article. `blocked` is the site refusing
 * the server's fetcher; `pdf` is a PDF the server couldn't turn into text (too
 * large, password-protected, a failed parse); `pdfUpgrade` is a PDF left unread
 * because the reader's plan doesn't include PDFs (a Supporter feature); `epub`
 * and `epubUpgrade` are the same two for an EPUB; `empty`
 * is a page fetched fine but with no article text in it (usually one that
 * builds its text with scripts, which the extension sees and the server
 * doesn't); `failed` is anything else that went wrong fetching or extracting
 * the page (a timeout, a broken page, the proxy itself).
 */
export type SaveFetchFailure =
  'blocked' | 'pdf' | 'pdfUpgrade' | 'epub' | 'epubUpgrade' | 'empty' | 'failed';

/** The file a failure is about, for one that's about a file (a PDF or an EPUB). */
function failedFile(reason: SaveFetchFailure): { kind: 'PDF' | 'EPUB'; upgrade: boolean } | null {
  if (reason === 'pdf' || reason === 'pdfUpgrade') {
    return { kind: 'PDF', upgrade: reason === 'pdfUpgrade' };
  }
  if (reason === 'epub' || reason === 'epubUpgrade') {
    return { kind: 'EPUB', upgrade: reason === 'epubUpgrade' };
  }
  return null;
}

/**
 * Whether an article body has anything to read: text, or media standing in for
 * it (an image post, an embedded video). An extraction of a page that builds
 * its article with scripts comes back as an empty shell like `<body></body>`.
 */
export function hasReadableContent(html: string | null | undefined): html is string {
  if (!html) return false;
  if (/<(img|picture|video|audio|iframe|svg|math|canvas|object|embed)\b/i.test(html)) return true;
  return /\S/.test(
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;|&#160;/g, ' ')
  );
}

/**
 * Whether the browser extension is a way to the full text. It reads a web page
 * from the reader's own browser, but a PDF tab can't be scripted (and an EPUB
 * link downloads rather than opens), so it sends a file through the same server
 * extraction that just failed.
 */
export function extensionCanHelp(reason: SaveFetchFailure): boolean {
  return failedFile(reason) === null;
}

/**
 * Marks a body as the note from failedSaveBody rather than article text, so it
 * is never counted as words (a read time for a page nobody fetched) and a later
 * save that does fetch the article knows it may replace it.
 */
// Wording for a failed save; an empty extraction can also be met on open, so it omits this.
const SAVED_LINK_SUFFIX = " The link is saved, so it's here when you want it.";
const FAILED_SAVE_MARKER = 'data-skyreader-note="fetch-failed"';

/** Whether `html` is the note a link-only save stores in place of the article. */
export function isFailedSaveBody(html: string | null | undefined): boolean {
  return Boolean(html?.includes(FAILED_SAVE_MARKER));
}

/**
 * The body of a save whose article couldn't be fetched. The link is still worth
 * keeping, so the save goes through with this note in place of the text: what
 * happened, a way to the page itself, and the way through (the extension reads
 * the page from the reader's own browser, and re-saving from it replaces this
 * note with the full text).
 */
export function failedSaveBody(url: string, reason: SaveFetchFailure): string {
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    // Keep the raw URL as the link text.
  }
  const file = failedFile(reason);
  const why =
    reason === 'blocked'
      ? "Skyreader couldn't fetch this article: the site blocks automated readers."
      : file?.upgrade
        ? `Reading ${file.kind}s in Skyreader is a Supporter feature.`
        : file
          ? `Skyreader couldn't read the text of this ${file.kind}.`
          : reason === 'empty'
            ? "Skyreader couldn't find the article text on this page."
            : "Skyreader couldn't fetch this article.";
  const link = (href: string, text: string) =>
    `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
  if (!extensionCanHelp(reason)) {
    return [
      `<p ${FAILED_SAVE_MARKER}>${why}${reason === 'empty' ? '' : SAVED_LINK_SUFFIX}</p>`,
      `<p>${link(url, `Open it on ${host}`)}</p>`,
      // Saving the link again once they are a Supporter replaces this note.
      ...(file?.upgrade
        ? [
            `<p>${link('/supporter', 'Become a Supporter')} to read and highlight ${file.kind}s here.</p>`,
          ]
        : []),
    ].join('\n');
  }
  return [
    `<p ${FAILED_SAVE_MARKER}>${why}${reason === 'empty' ? '' : SAVED_LINK_SUFFIX}</p>`,
    `<p>${link(url, `Read it on ${host}`)}</p>`,
    '<p>The browser extension can still save the full text. Open the article, then use ' +
      '<strong>Save this page</strong>; it replaces this note.</p>',
    `<p>${link(CHROME_EXTENSION_URL, 'Chrome extension')} · ` +
      `${link(FIREFOX_EXTENSION_URL, 'Firefox extension')} · ` +
      `${link(docsUrl('siteBlocksSaving'), "When a site won't let Skyreader read it")}</p>`,
  ].join('\n');
}

const LINK_TITLE_MAX = 80;

/**
 * A title for a save kept as a link only, when nothing better is known: the URL
 * without its scheme, `www.`, query or fragment, cut to a line. Better in a list
 * than a blank, and far better than whatever a bot check called itself.
 */
export function linkTitle(url: string): string {
  let text = url;
  try {
    const u = new URL(url);
    text = u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '');
  } catch {
    // Not a URL we can take apart: trim the raw string instead.
  }
  try {
    text = decodeURI(text);
  } catch {
    // Malformed escapes: keep it encoded.
  }
  const chars = Array.from(text); // by code point, so a surrogate pair isn't split
  return chars.length > LINK_TITLE_MAX ? `${chars.slice(0, LINK_TITLE_MAX - 1).join('')}…` : text;
}

/** The line a caller shows once a save kept only the link. */
export function failedSaveLine(reason: SaveFetchFailure): string {
  if (reason === 'blocked') return `Saved the link only. ${BLOCKED_SAVE_LINE}`;
  const file = failedFile(reason);
  if (file?.upgrade) return `Saved the link only. Reading ${file.kind}s is a Supporter feature.`;
  if (file) return `Saved the link only. Skyreader couldn't read this ${file.kind}.`;
  if (reason === 'empty') return "Saved the link only. Skyreader couldn't find the article text.";
  return "Saved the link only. Skyreader couldn't fetch the article.";
}
