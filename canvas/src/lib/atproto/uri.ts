/** Parsing for the two kinds of record address Canvas handles. */

export interface AtUri {
  repo: string;
  collection: string;
  rkey: string;
}

/** `at://{repo}/{collection}/{rkey}`. The repo may be a DID or a handle. */
export function parseAtUri(uri: string): AtUri | null {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/?#]+)$/.exec(uri);
  if (!m) return null;
  try {
    return { repo: decodeURIComponent(m[1]), collection: m[2], rkey: m[3] };
  } catch {
    // A malformed escape: anyone can write these.
    return null;
  }
}

export function atUri(repo: string, collection: string, rkey: string): string {
  return `at://${repo}/${collection}/${rkey}`;
}

export interface SpaceRecordUri {
  /** The space itself: `at:space/{authority}/{type}/{skey}`. */
  space: string;
  authority: string;
  spaceType: string;
  skey: string;
  repo: string;
  collection: string;
  rkey: string;
}

/** `at:space/{authority}/{type}/{skey}/{repo}/{collection}/{rkey}`, as Skyreader writes it. */
export function parseSpaceRecordUri(uri: string): SpaceRecordUri | null {
  const m = /^at:space\/(did:[^/]+)\/([^/]+)\/([^/]+)\/(did:[^/]+)\/([^/]+)\/([^/?#]+)$/.exec(uri);
  if (!m) return null;
  const [, authority, spaceType, skey, repo, collection, rkey] = m;
  return {
    space: spaceRef(authority, spaceType, skey),
    authority,
    spaceType,
    skey,
    repo,
    collection,
    rkey,
  };
}

export function spaceRef(authority: string, spaceType: string, skey: string): string {
  return `at:space/${authority}/${spaceType}/${skey}`;
}

export function spaceRecordUri(space: string, repo: string, collection: string, rkey: string): string {
  return `${space}/${repo}/${collection}/${rkey}`;
}

/**
 * A pasted Bluesky post link, `https://bsky.app/profile/{actor}/post/{rkey}`,
 * as an at:// URI (the actor may still be a handle), or an at:// URI as is.
 */
export function postUriFromInput(input: string): string | null {
  const text = input.trim();
  const at = parseAtUri(text);
  if (at && at.collection === 'app.bsky.feed.post') return text;
  const m = /^https?:\/\/(?:www\.)?bsky\.app\/profile\/([^/]+)\/post\/([^/?#]+)/.exec(text);
  if (!m) return null;
  return atUri(decodeURIComponent(m[1]), 'app.bsky.feed.post', m[2]);
}
