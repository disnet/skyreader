/**
 * Working out which atproto record a web link is about, from the link alone,
 * for well-known apps (pages that say so themselves, with at-tags, are read by
 * the unfurl function instead; see links/meta.ts).
 * These are guesses: each candidate is checked against the record's PDS
 * before it's used, and a link that matches none becomes a plain link card.
 */

import { BSKY_POST, BSKY_PROFILE, CALENDAR_EVENT, SKYBOARD_BOARD, TANGLED_DECLARATION, TANGLED_REPO, WHTWND_ENTRY } from '../nsid';
import { atUri, parseAtUri } from './uri';

/**
 * Record browsers and apps whose links carry the record's at:// URI. Elsewhere
 * an at:// address in a link (say, a ?next= parameter) isn't what the page shows.
 */
const EMBEDDING_HOSTS = new Set(['pdsls.dev', 'popfeed.social', 'atp.tools']);

/** Bluesky and clients that copy its paths. */
const BSKY_HOSTS = new Set(['bsky.app', 'staging.bsky.app', 'main.bsky.dev', 'deer.social', 'blacksky.community']);

/**
 * An at:// URI written somewhere inside a URL, as pdsls.dev and Popfeed's
 * review and list pages do, plainly or percent-encoded.
 */
export function embeddedAtUri(url: string): string | null {
  let text = url;
  // Decode a level at a time; give up quietly on malformed escapes.
  for (let i = 0; i < 2 && /at%3A/i.test(text); i++) {
    try {
      text = decodeURIComponent(text);
    } catch {
      break;
    }
  }
  const m = /at:\/\/([^/\s?#&]+)\/([a-zA-Z][a-zA-Z0-9-]*(?:\.[a-zA-Z0-9-]+)+)\/([^/\s?#&]+)/.exec(text);
  if (!m) return null;
  const uri = atUri(m[1], m[2], m[3]);
  return parseAtUri(uri) ? uri : null;
}

/**
 * The records a URL might be, most likely first. The repo may still be a
 * handle. Empty when the URL isn't one of the known shapes.
 */
export function atUriCandidates(input: string): string[] {
  const text = input.trim();
  if (parseAtUri(text)) return [text];
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return [];
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return [];
  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean).map(safeDecode);

  if (BSKY_HOSTS.has(host) && parts[0] === 'profile' && parts.length >= 4) {
    const [, actor, kind, rkey] = parts;
    const collection = { post: BSKY_POST, feed: 'app.bsky.feed.generator', lists: 'app.bsky.graph.list' }[kind];
    if (collection) return [atUri(actor, collection, rkey)];
  }
  if (BSKY_HOSTS.has(host) && parts[0] === 'profile' && parts.length === 2 && isActor(parts[1])) {
    return [atUri(parts[1], BSKY_PROFILE, 'self')];
  }
  if (BSKY_HOSTS.has(host) && parts[0] === 'starter-pack' && parts.length >= 3) {
    return [atUri(parts[1], 'app.bsky.graph.starterpack', parts[2])];
  }

  const embedded = EMBEDDING_HOSTS.has(host) ? embeddedAtUri(text) : null;
  if (embedded) return [embedded];

  // WhiteWind: /{handle}/{rkey}, or /{handle}/entries/{title}?rkey={rkey}.
  if (host === 'whtwnd.com' && parts.length >= 2) {
    const rkey = parts[1] === 'entries' ? url.searchParams.get('rkey') : parts.length === 2 ? parts[1] : null;
    if (rkey && isActor(parts[0])) return [atUri(parts[0], WHTWND_ENTRY, rkey)];
  }

  // Tangled: /{handle}/{repo}, the repo's own page (an issue or file page isn't the repo). Older repos
  // are keyed by name in sh.tangled.repo; newer ones are declarations.
  if ((host === 'tangled.org' || host === 'tangled.sh') && parts.length === 2 && isActor(parts[0].replace(/^@/, ''))) {
    const actor = parts[0].replace(/^@/, '');
    return [atUri(actor, TANGLED_DECLARATION, parts[1]), atUri(actor, TANGLED_REPO, parts[1])];
  }

  // Smoke Signal events: /{handle or did}/{rkey}.
  if (host === 'smokesignal.events' && parts.length === 2 && isActor(parts[0])) {
    return [atUri(parts[0], CALENDAR_EVENT, parts[1])];
  }

  // Skyboard boards: /board/{did}/{rkey}.
  if (host === 'skyboard.dev' && parts[0] === 'board' && parts.length === 3 && isActor(parts[1])) {
    return [atUri(parts[1], SKYBOARD_BOARD, parts[2])];
  }
  return [];
}

/** A handle (has a dot) or a DID: not a site's own page like /about. */
function isActor(s: string): boolean {
  return s.startsWith('did:') || /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(s);
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Someone's Bluesky profile record, from "@alice.bsky.social" or a bare DID.
 * The leading @ is what says a handle is meant rather than the handle's own site.
 */
function profileFor(text: string): string | null {
  const handle = /^@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:[a-z]{2,63}|xn--[a-z0-9-]+))$/i.exec(text)?.[1];
  if (handle) return atUri(handle.toLowerCase(), BSKY_PROFILE, 'self');
  if (/^did:(plc:[a-z2-7]{24}|web:[a-z0-9.%-]+)$/.test(text)) return atUri(text, BSKY_PROFILE, 'self');
  return null;
}

/**
 * What was typed or pasted, as an address to add: an at:// URI, or a web
 * link with its scheme. A bare address ("example.com/page", "www.example.com",
 * "//example.com") is taken to be https, and "@handle" or a DID is that
 * person's Bluesky profile. Null when it isn't an address at all.
 */
export function normalizeLink(input: string): string | null {
  const text = unwrapLink(input);
  if (!text || /\s/.test(text)) return null;
  if (parseAtUri(text)) return text;
  const profile = profileFor(text);
  if (profile) return profile;
  if (text.startsWith('@')) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let u: URL;
  try {
    u = new URL(hasScheme ? text : `https://${text.replace(/^\/\//, '')}`);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname) return null;
  if (!hasScheme) {
    // Guessed: it must read as a public host name (a dot and a real-looking
    // top-level domain), not "e.g." or "3.14", and not an email address.
    if (u.username || u.password) return null;
    const labels = u.hostname.split('.');
    const tld = labels[labels.length - 1];
    if (labels.length < 2 || labels.some((l) => !l) || !/^([a-z]{2,63}|xn--[a-z0-9-]+)$/i.test(tld)) return null;
  }
  return hasScheme ? text : u.href;
}

/** Trimmed, and unwrapped from the <...> that links copied from markdown or mail can come in. */
export function unwrapLink(input: string): string {
  return input.trim().replace(/^<(.*)>$/s, '$1').trim();
}

/**
 * Whether pasted or dropped text is plainly a link or record: an at:// URI or
 * a web address. Unlike the Link box, where whatever's typed is meant as a
 * link, a bare "README.md" or "Node.js" here is more likely prose, so a bare
 * address only counts with "www." or a path, query or port.
 */
export function isLinkLike(input: string): boolean {
  const link = normalizeLink(input);
  if (!link) return false;
  const text = unwrapLink(input);
  if (link === text || link.startsWith('at://')) return true;
  return /^www\./i.test(text) || /[/?#:]/.test(text.replace(/^\/\//, ''));
}
