import { describe, expect, it } from 'vitest';
import { sameParagraph } from './readerParagraphs';

describe('sameParagraph', () => {
  it('finds the paragraph where the new text has it', () => {
    expect(sameParagraph(['a', 'b', 'c'], 1, ['new', 'a', 'b', 'c'])).toEqual({ from: 1, to: 2 });
  });

  it('goes by the one before when an excerpt cuts the last one short', () => {
    expect(sameParagraph(['a', 'b', 'c…'], 2, ['a', 'b', 'c in full', 'd'])).toEqual({
      from: 1,
      to: 1,
    });
  });

  it('goes by one after it when nothing before it is there', () => {
    expect(sameParagraph(['x', 'y', 'c'], 0, ['c', 'd'])).toEqual({ from: 2, to: 0 });
  });

  it('goes by a paragraph that reads like no other, else the nearest copy', () => {
    const now = ['new', 'new', 'a', 'more', 'b', 'more'];
    expect(sameParagraph(['a', 'more', 'b', 'more'], 1, now)).toEqual({ from: 0, to: 2 });
    expect(sameParagraph(['more', 'more'], 1, ['more', 'more'])).toEqual({ from: 1, to: 1 });
  });

  it('says so when the texts share nothing', () => {
    expect(sameParagraph(['a'], 0, ['b'])).toBeNull();
    expect(sameParagraph([], 0, ['b'])).toBeNull();
  });
});
