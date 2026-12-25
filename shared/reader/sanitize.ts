/**
 * Makes an article's HTML safe to put on the page, and fit to read there: the web app
 * and the phone apps' reader page clean it alike, so a highlight's words are the same
 * in both. DOMPurify is handed in, since nothing here has dependencies of its own.
 */

/** As much of DOMPurify as this uses. */
export interface Purifier {
  addHook(name: 'uponSanitizeElement', hook: (node: Node, data: { tagName: string }) => void): void;
  addHook(name: 'afterSanitizeAttributes', hook: (node: Element) => void): void;
  removeHook(name: 'uponSanitizeElement' | 'afterSanitizeAttributes'): unknown;
  sanitize(html: string, config: Record<string, unknown>): string;
}

/**
 * Hosts allowed to be embedded via <iframe>. Only well-known video
 * providers are permitted; any other iframe is stripped during sanitization.
 */
const ALLOWED_IFRAME_HOSTS = new Set([
  'www.youtube.com',
  'youtube.com',
  'www.youtube-nocookie.com',
  'youtube-nocookie.com',
  'player.vimeo.com',
]);

const LAYOUT_TABLE_TAGS = new Set(['TABLE', 'TD', 'TH', 'TR', 'COL', 'COLGROUP']);

const VIDEO_IFRAME_ALLOW =
  'accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen';

const YOUTUBE_HOSTS = new Set([
  'www.youtube.com',
  'youtube.com',
  'www.youtube-nocookie.com',
  'youtube-nocookie.com',
]);

/**
 * Opens a YouTube embed to the reader's own controls (actions/video-transcript.ts:
 * a transcript's timestamps seek the player). `enablejsapi` turns on its
 * postMessage API, and `origin` is the page allowed to drive it. `autoplay` in
 * the permission list is what lets a timestamp click start playback in a
 * cross-origin frame; the `autoplay=0` the URL is forced to still keeps the video
 * from starting on its own.
 */
function enableYouTubeApi(iframe: Element, src: string): void {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return;
  }
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return;
  url.searchParams.set('enablejsapi', '1');
  if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) {
    url.searchParams.set('origin', location.origin);
  }
  iframe.setAttribute('src', url.href);
  iframe.setAttribute('allow', `${VIDEO_IFRAME_ALLOW}; autoplay`);
}

function disableIframeAutoplay(url: URL): void {
  url.searchParams.set('autoplay', '0');

  // Vimeo's background mode implies autoplay + muted + loop with controls hidden.
  if (url.hostname.toLowerCase() === 'player.vimeo.com' && url.searchParams.get('background')) {
    url.searchParams.set('background', '0');
  }
}

/**
 * Returns the normalized (absolute, https) URL for a video iframe src if it
 * points at an allowed provider, or null if the iframe should be removed.
 */
export function allowedIframeSrc(src: string | null, base: URL | null): string | null {
  if (!src) return null;
  let url: URL;
  try {
    url = new URL(src, base ?? undefined);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!ALLOWED_IFRAME_HOSTS.has(url.hostname.toLowerCase())) return null;
  disableIframeAutoplay(url);
  return url.href;
}

/**
 * Returns `url` only if it is a navigable http(s) absolute URL, else undefined.
 *
 * Use at any `<a href>` sink fed by untrusted data — publication/document URLs
 * come straight from authors' PDS records, so a malicious author can supply a
 * `javascript:` / `data:` scheme that would execute on click. Binding the result
 * to `href` (which renders nothing for undefined) neutralizes that vector while
 * leaving real links intact.
 */
export function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const { protocol } = new URL(url);
    if (protocol === 'http:' || protocol === 'https:') return url;
  } catch {
    /* not a valid absolute URL */
  }
  return undefined;
}

/** A base used for post-sanitize URL rewriting must itself be a web URL. */
export function safeSanitizerBase(baseUrl: string | null | undefined): URL | null {
  const navigableBase = safeHref(baseUrl);
  if (!navigableBase) return null;
  try {
    return new URL(navigableBase);
  } catch {
    return null;
  }
}

/**
 * Sanitizes HTML content, rewrites relative URLs to be absolute
 * based on the article's source URL, and opens all links in new tab.
 */
