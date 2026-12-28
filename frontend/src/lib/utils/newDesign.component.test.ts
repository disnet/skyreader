import { describe, expect, it } from 'vitest';
import { placeFor } from './newDesign';

const at = (path: string) => placeFor(new URL(path, 'https://skyreader.app'));

describe('placeFor', () => {
  it('names the place of each page in the bar', () => {
    expect(at('/home')).toBe('home');
    expect(at('/feeds?feed=3')).toBe('feeds');
    expect(at('/saved')).toBe('queue');
    expect(at('/shelf?collection=abc')).toBe('shelf');
    expect(at('/highlights/review')).toBe('highlights');
  });

  it('files a channel of saves under Feeds, where channels are listed', () => {
    expect(at('/saved?view=abc')).toBe('feeds');
  });

  it('has no place for the rest', () => {
    expect(at('/settings')).toBeNull();
    expect(at('/rooms')).toBeNull();
  });
});
