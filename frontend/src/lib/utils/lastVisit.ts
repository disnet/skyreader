// "New since your last visit" for Feeds, the quiet stand-in for unread counts.
// A visit is a stretch of looking at Feeds; one that starts after a gap of
// VISIT_GAP_MS keeps the moment the last one ended as its marker, so the list
// can draw a line where that was. Pure, so the rule is testable without the page.

import type { RiverItem } from '$lib/stores/feedView.svelte';
import { savedAtMs } from '$lib/utils/savedPile';

/** Time away from Feeds after which coming back counts as a new visit. */
export const VISIT_GAP_MS = 30 * 60 * 1000;

/** How long without input before a visible Feeds tab stops counting as being looked at. */
export const IDLE_MS = 5 * 60 * 1000;

/**
 * How late a post can reach this device and still count as new: the crawler can
 * pick a post up after its date, but a feed's back catalogue (a source added on
 * another device) arrives with old dates and isn't news.
 */
export const LATE_ARRIVAL_MS = 24 * 60 * 60 * 1000;

export interface VisitState {
  /** When the previous visit ended: the line in the list. Null before a second visit. */
  marker: number | null;
  /** The last moment Feeds was looked at. Null before the first visit. */
  lastSeen: number | null;
}

export const NO_VISITS: VisitState = { marker: null, lastSeen: null };

export function parseVisitState(value: unknown): VisitState {
  if (!value || typeof value !== 'object') return NO_VISITS;
  const v = value as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  return { marker: num(v.marker), lastSeen: num(v.lastSeen) };
}

/** The fresher of two copies (another tab may have written since this one read). */
export function fresherVisit(a: VisitState, b: VisitState): VisitState {
  return (b.lastSeen ?? -Infinity) > (a.lastSeen ?? -Infinity) ? b : a;
}

/**
 * Whether a URL is Feeds itself (everything, no source, channel or filter picked),
 * the only place a visit is counted and the line drawn. An open reader (`read`)
 * still counts: the list is underneath.
 */
export function isFeedsHome(url: URL): boolean {
  if (url.pathname !== '/feeds') return false;
  for (const key of url.searchParams.keys()) if (key !== 'read') return false;
  return true;
}

/**
 * Whether a post counts as new since `lastSeen`, for the sidebar's dot: it reached
 * this device since then (`fetchedAt`), and isn't from long before that (a back
 * catalogue) or dated in the future (a feed with a broken clock would light the
 * dot for good).
 */
export function arrivedSince(
  post: { publishedAt: string; fetchedAt?: number },
  lastSeen: number,
  now: number
): boolean {
  const published = new Date(post.publishedAt).getTime();
  if (!Number.isFinite(published) || published > now) return false;
  const arrived = post.fetchedAt ?? published;
  return arrived > lastSeen && published > lastSeen - LATE_ARRIVAL_MS;
}

/**
 * Feeds is being looked at, at `now`. Within a visit only `lastSeen` moves; after
 * a gap the previous visit's end becomes the marker.
 */
export function touchVisit(state: VisitState, now: number): VisitState {
  if (state.lastSeen === null) return { marker: null, lastSeen: now };
  if (now - state.lastSeen > VISIT_GAP_MS) return { marker: state.lastSeen, lastSeen: now };
  return { marker: state.marker, lastSeen: Math.max(state.lastSeen, now) };
}

/** When a row reached the list: a post by its date, a shared link by its first share, a save by when it was saved. */
export function riverItemTime(row: RiverItem): number {
  switch (row.type) {
    case 'article':
    case 'document':
      return new Date(row.item.publishedAt).getTime();
    case 'link':
      return row.item.firstSharedAt;
    case 'saved':
      return savedAtMs(row.item);
  }
}

/**
 * Where the "last visit" line goes in a newest-first list: before the first row
 * from before `marker`. Null when every row is newer or none is (no line is
 * needed), or there's no marker yet.
 */
export function lastVisitLineIndex(times: readonly number[], marker: number | null): number | null {
  if (marker === null) return null;
  const i = times.findIndex((t) => Number.isFinite(t) && t <= marker);
  return i > 0 ? i : null;
}