export function sanitizeArticle(purifier: Purifier, html: string, baseUrl?: string): string {
  if (!html) return '';

  const base = safeSanitizerBase(baseUrl);

  // MathML: drop the annotation payloads outright. <semantics> pairs the
  // presentation markup the browser renders with alternate encodings of the
  // same expression, and MathJax/LaTeXML feeds (arXiv et al) ship a TeX
  // <annotation> next to every equation. DOMPurify would otherwise unwrap the
  // disallowed tag and keep its text, printing raw "a^2+b^2" beside the
  // rendered math. <annotation-xml> stays out of ADD_TAGS as well: with
  // encoding="text/html" it is an HTML integration point and a classic mXSS
  // namespace-confusion vector.
  purifier.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'annotation' || data.tagName === 'annotation-xml') {
      node.parentNode?.removeChild(node);
    }
  });

  // Add hook to process URLs and links
  purifier.addHook('afterSanitizeAttributes', (node) => {
    // Rewrite img src (only if we have a valid base)
    if (node.tagName === 'IMG') {
      // A daily issue can contain several full articles. Keep below-fold media
      // from competing with the text the reader is currently looking at.
      node.setAttribute('loading', 'lazy');
      node.setAttribute('decoding', 'async');

      if (base && node.hasAttribute('src')) {
        const src = node.getAttribute('src');
        if (src) {
          const absoluteUrl = resolveUrl(src, base);
          if (absoluteUrl) {
            node.setAttribute('src', absoluteUrl);
          }
        }
      }
    }

    // Email newsletters lay out in fixed-width tables (`<table width="600">`).
    // Drop the layout dimensions so the table reflows to the reading column
    // instead of overflowing it on a phone, where the wider-than-screen block
    // also triggers mobile text autosizing.
    if (LAYOUT_TABLE_TAGS.has(node.tagName)) {
      node.removeAttribute('width');
      node.removeAttribute('height');
    }

    // Rewrite srcset (only if we have a valid base)
    if (base && node.hasAttribute('srcset')) {
      const srcset = node.getAttribute('srcset');
      if (srcset) {
        const rewritten = rewriteSrcset(srcset, base);
        node.setAttribute('srcset', rewritten);
      }
    }

    // Process anchor tags: rewrite href and open in new tab
    // Upper-cased: an SVG <a> reports a lowercase tagName.
    // Ours alone: set on rendered content by footnoteNav.ts, never taken from a feed.
    if (node.tagName.toUpperCase() === 'A') {
      for (const name of [
        'data-in-page',
        'data-note-marker',
        'data-note-role',
        'data-note-label',
      ]) {
        node.removeAttribute(name);
      }
    }
    if (node.tagName === 'A' && node.hasAttribute('href')) {
      const href = node.getAttribute('href');
      // A link to a place in this article (a footnote marker, a contents
      // entry) is marked with the id it points at before its href is
      // rewritten, so the reader can follow it in place (utils/footnoteNav.ts).
      // Never trusted from the feed: cleared above, set only here.
      const inPage = href ? inPageId(href, base) : null;
      if (inPage) node.setAttribute('data-in-page', inPage);
      if (href) {
        // Handle anchor-only links by pointing to original article
        if (href.startsWith('#') && base) {
          node.setAttribute('href', base.href + href);
        } else if (base) {
          const absoluteUrl = resolveUrl(href, base);
          if (absoluteUrl) {
            node.setAttribute('href', absoluteUrl);
          }
        }
      }
      // Open all links in new tab
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }

    // Rewrite video/audio src and poster (only if we have a valid base)
    if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') {
      node.removeAttribute('autoplay');
      node.setAttribute('preload', 'metadata');
    }

    if (
      base &&
      (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') &&
      node.hasAttribute('src')
    ) {
      const src = node.getAttribute('src');
      if (src) {
        const absoluteUrl = resolveUrl(src, base);
        if (absoluteUrl) {
          node.setAttribute('src', absoluteUrl);
        }
      }
    }
    if (base && node.tagName === 'VIDEO' && node.hasAttribute('poster')) {
      const poster = node.getAttribute('poster');
      if (poster) {
        const absoluteUrl = resolveUrl(poster, base);
        if (absoluteUrl) {
          node.setAttribute('poster', absoluteUrl);
        }
      }
    }

    // Rewrite source src (only if we have a valid base)
    if (base && node.tagName === 'SOURCE' && node.hasAttribute('src')) {
      const src = node.getAttribute('src');
      if (src) {
        const absoluteUrl = resolveUrl(src, base);
        if (absoluteUrl) {
          node.setAttribute('src', absoluteUrl);
        }
      }
    }

    // Only allow iframes from trusted video providers; strip all others.
    if (node.tagName === 'IFRAME') {
      const normalized = allowedIframeSrc(node.getAttribute('src'), base);
      if (!normalized) {
        node.remove();
        return;
      }
      node.setAttribute('src', normalized);
      node.setAttribute('loading', 'lazy');
      node.setAttribute('allow', VIDEO_IFRAME_ALLOW);
      node.setAttribute('allowfullscreen', '');
      node.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      enableYouTubeApi(node, normalized);
      // Drop fixed dimensions so the responsive CSS wrapper controls sizing.
      node.removeAttribute('width');
      node.removeAttribute('height');
      node.removeAttribute('style');
    }
  });

  const sanitized = purifier.sanitize(html, {
    // <semantics> is a plain MathML container; allowing it keeps equations
    // well-formed now that the annotations inside are removed above. The rest
    // of MathML already survives via DOMPurify's default mathMl profile.
    ADD_TAGS: ['iframe', 'semantics'],
    ADD_ATTR: [
      'allow',
      'allowfullscreen',
      'frameborder',
      'referrerpolicy',
      'scrolling',
      // MathML accessibility hints publishers attach to <math>: a plain-text
      // rendering (alttext) and MathML-Core semantic intent. Both are inert
      // token strings — no URL or handler sink.
      'alttext',
      'intent',
      // <mtable> layout attributes that LaTeXML/MathJax emit for every aligned
      // equation, matrix, and cases block. DOMPurify's default MathML allowlist
      // omits these (it ships a legacy "columnsalign" that no engine emits),
      // so without them multi-line equations lose their alignment and collapse
      // to centered. All are enumerated layout tokens — safe on any element.
      'columnalign',
      'columnspacing',
      'columnwidth',
      'equalrows',
      'equalcolumns',
      'groupalign',
      'minlabelspacing',
      'side',
      'form',
    ],
    // Block attacker-supplied CSS: a feed can otherwise inject a <style> block or
    // inline style= to overlay/hide the app shell (clickjacking / content spoofing,
    // since the prod CSP allows 'unsafe-inline' styles). We rely on our own classes
    // for layout, never on styles carried in feed HTML.
    //
    // The same goes for HTML's pre-CSS presentational markup, which email
    // templates still lean on: <font size="1"> alone shrinks a newsletter to
    // 10px, and face/color/bgcolor override the reading typeface and break
    // dark mode. The wrappers are unwrapped (DOMPurify keeps their text), so
    // the body falls back to the reader's own type.
    FORBID_TAGS: ['style', 'font', 'basefont', 'big'],
    FORBID_ATTR: [
      'style',
      'size',
      'face',
      'color',
      'bgcolor',
      'background',
      'text',
      'link',
      'vlink',
      'alink',
    ],
  });

  // Remove hooks to avoid affecting other calls
  purifier.removeHook('afterSanitizeAttributes');
  purifier.removeHook('uponSanitizeElement');

  return sanitized;
}

