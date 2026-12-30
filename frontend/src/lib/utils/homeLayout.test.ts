import { describe, expect, it } from 'vitest';
import {
  coerceHomeLayout,
  EMPTY_HOME_LAYOUT,
  type HomeLayout,
  mergeHomeOrder,
  moreSectionsPreview,
  moveHomeSection,
  isSectionVisible,
  orderHomeSections,
  pruneHomeLayout,
  setSectionVisible,
  laneSort,
  setLaneSort,
} from './homeLayout';

describe('orderHomeSections', () => {
  const defaults = ['a', 'b', 'c', 'd'];

  it('uses the built-in order when nothing is saved', () => {
    expect(orderHomeSections(defaults, [])).toEqual(defaults);
  });

  it('follows the saved order', () => {
    expect(orderHomeSections(defaults, ['d', 'c', 'b', 'a'])).toEqual(['d', 'c', 'b', 'a']);
  });

  it('drops saved ids that no longer exist, and duplicates', () => {
    expect(orderHomeSections(['a', 'b'], ['gone', 'b', 'b', 'a'])).toEqual(['b', 'a']);
  });

  it('slots a new section in after its built-in predecessor', () => {
    // 'c' is new; its built-in predecessor 'b' sits first in the saved order.
    expect(orderHomeSections(defaults, ['b', 'd', 'a'])).toEqual(['b', 'c', 'd', 'a']);
  });

  it('puts a new first section at the top', () => {
    expect(orderHomeSections(defaults, ['c', 'b', 'd'])).toEqual(['a', 'c', 'b', 'd']);
  });

  it('keeps consecutive new sections together in built-in order', () => {
    expect(orderHomeSections(['a', 'x', 'y', 'b'], ['b', 'a'])).toEqual(['b', 'a', 'x', 'y']);
  });
});

