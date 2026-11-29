/**
 * Tidying a save's metadata as it's written, whichever way it arrives: a
 * read-later import (routes/saved-import.ts), a save from the reader
 * (routes/saved.ts), or a background extraction (services/saved-content.ts).
 *
 * Each source gets something wrong in its own way. Exports keep the newsletter
 * tracking on a link, and Readwise names a page it couldn't title "Unnamed
 * Document". Feeds put anything in a summary, up to the whole post as HTML. An
 * extractor takes the domain from the page's canonical link, which for a paper
 * can be dx.doi.org. These fix what they can without fetching anything.
 */

import { publicExcerpt } from './html-text';

/**
 * Query parameters that only ever say how a reader arrived: removed from an
 * imported link, so the save is the article's own address. Narrower than
 * url-normalize.ts's TRACKING_PARAMS, which also drops names like `ref` and
 * `source` for matching: a stored link has to keep working, and some sites use
 * those to pick the page. A gift link's token (`view_token`,
 * `unlocked_article_code`) stays, since it's what lets the reader in.
 */
const TRACKING_PARAM =
  /^(utm_[a-z0-9_]+|mc_cid|mc_eid|_bhlid|fbclid|gclid|dclid|msclkid|igshid|_hsenc|_hsmi|mkt_tok|vero_id|oly_anon_id|oly_enc_id|ck_subscriber_id)$/i;

/**
 * `url` without its tracking parameters. The rest of the query is kept byte for
 * byte, in its order: re-serializing it would re-encode what the site wrote.
 */
export function withoutTrackingParams(url: URL): URL {
  if (url.search.length <= 1) return url;
  const pairs = url.search.slice(1).split('&');
  const kept = pairs.filter((pair) => {
    // An empty pair (`?&a=1`) goes; one joined to another by `;` is left whole.
    if (!pair) return false;
    if (pair.includes(';')) return true;
    const name = pair.split('=', 1)[0];
    let decoded = name;
    try {
      decoded = decodeURIComponent(name.replace(/\+/g, ' '));
    } catch {
      // Malformed escapes: match on the name as written.
    }
    return !TRACKING_PARAM.test(decoded);
  });
  if (kept.length === pairs.filter(Boolean).length) return url;
  const clean = new URL(url.href);
  // A query emptied of everything leaves no bare "?".
  clean.search = kept.length ? `?${kept.join('&')}` : '';
  return clean;
}

// Links that only pass through on the way to the page: shorteners, and the
// click tracking newsletters wrap every link in. Mirrors the frontend's
// utils/followSource.ts, which keeps them out of "sites you read".
const PASS_THROUGH_HOSTS = new Set([
  't.co',
  'bit.ly',
  'buff.ly',
  'ow.ly',
  'lnkd.in',
  'tinyurl.com',
  'goo.gl',
  'trib.al',
  'dlvr.it',
  'ift.tt',
  'flip.it',
  'hubs.ly',
  'amzn.to',
  'eepurl.com',
  'feedproxy.google.com',
]);
// Hosts whose every subdomain is a mail provider's click tracking.
const TRACKING_SUFFIXES = [
  'mail.beehiiv.com',
  'awstrack.me',
  'sendgrid.net',
  'mailgun.org',
  'hubspotlinks.com',
  'convertkit-mail.com',
  'convertkit-mail2.com',
  'kit-mail.com',
  'mcsv.net',
  'exacttarget.com',
  'exct.net',
  'rs6.net',
];
// Campaign Monitor's tracking hosts: <sender>.createsend1.com and so on.
const CREATESEND = /(^|\.)createsend\d*\.com$/;
// The first label of a sender's own tracking subdomain. Plain names (link.,
// e., t.) are also real sites' (link.springer.com), so a three-label host needs
// an unmistakable one (click.example.com); the looser ones count only deeper
// down (elink835.www.garbageday.email, email.mg1.substack.com).
const TRACKING_LABEL_STRICT = /^(?:clicks?\d*|elink\d*|email\d*|trk|track(?:ing)?|ablink)$/;
const TRACKING_LABEL_LOOSE =
  /^(?:e?links?\d*|clicks?\d*|email\d*|e\d*|em\d*|t|trk|track(?:ing)?|url\d+|r|lnk|ablink|mg\d*)$/;
// Hosts that give each writer a subdomain (tracking.substack.com is a
// newsletter, track.github.io a blog): a three-label name there is someone's.
const PLATFORM_SUFFIXES = [
  'substack.com',
  'github.io',
  'wordpress.com',
  'blogspot.com',
  'tumblr.com',
  'ghost.io',
  'medium.com',
  'bearblog.dev',
  'micro.blog',
  'netlify.app',
  'pages.dev',
  'vercel.app',
];
// Second-level labels of country suffixes (mg.co.za): a three-label host under
// one is a site's bare name.
const COUNTRY_SLD = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'edu', 'or', 'ne', 'go']);
// Click-tracking paths, whatever the host: SendGrid and beehiiv's /ss/c/, SES's
// /CL0/, /ls/click, /wf/click, Mailchimp's /track/click.
const TRACKING_PATH = /^\/(?:ss\/c|cl0|ls\/click|wf\/click|track\/click)(?:\/|$)/i;