/**
 * The id an article's link points at when it's a place in the article itself:
 * a bare `#id`, or the article's own address with a fragment (extractors and
 * newsletters often write footnote links out in full). Compared loosely — the
 * scheme, a leading `www.`, a trailing slash and the query aside — since a feed's links don't always match the
 * address it was fetched from.
 */
function inPageId(href: string, base: URL | null): string | null {
  let fragment: string;
  if (href.startsWith('#')) {
    fragment = href.slice(1);
  } else {
    if (!base) return null;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      return null;
    }
    // The query is set aside too: an item's address often carries tracking
    // parameters its own links don't. A false match costs nothing, since the
    // reader follows a link in place only when the id is in this content.
    const loose = (u: URL) => `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`;
    if (!/^https?:$/.test(url.protocol) || !url.hash || loose(url) !== loose(base)) return null;
    fragment = url.hash.slice(1);
  }
  if (!fragment) return null;
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

/**
 * Resolves a URL against a base URL.
 * Returns the absolute URL or null if resolution fails.
 */
function resolveUrl(url: string, base: URL): string | null {
  // Skip data: and blob: URLs
  if (url.startsWith('data:') || url.startsWith('blob:')) {
    return null;
  }

  // Skip already absolute URLs
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return null;
  }

  // Skip javascript: and other protocol URLs
  if (url.includes(':')) {
    return null;
  }

  // Skip anchor-only links
  if (url.startsWith('#')) {
    return null;
  }

  try {
    return new URL(url, base).href;
  } catch {
    return null;
  }
}

/**
 * Rewrites srcset attribute to use absolute URLs.
 * Handles URLs that contain commas (like Cloudflare image URLs).
 */
function rewriteSrcset(srcset: string, base: URL): string {
  // Parse srcset entries. Each entry is a URL followed by whitespace and a descriptor.
  // Entries are separated by commas, but URLs can contain commas (e.g., /image/format=auto,width=500/photo.jpg).
  // The descriptor is a width (e.g., 500w) or pixel density (e.g., 2x).
  // We match: URL (anything), then whitespace, then descriptor, then comma or end.
  const entryRegex = /\s*(.+?)\s+(\d+(?:\.\d+)?[wx])\s*(?:,|$)/gi;

  const entries: string[] = [];
  let match;

  while ((match = entryRegex.exec(srcset)) !== null) {
    const url = match[1].trim();
    const descriptor = match[2];
    const absoluteUrl = resolveUrl(url, base) || url;
    entries.push(`${absoluteUrl} ${descriptor}`);
  }

  if (entries.length === 0) {
    // Fallback: maybe there's no descriptor, treat as single URL
    const trimmed = srcset.trim();
    if (trimmed) {
      const absoluteUrl = resolveUrl(trimmed, base);
      return absoluteUrl || trimmed;
    }
    return srcset;
  }

  return entries.join(', ');
}
