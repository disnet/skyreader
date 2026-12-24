import { describe, expect, it } from 'vitest';
import type { Highlight, HighlightChange } from '$lib/types';
import { applyHighlightChanges, highlightChanges, mergeHighlightChanges } from './highlightChanges';

const hl = (id: string, more: Partial<Highlight> = {}): Highlight => ({
  id,
  selector: { type: 'TextQuoteSelector', exact: id },
  createdAt: 1,
  ...more,
});
const item = { itemKey: 'guid', itemType: 'article' as const };
const whole = (h: Highlight, at = 10): HighlightChange => ({ ...item, id: h.id, highlight: h, at });
const edit = (h: Highlight, fields: Record<string, number>): HighlightChange => ({
  ...item,
  id: h.id,
  highlight: h,
  fields,
});
const removed = (id: string, at = 10): HighlightChange => ({ ...item, id, highlight: null, at });

describe('highlightChanges', () => {
  it('names each highlight added, edited (by field) or removed, and no other', () => {
    const before = [hl('same'), hl('edited', { note: 'x', tags: ['t'] }), hl('gone')];
    const edited = hl('edited', { tags: ['t', 'u'] });
    const after = [hl('same'), edited, hl('new')];
    expect(highlightChanges(before, after, item, 10)).toEqual([
      edit(edited, { note: 10, tags: 10 }),
      whole(hl('new')),
      removed('gone'),
    ]);
  });
});

describe('mergeHighlightChanges', () => {
  it('adds up the fields of two edits, with the highlight as it ended up', () => {
    const later = hl('a', { note: 'n', pinnedAt: 3 });
    expect(
      mergeHighlightChanges(
        edit(hl('a', { note: 'n' }), { note: 11 }),
        edit(later, { pinnedAt: 12 })
      )
    ).toEqual(edit(later, { note: 11, pinnedAt: 12 }));
  });

  it('stays an add, saying when each field was set since', () => {
    const added = whole(hl('a', { note: 'n' }));
    expect(mergeHighlightChanges(added, edit(hl('a'), { note: 12 }))).toEqual({
      ...whole(hl('a')),
      fields: { note: 12 },
    });
  });

  it('ends removed, or whole again when put back', () => {
    expect(mergeHighlightChanges(whole(hl('a')), removed('a'))).toEqual(removed('a'));
    expect(mergeHighlightChanges(removed('a'), whole(hl('a')))).toEqual(whole(hl('a')));
  });

  it('keeps every other key the item was under', () => {
    const a = { ...edit(hl('a'), { note: 11 }), aliases: ['x'] };
    expect(mergeHighlightChanges(a, { ...a, aliases: ['y'] }).aliases).toEqual(['x', 'y']);
  });
});

describe('applyHighlightChanges', () => {
  const over = (key: string, server: Highlight[], ...changes: HighlightChange[]) => {
    const byId = new Map(server.map((h) => [h.id, h]));
    applyHighlightChanges(byId, key, changes);
    return [...byId.values()];
  };

  it('lays only what this device changed over the server’s copy', () => {
    const server = [hl('a', { pinnedAt: 7, tags: ['web'] }), hl('b')];
    expect(
      over('guid', server, edit(hl('a', { note: 'n' }), { note: 11, tags: 11 }), removed('b'))
    ).toEqual([hl('a', { pinnedAt: 7, note: 'n' })]);
  });

  it('adds one still to be sent under its own key only', () => {
    const change = { ...whole(hl('a')), aliases: ['uri'] };
    expect(over('guid', [], change)).toEqual([hl('a')]);
    expect(over('uri', [], change)).toEqual([]);
    expect(over('another', [], change)).toEqual([]);
  });

  it('doesn’t bring back one removed on another device by an edit here', () => {
    expect(over('guid', [], edit(hl('a', { note: 'n' }), { note: 11 }))).toEqual([]);
  });

  it('goes by when each was made, not the order they’re given in', () => {
    expect(over('guid', [], removed('a', 20), whole(hl('a'), 10))).toEqual([]);
  });
});