/**
 * A link that redirects to the page rather than being it: a newsletter's click
 * tracking (beehiiv and SendGrid's /ss/c/<token> on the sender's own tracking
 * host, link.mail.beehiiv.com or elink123.www.garbageday.email; Substack's
 * substack.com/redirect/… and app links; Mailchimp's list-manage.com), or a
 * shortener (bit.ly, t.co). Where its redirects end is the article.
 */
export function isClickTrackingUrl(value: string | URL | null | undefined): boolean {
  if (!value) return false;
  let url: URL;
  try {
    url = typeof value === 'string' ? new URL(value) : value;
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname;
  if (TRACKING_PATH.test(path)) return true;
  if (host === 'substack.com' || host.endsWith('.substack.com')) {
    // open.substack.com/pub/<name>/p/<post> is a share link to the post.
    if (host === 'open.substack.com') return true;
    if (/^\/(?:redirect|app-link)\//.test(path)) return true;
  }
  if (PASS_THROUGH_HOSTS.has(host) || CREATESEND.test(host)) return true;
  if (TRACKING_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return true;
  const labels = host.split('.');
  // Under a country suffix (example.co.uk) a label more is still the site's.
  const depth = COUNTRY_SLD.has(labels[labels.length - 2]) ? labels.length - 1 : labels.length;
  if (depth >= 4 && TRACKING_LABEL_LOOSE.test(labels[0])) return true;
  return (
    labels.length === 3 &&
    !COUNTRY_SLD.has(labels[1]) &&
    !PLATFORM_SUFFIXES.includes(labels.slice(1).join('.')) &&
    TRACKING_LABEL_STRICT.test(labels[0])
  );
}

// Google's own hosts, by country: google.com, google.co.uk, google.de.
const GOOGLE = /^google\.(?:com|com?\.[a-z]{2}|[a-z]{2})$/;

// Link wrappers that carry their target in a query parameter: a mail client's
// (Gmail's google.com/url?q=, Outlook's safelinks) or a site's exit link. They
// answer with a page of their own, not a redirect, so they're unwrapped without
// fetching anything.
function wrappedTarget(url: URL): string | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const q = url.searchParams;
  if (GOOGLE.test(host) && url.pathname === '/url') return q.get('q') || q.get('url');
  if (host.endsWith('.safelinks.protection.outlook.com')) return q.get('url');
  if (host === 'l.facebook.com' || host === 'lm.facebook.com' || host === 'l.instagram.com') {
    return q.get('u');
  }
  if (host === 'out.reddit.com') return q.get('url');
  return null;
}

/**
 * `value` with any link wrappers taken off (a Gmail or Outlook link around a
 * link), else as it came. Only an http(s) target counts.
 */
export function unwrapLink(value: string): string {
  let current = value;
  // A forwarded email can wrap a wrapped link; a few layers is plenty.
  for (let i = 0; i < 3; i++) {
    let url: URL;
    try {
      url = new URL(current);
    } catch {
      return current;
    }
    const target = wrappedTarget(url);
    if (!target) return current;
    try {
      const inner = new URL(target);
      if (inner.protocol !== 'http:' && inner.protocol !== 'https:') return current;
      current = inner.href;
    } catch {
      return current;
    }
  }
  return current;
}

/** The domain a save is labelled with: its own URL's host, without `www.`. */
export function domainOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

// Hosts an extractor reports when it took a paper's domain from its DOI link.
const DOI_HOSTS = new Set(['doi.org', 'dx.doi.org']);

/**
 * The domain to label a save with: the one its extraction reported, unless
 * that's missing or a DOI resolver (dx.doi.org for a journal article), when
 * it's the save's own host. A click-tracking link's host is no better than
 * nothing, so it never stands in.
 */
export function saveDomain(url: string | null | undefined, reported: unknown): string | null {
  const claimed = typeof reported === 'string' && reported.trim() ? reported.trim() : null;
  if (claimed && !DOI_HOSTS.has(claimed.toLowerCase().replace(/^www\./, ''))) return claimed;
  if (url && !isClickTrackingUrl(url)) return domainOf(url) ?? claimed;
  return claimed;
}

// Titles an app gives a page it couldn't name. Better none, so the next
// extraction fills in the page's own.
const PLACEHOLDER_TITLES = new Set(['unnamed document', 'untitled', 'untitled document']);

/** `title`, or null when it's a placeholder rather than the page's name. */
export function realTitle(title: string | null | undefined): string | null {
  const trimmed = title?.trim();
  if (!trimmed) return null;
  return PLACEHOLDER_TITLES.has(trimmed.toLowerCase()) ? null : trimmed;
}

/**
 * How long a save's description may run: a few lines on a card. The article
 * itself is the body; a description is only what sums it up.
 */
export const SAVE_DESCRIPTION_CHARS = 500;

/**
 * A save's description, as plain text short enough for a card. Only when the
 * save has a body of its own: one without shows its description in the
 * reader in place of the article (frontend displayItem.ts), so it's kept as it
 * came. Null when nothing is left.
 */
export function saveDescription(
  description: string | null | undefined,
  hasBody: boolean
): string | null {
  if (!description) return null;
  if (!hasBody) return description;
  return publicExcerpt(description, SAVE_DESCRIPTION_CHARS) || null;
}