describe('moveHomeSection', () => {
  it('swaps with a neighbour', () => {
    expect(moveHomeSection(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveHomeSection(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
  });

  it('is a no-op at the ends or for an unknown id', () => {
    const order = ['a', 'b'];
    expect(moveHomeSection(order, 'a', -1)).toBe(order);
    expect(moveHomeSection(order, 'b', 1)).toBe(order);
    expect(moveHomeSection(order, 'z', 1)).toBe(order);
  });
});

describe('coerceHomeLayout', () => {
  it('rejects junk', () => {
    expect(coerceHomeLayout(null)).toEqual(EMPTY_HOME_LAYOUT);
    expect(coerceHomeLayout({ order: 'a', hidden: [1, 'x'], shown: [2, 'y'] })).toEqual({
      order: [],
      hidden: ['x'],
      shown: ['y'],
      collections: 'all',
    });
  });

  it('keeps an arrangement from before `shown` existed as it was', () => {
    expect(coerceHomeLayout({ order: ['random'], hidden: [] })).toEqual({
      order: ['random'],
      hidden: [],
      shown: [],
      legacy: true,
      collections: 'all',
    });
    // Never arranged: the new defaults.
    expect(coerceHomeLayout({ order: [], hidden: [] })).toEqual(EMPTY_HOME_LAYOUT);
  });
});

describe('section visibility', () => {
  const empty = EMPTY_HOME_LAYOUT;

  it('shows what the reader reads and made, and waits on suggestions', () => {
    expect(isSectionVisible(empty, 'continue')).toBe(true);
    expect(isSectionVisible(empty, 'welcome')).toBe(true);
    expect(isSectionVisible(empty, 'random')).toBe(false);
    expect(isSectionVisible(empty, 'magazine')).toBe(false);
  });

  it('adds and hides either kind', () => {
    const added = setSectionVisible(empty, 'random', true);
    expect(added).toEqual({ ...empty, shown: ['random'] });
    expect(isSectionVisible(added, 'random')).toBe(true);
    const hidden = setSectionVisible(added, 'random', false);
    expect(hidden).toEqual({ ...empty, hidden: ['random'] });
    const dismissed = setSectionVisible(empty, 'welcome', false);
    expect(isSectionVisible(dismissed, 'welcome')).toBe(false);
    expect(setSectionVisible(dismissed, 'welcome', true)).toEqual(empty);
  });

  it('shows everything not hidden in a legacy layout', () => {
    const legacy = { ...empty, order: ['recent'], hidden: ['shelf'], legacy: true };
    expect(isSectionVisible(legacy, 'random')).toBe(true);
    expect(isSectionVisible(legacy, 'shelf')).toBe(false);
    // Everyone gets the tour until they dismiss it.
    expect(isSectionVisible(legacy, 'welcome')).toBe(true);
  });
});

describe('collections on Home', () => {
  const pinned = new Set(['collection:pinned']);
  const shows = (layout: HomeLayout, id: string) => isSectionVisible(layout, id, pinned);

  it('has the shared ones by the same rule', () => {
    const along = new Set(['room:at://pinned']);
    expect(isSectionVisible(EMPTY_HOME_LAYOUT, 'room:at://pinned', along)).toBe(true);
    expect(isSectionVisible(EMPTY_HOME_LAYOUT, 'room:at://other', along)).toBe(false);
    const all = { ...EMPTY_HOME_LAYOUT, collections: 'all' as const };
    expect(isSectionVisible(all, 'room:at://other', along)).toBe(true);
  });

  it('has the pinned ones, and any the reader adds', () => {
    expect(shows(EMPTY_HOME_LAYOUT, 'collection:pinned')).toBe(true);
    expect(shows(EMPTY_HOME_LAYOUT, 'collection:other')).toBe(false);
    const added = setSectionVisible(EMPTY_HOME_LAYOUT, 'collection:other', true, pinned);
    expect(shows(added, 'collection:other')).toBe(true);
    const hidden = setSectionVisible(added, 'collection:pinned', false, pinned);
    expect(shows(hidden, 'collection:pinned')).toBe(false);
  });

  it('keeps them all on a Home arranged when they all had lanes', () => {
    for (const stored of [
      { order: ['recent'], hidden: [], shown: [] },
      { order: [], hidden: ['recent'], shown: [] },
      { order: [], hidden: [], shown: ['random'] },
      { order: [], hidden: [], shown: [], sorts: { recent: 'oldest' } },
    ]) {
      expect(shows(coerceHomeLayout(stored), 'collection:other')).toBe(true);
    }
    // Dismissing the tour isn't arranging Home.
    const dismissed = coerceHomeLayout({ order: [], hidden: ['welcome'], shown: [] });
    expect(shows(dismissed, 'collection:other')).toBe(false);
  });

  it('stays as it was once stored, whatever is arranged after', () => {
    const arranged = { ...setSectionVisible(EMPTY_HOME_LAYOUT, 'random', true), order: ['recent'] };
    const again = coerceHomeLayout(JSON.parse(JSON.stringify(arranged)));
    expect(shows(again, 'collection:other')).toBe(false);
  });
});

describe('mergeHomeOrder', () => {
  it('keeps a saved id that is absent right now next to its old neighbour', () => {
    // 'room' isn't loaded; the reader swapped a and b.
    expect(mergeHomeOrder(['a', 'room', 'b'], ['b', 'a'])).toEqual(['b', 'a', 'room']);
  });

  it('takes the new order as-is when everything is present', () => {
    expect(mergeHomeOrder(['a', 'b'], ['b', 'a'])).toEqual(['b', 'a']);
    expect(mergeHomeOrder([], ['b', 'a'])).toEqual(['b', 'a']);
  });
});

describe('pruneHomeLayout', () => {
  const layout: HomeLayout = {
    collections: 'pinned',
    order: ['recent', 'channel:keep', 'room:x', 'channel:gone'],
    hidden: ['channel:gone', 'magazine'],
    shown: ['channel:gone', 'random'],
  };

  it('drops channels that no longer exist and keeps everything else', () => {
    expect(pruneHomeLayout(layout, new Set(['keep']))).toEqual({
      collections: 'pinned',
      order: ['recent', 'channel:keep', 'room:x'],
      hidden: ['magazine'],
      shown: ['random'],
    });
  });

  it('prunes nothing before channels have loaded', () => {
    expect(pruneHomeLayout(layout, new Set())).toBe(layout);
  });

  it('drops deleted collections once collections have loaded', () => {
    const withCollections: HomeLayout = {
      collections: 'pinned',
      order: ['collection:keep', 'channel:keep', 'collection:gone'],
      hidden: ['collection:gone'],
      shown: [],
    };
    expect(pruneHomeLayout(withCollections, new Set(), new Set(['keep']))).toEqual({
      collections: 'pinned',
      order: ['collection:keep', 'channel:keep'],
      hidden: [],
      shown: [],
    });
    expect(pruneHomeLayout(withCollections, new Set(['keep']), new Set())).toEqual(withCollections);
  });
});

describe('moreSectionsPreview', () => {
  it('lists a short list whole', () => {
    expect(moreSectionsPreview(['A', 'B'])).toBe('A, B');
    expect(moreSectionsPreview(['A', 'B', 'C', 'D'])).toBe('A, B, C, D');
  });

  it('names a few and counts the rest of a long list', () => {
    expect(moreSectionsPreview(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, and 2 more');
    expect(moreSectionsPreview(Array.from({ length: 25 }, (_, i) => `L${i}`))).toBe(
      'L0, L1, L2, and 22 more'
    );
  });
});

describe('lane order', () => {
  const sorts = ['own', 'newest'] as const;

  it('is the first until the reader picks one, and ignores one the lane no longer has', () => {
    const empty = coerceHomeLayout(null);
    expect(laneSort(empty, 'collection:a', sorts)).toBe('own');
    const chosen = setLaneSort(empty, 'collection:a', 'newest');
    expect(laneSort(chosen, 'collection:a', sorts)).toBe('newest');
    expect(laneSort(chosen, 'collection:b', sorts)).toBe('own');
    expect(laneSort(setLaneSort(empty, 'recent', 'oldest'), 'recent', sorts)).toBe('own');
  });

  it('survives storage, dropping what it does not know', () => {
    const stored = {
      order: [],
      hidden: [],
      shown: [],
      sorts: { recent: 'shortest', b: 'x', c: 1 },
    };
    expect(coerceHomeLayout(stored).sorts).toEqual({ recent: 'shortest' });
    expect(coerceHomeLayout({ ...stored, sorts: { c: 'toString' } }).sorts).toBeUndefined();
  });

  it('is forgotten with its collection', () => {
    let layout = setLaneSort(coerceHomeLayout(null), 'collection:gone', 'newest');
    layout = setLaneSort(layout, 'collection:kept', 'longest');
    expect(pruneHomeLayout(layout, new Set(), new Set(['kept'])).sorts).toEqual({
      'collection:kept': 'longest',
    });
  });
});
