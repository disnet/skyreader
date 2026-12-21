/**
 * What a web page says about itself: Open Graph and Twitter card tags, the
 * plain <title> and description, its icon, and the atproto record it shows.
 * DOM-free so the same code runs in the Pages Function and in tests, and
 * scanned by hand (no backtracking regexes) so hostile HTML stays linear.
 *
 * The record comes from, in order:
 *   - `<meta name="at:canonical" content="at://…">`, the community at-tags
 *     standard (https://tangled.org/chrisshank.me/at-tags), which Bluesky,
 *     WordPress Atmosphere and others emit;
 *   - `<link rel="site.standard.document" href="at://…">`, standard.site's
 *     verification tag;
 *   - `<link rel="alternate" href="at://…">`, which Bluesky emitted before at-tags.
 * `at:alternate` is deliberately not used: it names records a page merely
 * references (its publication, a comment thread), not the page itself.
 */

export interface LinkMeta {
  /** The page's own address, after redirects (or its og:url / canonical). */
  url: string;
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
  icon?: string;
  /** The record the page says it shows. */
  atUri?: string;
}

const MAX_TEXT = 500;
/** Only this much of a page is looked at; real heads are far smaller. */
const MAX_HEAD = 256 * 1024;

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', sbquo: '‚', bdquo: '„',
  mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•', laquo: '«', raquo: '»',
  copy: '©', reg: '®', trade: '™', times: '×', deg: '°', euro: '€', pound: '£', yen: '¥', cent: '¢',
  eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', iacute: 'í', oacute: 'ó', uacute: 'ú',
  ntilde: 'ñ', ouml: 'ö', uuml: 'ü', auml: 'ä', ccedil: 'ç', szlig: 'ß',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return NAMED[e] ?? NAMED[e.toLowerCase()] ?? all;
  });
}

function clean(s: string | undefined): string | undefined {
  const t = s?.replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1)}…` : t;
}

/** Resolve against the page; only http(s) addresses are kept. */
function absolute(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    const u = new URL(href.trim(), base);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

const AT_URI = /^at:\/\/[^/\s]+\/[a-zA-Z][a-zA-Z0-9.-]*\/[^/\s?#]+$/;

interface Tag {
  name: string;
  attrs: Record<string, string>;
}

const isWs = (c: string) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';

/** Attributes of one tag's inside (after its name), names lowercased, values entity-decoded. */
function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const n = s.length;
  let i = 0;
  while (i < n) {
    while (i < n && (isWs(s[i]) || s[i] === '/')) i++;
    const start = i;
    while (i < n && !isWs(s[i]) && s[i] !== '=' && s[i] !== '/') i++;
    const name = s.slice(start, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }
    while (i < n && isWs(s[i])) i++;
    let value = '';
    if (s[i] === '=') {
      i++;
      while (i < n && isWs(s[i])) i++;
      const q = s[i];
      if (q === '"' || q === "'") {
        const end = s.indexOf(q, i + 1);
        value = s.slice(i + 1, end < 0 ? n : end);
        i = end < 0 ? n : end + 1;
      } else {
        const vs = i;
        while (i < n && !isWs(s[i])) i++;
        value = s.slice(vs, i);
      }
    }
    if (!(name in out)) out[name] = decodeEntities(value);
  }
  return out;
}

const RAW_TEXT = new Set(['script', 'style', 'title', 'noscript', 'template', 'textarea']);

/**
 * The head's tags and its title, read in one pass. Comments, scripts and
 * styles are skipped whole; an unclosed tag or comment, or <body>, ends the scan.
 */
function scanHead(html: string): { tags: Tag[]; title?: string } {
  const lower = html.toLowerCase();
  const tags: Tag[] = [];
  let title: string | undefined;
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    let j = lt + 1;
    while (j < n && /[a-zA-Z0-9]/.test(html[j])) j++;
    const name = lower.slice(lt + 1, j);
    if (!name) {
      i = lt + 1;
      continue;
    }
    // The end of the tag, past any quoted values.
    let k = j;
    let quote = '';
    for (; k < n; k++) {
      const c = html[k];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    if (k >= n || name === 'body') break;
    if (name === 'meta' || name === 'link') tags.push({ name, attrs: parseAttrs(html.slice(j, k)) });
    i = k + 1;
    if (RAW_TEXT.has(name)) {
      const close = lower.indexOf(`</${name}`, i);
      if (close < 0) break;
      if (name === 'title' && title === undefined) title = decodeEntities(html.slice(i, close));
      i = close + 2 + name.length;
    }
  }
  return { tags, title };
}

export function parseMeta(html: string, pageUrl: string): LinkMeta {
  const { tags, title } = scanHead(html.length > MAX_HEAD ? html.slice(0, MAX_HEAD) : html);

  const meta: Record<string, string> = {};
  const atCanonical: string[] = [];
  const links: Record<string, string>[] = [];
  for (const t of tags) {
    if (t.name === 'link') {
      links.push(t.attrs);
      continue;
    }
    const key = (t.attrs.property ?? t.attrs.name ?? t.attrs.itemprop)?.toLowerCase();
    const content = t.attrs.content;
    if (!key || content === undefined) continue;
    if (key === 'at:canonical') atCanonical.push(content.trim());
    else if (!(key in meta)) meta[key] = content;
  }

  const rels = (l: Record<string, string>) => (l.rel ?? '').toLowerCase().split(/\s+/);
  const linkAt = (rel: string) =>
    links
      .filter((l) => rels(l).includes(rel))
      .map((l) => l.href?.trim())
      .find((h): h is string => !!h && AT_URI.test(h));
  const atUri = atCanonical.find((u) => AT_URI.test(u)) ?? linkAt('site.standard.document') ?? linkAt('alternate');

  const canonical = links.find((l) => rels(l).includes('canonical'))?.href;
  const icon =
    links.find((l) => rels(l).includes('apple-touch-icon'))?.href ??
    links.find((l) => rels(l).includes('icon'))?.href ??
    '/favicon.ico';

  const url = absolute(meta['og:url'], pageUrl) ?? absolute(canonical, pageUrl) ?? pageUrl;
  const out: LinkMeta = { url };
  const t = clean(meta['og:title'] ?? meta['twitter:title'] ?? title);
  if (t) out.title = t;
  const d = clean(meta['og:description'] ?? meta['twitter:description'] ?? meta['description']);
  if (d) out.description = d;
  const image = absolute(
    meta['og:image:secure_url'] ?? meta['og:image'] ?? meta['og:image:url'] ?? meta['twitter:image'] ?? meta['twitter:image:src'],
    pageUrl,
  );
  if (image) out.image = image;
  const site = clean(meta['og:site_name'] ?? meta['application-name']);
  if (site) out.siteName = site;
  const ic = absolute(icon, pageUrl);
  if (ic) out.icon = ic;
  if (atUri) out.atUri = atUri;
  return out;
}

/** A page's host without `www.`; undefined for anything that isn't an address. */
export function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/** The host to show for a link, without www. */
export function displayHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
