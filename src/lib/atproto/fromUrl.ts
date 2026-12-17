/**
 * Working out which atproto record a web link is about, from the link alone,
 * for well-known apps (pages that say so themselves, with at-tags, are read by
 * the unfurl function instead; see links/meta.ts).
 * These are guesses: each candidate is checked against the record's PDS
 * before it's used, and a link that matches none becomes a plain link card.
 */

import { BSKY_POST, CALENDAR_EVENT, TANGLED_DECLARATION, TANGLED_REPO, WHTWND_ENTRY } from '../nsid';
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

/** Whether text looks like something to add as a link or record: an at:// URI or a web address. */
export function isLinkLike(input: string): boolean {
  const text = input.trim();
  if (!text || /\s/.test(text)) return false;
  if (parseAtUri(text)) return true;
  try {
    const u = new URL(text);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname;
  } catch {
    return false;
  }
}
