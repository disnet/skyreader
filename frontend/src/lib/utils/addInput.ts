/**
 * What's typed or pasted into the Add dialog's one field, or into Find: a page to
 * read, somewhere to follow, or only words. It goes by the address alone, so a
 * wrong guess is possible, and both of the first two can be saved or followed.
 */
export type AddInput =
  | { kind: 'empty' }
  | { kind: 'words' }
  /** One page. */
  | { kind: 'link'; url: string; host: string }
  /** A whole site, a channel or a feed. */
  | { kind: 'site'; url: string; host: string }
  /** An account, by handle or DID. */
  | { kind: 'person'; id: string };

const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
const FEED_PATH = /(?:\/(?:feed|rss|atom)\/?|\/feed\.json|\.(?:rss|atom|rdf|xml))$/i;
const YOUTUBE_CHANNEL = /^\/(?:@|channel\/|c\/|user\/|playlist$)/;
const PROFILE = /^\/profile\/([^/]+)\/?$/;

function isFollowable(url: URL, host: string): boolean {
  if (url.pathname === '/' && !url.search) return true;
  if (FEED_PATH.test(url.pathname) || /^(?:feeds?|rss)\./.test(host)) return true;
  if (host === 'youtube.com' || host === 'm.youtube.com') return YOUTUBE_CHANNEL.test(url.pathname);
  // A writer's own page: medium.com/@ada, mastodon.social/@ada.
  return /^\/@[^/]+\/?$/.test(url.pathname);
}

export function parseAddInput(raw: string): AddInput {
  const text = raw.trim();
  if (!text) return { kind: 'empty' };

  if (text.startsWith('@')) {
    const id = text.slice(1);
    return DOMAIN.test(id) ? { kind: 'person', id } : { kind: 'words' };
  }

  // What an app shares can have words around the address.
  let address = text.match(/https?:\/\/\S+/i)?.[0];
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
  if (profile) return { kind: 'person', id: profile[1] };
  return { kind: isFollowable(url, host) ? 'site' : 'link', url: address, host };
}
