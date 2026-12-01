// Home's "New from what you follow" lane: a few recent posts from the sources the
// reader follows, picked rather than listed. One per source (its newest unread
// post from the last week), newest first, so a site that posts ten times a day
// takes one tile like a site that posts once a month. Nothing piles up: a post
// older than the window drops out whether it was read or not. Pure, so the rule
// is testable without the page.

import type { Article, SocialDocument, Subscription } from '$lib/types';
import { isBskySourceSubscription } from '$lib/utils/bskySources';

export const NEW_FROM_FOLLOWS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const NEW_FROM_FOLLOWS_CAP = 6;

export type FollowPick =
  | { type: 'article'; item: Article; key: string; sub: Subscription; at: number }
  | { type: 'document'; item: SocialDocument; key: string; sub: Subscription; at: number };

export interface PickInput {
  articles: readonly Article[];
  documents: readonly SocialDocument[];
  subscriptions: readonly Subscription[];
  isArticleRead: (guid: string) => boolean;
  isDocumentRead: (recordUri: string) => boolean;
  /** Content labels the reader hides. */
  isDocumentShown?: (doc: SocialDocument) => boolean;
  /** Keys opened from the lane this session: kept in place (as read) so a tile doesn't vanish under the reader. */
  keep?: ReadonlySet<string>;
  now: number;
  windowMs?: number;
  cap?: number;
}

function timeOf(value: string | undefined): number {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(t) ? t : NaN;
}

/** Whether a source belongs in the lane: the reader's own Bluesky likes and bookmarks are theirs, not something they follow. */
function followable(sub: Subscription): boolean {
  return !isBskySourceSubscription(sub);
}

export function pickNewFromFollows(input: PickInput): FollowPick[] {
  const {
    articles,
    documents,
    subscriptions,
    isArticleRead,
    isDocumentRead,
    isDocumentShown = () => true,
    keep = new Set<string>(),
    now,
    windowMs = NEW_FROM_FOLLOWS_WINDOW_MS,
    cap = NEW_FROM_FOLLOWS_CAP,
  } = input;
  const since = now - windowMs;
  // Newest eligible post per source, keyed by the subscription's rkey.
  const best = new Map<string, FollowPick>();
  const offer = (pick: FollowPick) => {
    const current = best.get(pick.sub.rkey);
    if (!current || pick.at > current.at) best.set(pick.sub.rkey, pick);
  };

  const subById = new Map<number, Subscription>();
  const docSubs: Subscription[] = [];
  for (const sub of subscriptions) {
    if (!followable(sub)) continue;
    if (sub.sourceType === 'atproto.documents') {
      if (sub.subjectDid) docSubs.push(sub);
    } else if (sub.id != null) {
      subById.set(sub.id, sub);
    }
  }

  for (const article of articles) {
    const sub = subById.get(article.subscriptionId);
    if (!sub) continue;
    const at = timeOf(article.publishedAt);
    // Undated or future-dated posts can't be placed in "this week".
    if (!(at >= since && at <= now)) continue;
    if (isArticleRead(article.guid) && !keep.has(article.guid)) continue;
    offer({ type: 'article', item: article, key: article.guid, sub, at });
  }

  if (docSubs.length > 0) {
    for (const doc of documents) {
      // The subscription it belongs to: the publication's own, else the author's.
      const sub =
        docSubs.find((s) => s.subjectDid === doc.authorDid && s.feedUrl === doc.siteUri) ??
        docSubs.find(
          (s) => s.subjectDid === doc.authorDid && !(s.feedUrl && s.feedUrl.startsWith('at://'))
        );
      if (!sub) continue;
      const at = timeOf(doc.publishedAt);
      if (!(at >= since && at <= now)) continue;
      if (!isDocumentShown(doc)) continue;
      if (isDocumentRead(doc.recordUri) && !keep.has(doc.recordUri)) continue;
      offer({ type: 'document', item: doc, key: doc.recordUri, sub, at });
    }
  }

  // One tile per post: a site followed at two addresses (with and without
  // www, its /atom/entries and /atom/everything) delivers the same post under
  // each subscription, and the lane is keyed by the post.
  const seen = new Set<string>();
  return [...best.values()]
    .sort((a, b) => b.at - a.at)
    .filter((pick) => !seen.has(pick.key) && seen.add(pick.key))
    .slice(0, cap);
}
