import { describe, expect, it } from 'vitest';
import type { Highlight, HighlightChange } from '$lib/types';
import { applyHighlightChanges, highlightChanges, mergeHighlightChanges } from './highlightChanges';

const hl = (id: string, more: Partial<Highlight> = {}): Highlight => ({
  id,
  selector: { type: 'TextQuoteSelector', exact: id },
  createdAt: 1,
  ...more,
});
const item = { itemKey: 'guid', itemType: 'article' as const, at: 10 };
const whole = (h: Highlight): HighlightChange => ({ ...item, id: h.id, highlight: h });
const edit = (h: Highlight, ...fields: string[]): HighlightChange => ({ ...whole(h), fields });
const removed = (id: string): HighlightChange => ({ ...item, id, highlight: null });

describe('highlightChanges', () => {
  it('names each highlight added, edited (by field) or removed, and no other', () => {
    const before = [hl('same'), hl('edited', { note: 'x', tags: ['t'] }), hl('gone')];
    const edited = hl('edited', { tags: ['t', 'u'] });
    const after = [hl('same'), edited, hl('new')];
    expect(highlightChanges(before, after, item)).toEqual([
      edit(edited, 'note', 'tags'),
      whole(hl('new')),
      removed('gone'),
    ]);
  });
});

describe('mergeHighlightChanges', () => {
  it('adds up the fields of two edits, with the highlight as it ended up', () => {
    const later = hl('a', { note: 'n', pinnedAt: 3 });
    expect(
      mergeHighlightChanges(edit(hl('a', { note: 'n' }), 'note'), edit(later, 'pinnedAt'))
    ).toEqual(edit(later, 'note', 'pinnedAt'));
  });

  it('stays whole when the highlight hasn’t been sent yet', () => {
    const noted = hl('a', { note: 'n' });
    expect(mergeHighlightChanges(whole(hl('a')), edit(noted, 'note'))).toEqual(whole(noted));
  });

  it('ends removed, or whole again when put back', () => {
    expect(mergeHighlightChanges(whole(hl('a')), removed('a'))).toEqual(removed('a'));
    expect(mergeHighlightChanges(removed('a'), whole(hl('a')))).toEqual(whole(hl('a')));
  });

  it('keeps every other key the item was under', () => {
    const a = { ...edit(hl('a'), 'note'), aliases: ['x'] };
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
      over('guid', server, edit(hl('a', { note: 'n' }), 'note', 'tags'), removed('b'))
    ).toEqual([hl('a', { pinnedAt: 7, note: 'n' })]);
  });

  it('adds one still to be sent under its own key only', () => {
    const change = { ...whole(hl('a')), aliases: ['uri'] };
    expect(over('guid', [], change)).toEqual([hl('a')]);
    expect(over('uri', [], change)).toEqual([]);
    expect(over('another', [], change)).toEqual([]);
  });

  it('doesn’t bring back one removed on another device by an edit here', () => {
    expect(over('guid', [], edit(hl('a', { note: 'n' }), 'note'))).toEqual([]);
  });
});
