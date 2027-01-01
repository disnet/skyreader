import { describe, expect, it } from 'vitest';
import { shortcutPage, shortcutSections } from './shortcutList';

const at = (path: string) => new URL(path, 'https://skyreader.app');

describe('shortcutPage', () => {
  it('is the reader over anything, else the page with keys of its own', () => {
    expect(shortcutPage(at('/saved'), true, false)).toBe('reader');
    expect(shortcutPage(at('/saved'), false, false)).toBe('queue');
    expect(shortcutPage(at('/saved?view=x'), false, false)).toBe('queue');
    expect(shortcutPage(at('/feeds'), false, true)).toBe('sites');
    expect(shortcutPage(at('/feeds?feed=3'), false, false)).toBe('feeds');
    expect(shortcutPage(at('/highlights/review'), false, false)).toBe('lookBack');
    expect(shortcutPage(at('/highlights'), false, false)).toBe('highlights');
    expect(shortcutPage(at('/home'), false, false)).toBe('cards');
    expect(shortcutPage(at('/shelf?collection=x'), false, false)).toBe('cards');
    expect(shortcutPage(at('/discover'), false, false)).toBeNull();
  });
});

describe('shortcutSections', () => {
  const titles = (page: Parameters<typeof shortcutSections>[0]) => {
    const { columns, others } = shortcutSections(page, { linkblog: true });
    return [...columns.flat(), ...others].map((s) => s.title);
  };

  it('starts with the page it is on, and has every other section once', () => {
    expect(titles('queue')[0]).toBe('In the Queue');
    expect(titles(null)[0]).toBe('Go to a place');
    expect([...titles('queue')].sort()).toEqual([...titles(null)].sort());
  });

  it('leaves out the linkblog without one', () => {
    const text = JSON.stringify(shortcutSections(null, { linkblog: false }));
    expect(text).not.toMatch(/linkblog/i);
  });
});
