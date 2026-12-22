/** Bluesky posts, read from the public appview (no scope needed). */

import { listPublicRecordsPage, PUBLIC_APPVIEW, resolveHandle } from '../atproto/identity';
import { atUri, parseAtUri } from '../atproto/uri';
import { STANDARD_DOCUMENT } from '../nsid';

export interface PostSummary {
  uri: string;
  cid: string;
  url: string;
  text: string;
  createdAt?: string;
  author: { did: string; handle: string; displayName?: string; avatar?: string };
  images: { thumb: string; alt: string }[];
  /** `document` is the standard.site article the link is to, when the post names it. */
  external?: { uri: string; title: string; description: string; thumb?: string; document?: string };
  quote?: { uri: string; text: string; handle: string };
  likeCount?: number;
  replyCount?: number;
  repostCount?: number;
}

type PostView = {
  uri: string;
  cid: string;
  author: { did: string; handle: string; displayName?: string; avatar?: string };
  record: { text?: string; createdAt?: string };
  embed?: Record<string, unknown>;
  likeCount?: number;
  replyCount?: number;
  repostCount?: number;
};

async function appview<T>(method: string, params: URLSearchParams): Promise<T> {
  const res = await fetch(`${PUBLIC_APPVIEW}/xrpc/${method}?${params}`);
  if (!res.ok) throw new Error(`${method} failed (HTTP ${res.status})`);
  return (await res.json()) as T;
}

export interface ProfileSummary {
  did: string;
  handle: string;
  displayName?: string;
  description?: string;
  avatar?: string;
  followersCount?: number;
  url: string;
}

/** Someone's Bluesky profile, from the public appview. Actor is a handle or DID. */
export async function getProfile(actor: string): Promise<ProfileSummary> {
  const p = await appview<{
    did: string;
    handle: string;
    displayName?: string;
    description?: string;
    avatar?: string;
    followersCount?: number;
  }>('app.bsky.actor.getProfile', new URLSearchParams({ actor }));
  return {
    did: p.did,
    handle: p.handle,
    displayName: p.displayName?.trim() || undefined,
    description: p.description?.trim() || undefined,
    avatar: p.avatar,
    followersCount: p.followersCount,
    url: `https://bsky.app/profile/${p.handle === 'handle.invalid' ? p.did : p.handle}`,
  };
}

export function postWebUrl(uri: string, handle?: string): string {
  const p = parseAtUri(uri);
  if (!p) return 'https://bsky.app';
  return `https://bsky.app/profile/${handle && handle !== 'handle.invalid' ? handle : p.repo}/post/${p.rkey}`;
}

type ExternalView = { uri: string; title: string; description: string; thumb?: string; associatedRefs?: { uri?: string }[] };

/** A post's link, with the article it is when the post says (`associatedRefs`: the document, and its publication). */
function summarizeExternal(x: ExternalView | undefined): PostSummary['external'] {
  if (!x) return undefined;
  const document = x.associatedRefs?.find((r) => r.uri && parseAtUri(r.uri)?.collection === STANDARD_DOCUMENT)?.uri;
  return { uri: x.uri, title: x.title, description: x.description, thumb: x.thumb, document };
}

export function summarize(view: PostView): PostSummary {
  const embed = view.embed as
    | {
        $type?: string;
        images?: { thumb: string; alt: string }[];
        external?: ExternalView;
        record?: Record<string, unknown>;
        media?: Record<string, unknown>;
      }
    | undefined;
  const media = (embed?.$type === 'app.bsky.embed.recordWithMedia#view' ? embed.media : embed) as typeof embed;
  let quote: PostSummary['quote'];
  const rec = (embed?.$type === 'app.bsky.embed.recordWithMedia#view'
    ? (embed.record as { record?: unknown })?.record
    : embed?.record) as { uri?: string; value?: { text?: string }; author?: { handle: string } } | undefined;
  if (rec?.uri && rec.value && rec.author) quote = { uri: rec.uri, text: rec.value.text ?? '', handle: rec.author.handle };
  return {
    uri: view.uri,
    cid: view.cid,
    url: postWebUrl(view.uri, view.author.handle),
    text: view.record.text ?? '',
    createdAt: view.record.createdAt,
    author: view.author,
    images: media?.images?.map((i) => ({ thumb: i.thumb, alt: i.alt })) ?? [],
    external: summarizeExternal(media?.external),
    quote,
    likeCount: view.likeCount,
    replyCount: view.replyCount,
    repostCount: view.repostCount,
  };
}

