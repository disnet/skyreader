// The reader's arrangement of the Home view: which sections show and in what
// order. Sections are addressed by stable ids — fixed ones for the built-in
// lanes, `room:<at-uri>` / `collection:<id>` / `channel:<uuid>` for the
// lanes of collections they read along with, their own, and channels — so a layout survives those
// coming and going. Pure, so the merge rule is testable without the page.

import type { IconName } from '$lib/components/Icon.svelte';
import { LANE_SORT_LABEL, type LaneSort } from './laneSort';

export interface HomeLayout {
  /** Section ids in the reader's chosen order. May name sections that no longer exist. */
  order: string[];
  /** Section ids the reader has hidden. */
  hidden: string[];
  /**
   * Section ids the reader added to Home that are off by default (see
   * isSectionOnByDefault). Hidden wins over shown.
   */
  shown: string[];
  /**
   * A layout arranged before sections could be off by default: everything not
   * hidden shows, as it did when the reader arranged it.
   */
  legacy?: boolean;
  /**
   * Which collections have a lane without being added: the pinned ones, or all of them
   * for a Home arranged when they all did.
   */
  collections: 'pinned' | 'all';
  /** Lanes the reader put in another order than their own, by section id. */
  sorts?: Record<string, LaneSort>;
}

/** One row in the Customize Home dialog. */
export interface HomeSectionOption {
  id: string;
  label: string;
  icon: IconName;
  /** Quiet qualifier after the label, e.g. "Channel". */
  kind?: string;
}

export const EMPTY_HOME_LAYOUT: HomeLayout = {
  order: [],
  hidden: [],
  shown: [],
  collections: 'pinned',
};

export const HOME_SECTION = {
  welcome: 'welcome',
  highlights: 'highlights',
  magazine: 'magazine',
  backAgain: 'backAgain',
  continue: 'continue',
  connections: 'connections',
  watching: 'watching',
  follows: 'follows',
  random: 'random',
  recent: 'recent',
  followed: 'followed',
  shelf: 'shelf',
} as const;

const COLLECTION = 'collection:';
const SHARED = 'room:';
const NONE: ReadonlySet<string> = new Set();

/**
 * Skyreader's own suggestions wait under Home's "Show more" until the reader
 * adds them; everything else shows by default: the welcome tour, what they're
 * reading, the timely lanes (which appear only when something is due), and
 * whatever they made or joined (pinned collections, channels).
 */
const OFF_BY_DEFAULT: ReadonlySet<string> = new Set([
  HOME_SECTION.magazine,
  HOME_SECTION.follows,
  HOME_SECTION.random,
  HOME_SECTION.shelf,
]);

function isSectionOnByDefault(
  layout: HomeLayout,
  id: string,
  pinned: ReadonlySet<string>
): boolean {
  if (id.startsWith(COLLECTION) || id.startsWith(SHARED))
    return layout.collections === 'all' || pinned.has(id);
  return !OFF_BY_DEFAULT.has(id);
}

/** Whether a section shows on Home under this layout. `pinned` are the pinned collections' ids. */
export function isSectionVisible(
  layout: HomeLayout,
  id: string,
  pinned: ReadonlySet<string> = NONE
): boolean {
  if (layout.hidden.includes(id)) return false;
  return (
    layout.legacy === true || isSectionOnByDefault(layout, id, pinned) || layout.shown.includes(id)
  );
}

/** The layout with `id` shown (true) or hidden (false). */
export function setSectionVisible(
  layout: HomeLayout,
  id: string,
  visible: boolean,
  pinned: ReadonlySet<string> = NONE
): HomeLayout {
  const hidden = layout.hidden.filter((h) => h !== id);
  const shown = layout.shown.filter((s) => s !== id);
  if (visible) {
    if (!isSectionVisible({ ...layout, hidden, shown }, id, pinned)) shown.push(id);
  } else {
    hidden.push(id);
  }
  return { ...layout, hidden, shown };
}

/** The order a lane is in: the reader's, if it's one the lane has, else its first. */
export function laneSort(layout: HomeLayout, id: string, sorts: readonly LaneSort[]): LaneSort {
  const chosen = layout.sorts?.[id];
  return chosen && sorts.includes(chosen) ? chosen : sorts[0];
}

export function setLaneSort(layout: HomeLayout, id: string, sort: LaneSort): HomeLayout {
  return { ...layout, sorts: { ...layout.sorts, [id]: sort } };
}

export function roomSectionId(subject: string): string {
  return `${SHARED}${subject}`;
}

export function collectionSectionId(id: string): string {
  return `${COLLECTION}${id}`;
}

export function channelSectionId(uuid: string): string {
  return `channel:${uuid}`;
}

/**
 * Forget sections of channels and collections that no longer exist, so deleted
 * ones don't pile up in the saved layout. Both are cached locally and loaded up
 * front, so absence means deleted; rooms load late and are kept (see
 * mergeHomeOrder). An empty set means "not loaded", not "all deleted", and
 * prunes nothing of that kind.
 */
