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
  const candidates: FollowPick[] = [];
  const offer = (pick: FollowPick) => candidates.push(pick);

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

  // Newest eligible post per source, newest first. One tile per post too: a
  // site followed at two addresses (with and without www, its /atom/entries and
  // /atom/everything) delivers the same post under each subscription, and the
  // lane is keyed by the post. Taken newest first, a post goes to the first
  // subscription in the reader's list, and the other falls back to its next post.
  const order = new Map(subscriptions.map((s, i) => [s.rkey, i]));
  candidates.sort(
    (a, b) => b.at - a.at || (order.get(a.sub.rkey) ?? 0) - (order.get(b.sub.rkey) ?? 0)
  );
  const picks: FollowPick[] = [];
  const pickedSources = new Set<string>();
  const pickedPosts = new Set<string>();
  for (const pick of candidates) {
    if (picks.length >= cap) break;
    if (pickedSources.has(pick.sub.rkey) || pickedPosts.has(pick.key)) continue;
    pickedSources.add(pick.sub.rkey);
    pickedPosts.add(pick.key);
    picks.push(pick);
  }
  return picks;
}