/** Your own posts, newest first (replies left out). */
export async function listAuthorPosts(
  actor: string,
  cursor?: string,
): Promise<{ posts: PostSummary[]; cursor?: string }> {
  const params = new URLSearchParams({ actor, limit: '30', filter: 'posts_and_author_threads' });
  if (cursor) params.set('cursor', cursor);
  const body = await appview<{ feed: { post: PostView; reason?: unknown }[]; cursor?: string }>(
    'app.bsky.feed.getAuthorFeed',
    params,
  );
  const posts = body.feed.filter((f) => !f.reason && f.post.author.did === actor).map((f) => summarize(f.post));
  return { posts, cursor: body.cursor };
}

export interface Like {
  /** When you liked it. */
  likedAt: string;
  post: PostSummary;
}

/**
 * Posts you liked, newest like first. Likes are public records in your own
 * repo, so this needs no scope; the posts are then read from the appview.
 * Likes of posts that are gone are left out.
 */
export async function listLikes(did: string, cursor?: string): Promise<{ likes: Like[]; cursor?: string }> {
  const page = await listPublicRecordsPage<{ subject?: { uri?: string }; createdAt?: string }>(did, 'app.bsky.feed.like', cursor);
  const wanted = page.records
    .map((r) => ({ uri: r.value.subject?.uri, likedAt: r.value.createdAt }))
    .filter((l): l is { uri: string; likedAt: string } => !!l.uri && parseAtUri(l.uri)?.collection === 'app.bsky.feed.post' && !!l.likedAt);
  // A post that's gone comes back null and is skipped; a failed request throws, so the cursor doesn't move past it.
  const posts = await Promise.all(wanted.map((l) => getPost(l.uri)));
  const likes = wanted.flatMap((l, i) => (posts[i] ? [{ likedAt: l.likedAt, post: posts[i] }] : []));
  return { likes, cursor: page.cursor };
}

/** Normalize a post URI to its DID form, since canvases should not break when a handle changes. */
export async function canonicalPostUri(uri: string): Promise<string> {
  const p = parseAtUri(uri);
  if (!p) throw new Error('Not a post link');
  const did = await resolveHandle(p.repo);
  return atUri(did, p.collection, p.rkey);
}

// Batched hydration: every uri asked for within one tick goes out as one getPosts (25 max).
let pending = new Map<string, { resolve: (p: PostSummary | null) => void; reject: (e: unknown) => void }[]>();
let scheduled = false;

export function getPost(uri: string): Promise<PostSummary | null> {
  return new Promise((resolve, reject) => {
    const list = pending.get(uri) ?? [];
    list.push({ resolve, reject });
    pending.set(uri, list);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(flush);
    }
  });
}

async function flush() {
  const batch = pending;
  pending = new Map();
  scheduled = false;
  const uris = [...batch.keys()];
  for (let i = 0; i < uris.length; i += 25) {
    const chunk = uris.slice(i, i + 25);
    const params = new URLSearchParams();
    for (const u of chunk) params.append('uris', u);
    try {
      const body = await appview<{ posts: PostView[] }>('app.bsky.feed.getPosts', params);
      const byUri = new Map(body.posts.map((p) => [p.uri, summarize(p)]));
      for (const u of chunk) for (const w of batch.get(u)!) w.resolve(byUri.get(u) ?? null);
    } catch (err) {
      for (const u of chunk) for (const w of batch.get(u)!) w.reject(err);
    }
  }
}