export function pruneHomeLayout(
  layout: HomeLayout,
  channelUuids: Set<string>,
  collectionIds: Set<string> = new Set()
): HomeLayout {
  const gone = (id: string, prefix: string, present: Set<string>) =>
    present.size > 0 && id.startsWith(prefix) && !present.has(id.slice(prefix.length));
  const keep = (id: string) =>
    !gone(id, 'channel:', channelUuids) && !gone(id, 'collection:', collectionIds);
  if (channelUuids.size === 0 && collectionIds.size === 0) return layout;
  return {
    ...layout,
    order: layout.order.filter(keep),
    hidden: layout.hidden.filter(keep),
    shown: layout.shown.filter(keep),
    ...(layout.sorts
      ? { sorts: Object.fromEntries(Object.entries(layout.sorts).filter(([id]) => keep(id))) }
      : {}),
  };
}

/** localStorage is user-editable; only trust a layout made of string lists. */
export function coerceHomeLayout(value: unknown): HomeLayout {
  if (!value || typeof value !== 'object') return EMPTY_HOME_LAYOUT;
  const v = value as Record<string, unknown>;
  const strings = (x: unknown) =>
    Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [];
  const order = strings(v.order);
  const hidden = strings(v.hidden);
  // Written before `shown` existed: a reader who arranged Home keeps every lane
  // they didn't hide. One who never touched it gets the new defaults.
  const legacy = Array.isArray(v.shown) ? v.legacy === true : order.length > 0 || hidden.length > 0;
  const sorts = Object.fromEntries(
    Object.entries(v.sorts && typeof v.sorts === 'object' ? v.sorts : {}).filter(
      (entry): entry is [string, LaneSort] =>
        typeof entry[1] === 'string' && Object.hasOwn(LANE_SORT_LABEL, entry[1])
    )
  );
  const shown = strings(v.shown);
  // Written before only pinned collections had lanes: a reader who arranged Home keeps
  // them all. Dismissing the welcome tour isn't arranging it.
  const arranged =
    legacy ||
    order.length > 0 ||
    shown.length > 0 ||
    hidden.some((id) => id !== HOME_SECTION.welcome) ||
    Object.keys(sorts).length > 0;
  const collections =
    v.collections === 'pinned' || v.collections === 'all'
      ? v.collections
      : arranged
        ? 'all'
        : 'pinned';
  return {
    order,
    hidden,
    shown,
    collections,
    ...(legacy ? { legacy: true } : {}),
    ...(Object.keys(sorts).length > 0 ? { sorts } : {}),
  };
}

/**
 * Order the sections that exist now (`defaults`, in their built-in order) by the
 * reader's saved order. A section the saved order doesn't mention yet — a room
 * joined or channel created since the reader last arranged Home — slots in right
 * after the section that precedes it in the built-in order, so it lands near its
 * kin rather than at the very bottom. Saved ids that no longer exist drop out.
 */
export function orderHomeSections(defaults: string[], saved: string[]): string[] {
  const present = new Set(defaults);
  const out = saved.filter((id, i) => present.has(id) && saved.indexOf(id) === i);
  const placed = new Set(out);
  for (let i = 0; i < defaults.length; i++) {
    const id = defaults[i];
    if (placed.has(id)) continue;
    // Nearest earlier built-in neighbour that's already placed.
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const idx = out.indexOf(defaults[j]);
      if (idx !== -1) {
        at = idx + 1;
        break;
      }
    }
    out.splice(at, 0, id);
    placed.add(id);
  }
  return out;
}

/** Move `id` one step up (-1) or down (+1) within `order`. No-op at the ends. */
export function moveHomeSection(order: string[], id: string, delta: -1 | 1): string[] {
  const i = order.indexOf(id);
  const j = i + delta;
  if (i === -1 || j < 0 || j >= order.length) return order;
  const next = [...order];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/**
 * Fold a newly arranged order of the sections present now back into the saved
 * one. A saved id that isn't present at the moment (a room whose list hasn't
 * loaded yet, say) keeps its place after the same neighbour instead of being
 * forgotten because the reader rearranged Home while it was away.
 */
export function mergeHomeOrder(previous: string[], next: string[]): string[] {
  const known = new Set(previous);
  return orderHomeSections([...previous, ...next.filter((id) => !known.has(id))], next);
}

/**
 * The line under Home's "Show more": a few names and a count, so a reader with
 * dozens of collections still gets one quiet line. Lists everything when only
 * one would be left over, since "and 1 more" says less than the name.
 */
export function moreSectionsPreview(labels: string[], max = 3): string {
  if (labels.length <= max + 1) return labels.join(', ');
  return `${labels.slice(0, max).join(', ')}, and ${labels.length - max} more`;
}
