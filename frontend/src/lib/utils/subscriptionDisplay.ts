import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import type { Subscription } from '$lib/types';
import { getFaviconUrl } from './favicon';

/**
 * Filter subscriptions by a search term against their title and feed URL.
 * Returns the input array unchanged if the term is empty.
 */
export function filterSubscriptionsBySearch(
  subscriptions: Subscription[],
  search: string
): Subscription[] {
  if (!search) return subscriptions;
  const term = search.toLowerCase();
  return subscriptions.filter(
    (sub) =>
      (sub.customTitle || sub.title).toLowerCase().includes(term) ||
      (sub.feedUrl?.toLowerCase().includes(term) ?? false)
  );
}

/**
 * Resolve the icon URL for a subscription, falling back through customIconUrl,
 * the site favicon, and the app default for atproto sources without a site URL.
 */
export function subscriptionIconUrl(sub: Subscription): string {
  if (sub.customIconUrl) return sub.customIconUrl;
  const isAtProto = sub.sourceType?.startsWith('atproto.') ?? false;
  if (isAtProto) {
    return sub.siteUrl ? getFaviconUrl(sub.siteUrl) : '/icons/icon-192.svg';
  }
  return getFaviconUrl(sub.siteUrl || sub.feedUrl || '');
}

const hostOf = (url: string | undefined) => {
  try {
    return new URL(url ?? '').hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * The followed site a piece is from. A save doesn't say, so it's the one site
 * followed at the save's address, if there's just one.
 */
export function siteOf(item: FeedDisplayItem, subs: Subscription[]): Subscription | undefined {
  if (item.type === 'article') return subs.find((s) => s.id === item.item.subscriptionId);
  if (item.type === 'document') {
    const { siteUri, authorDid } = item.item;
    return (
      subs.find((s) => s.feedUrl === siteUri) ??
      subs.find((s) => s.sourceType === 'atproto.documents' && s.subjectDid === authorDid)
    );
  }
  const host = hostOf(item.item.url);
  const there = host ? subs.filter((s) => hostOf(s.siteUrl || s.feedUrl) === host) : [];
  return there.length === 1 ? there[0] : undefined;
}
