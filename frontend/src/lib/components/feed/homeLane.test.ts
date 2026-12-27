import { describe, it, expect } from 'vitest';
import { laneOpening } from './homeLane';

describe('laneOpening', () => {
  it('is the description as plain text, cut short', () => {
    expect(laneOpening('<p>I wish to\n speak &amp; listen</p>', 'Walking')).toBe(
      'I wish to speak & listen'
    );
    expect(laneOpening('word '.repeat(200), 'Walking')).toHaveLength(160);
  });

  it('drops encoded markup, and keeps a bare less-than', () => {
    expect(laneOpening('&lt;p&gt;Hello &lt;b&gt;world&lt;/b&gt;', 'T')).toBe('Hello world');
    expect(laneOpening('if a < b and c > d then', 'T')).toBe('if a < b and c > d then');
  });

  it('is nothing without words of its own', () => {
    expect(laneOpening(null, 'Walking')).toBeUndefined();
    expect(laneOpening(' <br> ', 'Walking')).toBeUndefined();
    expect(laneOpening('Walking.', 'Walking')).toBeUndefined();
  });

  it('reads scripts other than Latin', () => {
    expect(laneOpening('春はあけぼの', '枕草子')).toBe('春はあけぼの');
  });
});
