// Canonical paths for the reading surfaces. The app used to live entirely at `/`
// with query params; it now has real routes: /home (landing), /feeds (the river,
// formerly "Everything"), and /saved. Sub-filters (a single feed, a category, a
// channel, the shared view) still ride as query params on whichever base.
import { isSavesChannel } from '$lib/utils/savesChannel';
import { filteredViewsStore } from '$lib/stores/filteredViews.svelte';

export const FEEDS_PATH = '/feeds';
export const SAVED_PATH = '/saved';
/** Everything saved, and its collections; the Queue (`SAVED_PATH`) is what's still to read. */
export const SHELF_PATH = '/shelf';
/** What the reader is done with (ShelfPage's `show`). */
export const DONE_PATH = `${SHELF_PATH}?collection=everything&show=done`;

/** One Shelf collection. */
export function collectionPath(id: string): string {
  return `${SHELF_PATH}?collection=${encodeURIComponent(id)}`;
}

/**
 * One collection, or Everything ('everything'), asking who can see it: as it is, or
 * with Anyone chosen (`as`: what WhoCanSee's `start` takes).
 */
export function whoCanSeePath(id: string, as = ''): string {
  return `${collectionPath(id)}&share=${as}`;
}

/** A collection someone shares, by its at-uri, whether or not this reader reads along. */
export function sharedPath(uri: string): string {
  return `${SHELF_PATH}?shared=${encodeURIComponent(uri)}`;
}

/** Where to find collections to read along with. */
export const READ_ALONG_PATH = `${SHELF_PATH}?collection=read-along`;

/** A single subscription's feed view. */
export function feedPath(id: string | number): string {
  return `${FEEDS_PATH}?feed=${id}`;
}

/** A category group. */
export function categoryPath(name: string): string {
  return `${FEEDS_PATH}?category=${encodeURIComponent(name)}`;
}

/**
 * A channel (FilteredView), routed by its mode: saved channels live under /saved,
 * feed channels under /feeds. Accepts a uuid or a numeric id (the latter is what
 * `create()` returns). Falls back to /feeds when the view can't be resolved yet.
 */
export function channelPath(idOrUuid: string | number): string {
  const view =
    typeof idOrUuid === 'number'
      ? filteredViewsStore.getById(idOrUuid)
      : (filteredViewsStore.getByUuid(idOrUuid) ?? filteredViewsStore.getById(Number(idOrUuid)));
  const base = isSavesChannel(view) ? SAVED_PATH : FEEDS_PATH;
  return `${base}?view=${view?.uuid ?? idOrUuid}`;
}
