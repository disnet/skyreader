/**
 * What's typed or pasted into the Add dialog's one field, or into Find: a page to
 * read, somewhere to follow, or only words. It goes by the address alone, so a
 * wrong guess is possible, and both of the first two can be saved or followed.
 */
export type AddInput =
  | { kind: 'empty' }
  | { kind: 'words' }
  /** One page. `by`: who posted it, where the site isn't what there is to follow. */
  | { kind: 'link'; url: string; host: string; by?: string }
  /** A whole site, a channel or a feed. */
  | { kind: 'site'; url: string; host: string }
  /** An account, by handle or DID. */
  | { kind: 'person'; id: string };

const DOMAIN = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+)$/iu;
const DID = /^did:(?:plc|web):\S+$/;
const FEED_PATH = /(?:\/(?:feed|rss|atom)\/?|\/feed\.json|\.(?:rss|atom|rdf|xml))$/i;
const YOUTUBE_CHANNEL = /^\/(?:@|channel\/|c\/|user\/|playlist$)/;
const PROFILE = /^\/profile\/([^/]+)(\/post\/[^/]+)?\/?$/;

function isFollowable(url: URL, host: string): boolean {
  if (url.pathname === '/' && !url.search) return true;
  if (FEED_PATH.test(url.pathname) || /^(?:feeds?|rss)\./.test(host)) return true;
  if (host === 'youtube.com' || host === 'm.youtube.com') return YOUTUBE_CHANNEL.test(url.pathname);
  // A writer's own page: medium.com/@ada, mastodon.social/@ada.
  return /^\/@[^/]+\/?$/.test(url.pathname);
}

/** Off the end of an address in a sentence or brackets: they aren't part of it. */
function trimAddress(address: string): string {
  let out = address.replace(/[.,;:!?>"'”’\]]+$/, '');
  while (out.endsWith(')') && out.split(')').length > out.split('(').length) {
    out = out.slice(0, -1).replace(/[.,;:!?>"'”’\]]+$/, '');
  }
  return out;
}

export function parseAddInput(raw: string): AddInput {
  const text = raw.trim();
  if (!text) return { kind: 'empty' };

  if (DID.test(text)) return { kind: 'person', id: text };
  if (text.startsWith('@')) {
    const id = text.slice(1);
    return DOMAIN.test(id) ? { kind: 'person', id } : { kind: 'words' };
  }

  // What an app shares can have words around the address.
  const found = text.match(/https?:\/\/\S+/i)?.[0];
  // On its own it's taken as it is.
  let address = found && (found === text ? found : trimAddress(found));
  if (!address) {
    if (/\s/.test(text) || !DOMAIN.test(text.split(/[/?#:]/)[0])) return { kind: 'words' };
    if (/^[^/?#]+\.bsky\.social$/i.test(text)) return { kind: 'person', id: text };
    address = `https://${text}`;
  }

  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { kind: 'words' };
  }
  const host = url.hostname.replace(/^www\./, '');
  const profile = host === 'bsky.app' && PROFILE.exec(url.pathname.replace(/%3A/gi, ':'));
  if (profile && !profile[2]) return { kind: 'person', id: profile[1] };
  if (profile) return { kind: 'link', url: address, host, by: profile[1] };
  return { kind: isFollowable(url, host) ? 'site' : 'link', url: address, host };
}
