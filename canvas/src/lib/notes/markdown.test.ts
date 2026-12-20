import { describe, expect, it } from 'vitest';
import { parseNote, serializeNote } from './markdown';

const round = (md: string) => serializeNote(parseNote(md));

describe('note markdown round trip', () => {
  it.each([
    'plain text',
    'line one\nline two',
    '**bold** and *italic* and ~~gone~~ and `code`',
    '# Title\n\nBody',
    '- one\n- two\n  - nested',
    '* star bullets\n* kept',
    '1. first\n2. second',
    '3. starts at three\n4. next',
    '- [ ] todo\n- [x] done',
    '> quoted\n> more',
    '```js\nconst a = 1;\n```',
    '---',
    'see [a site](https://example.com) here',
    'bare https://example.com/a_b_c link',
    'mention [Some card](at://did:plc:abc/app.bsky.feed.post/123) here',
    'note [Other note](#card-abc123) here',
    '| a | b |\n| - | - |\n| 1 | 2 |',
    '![alt](https://example.com/x.png)',
    '[1]: https://example.com',
    'List<T> stays',
    '2\\*3\\*4',
  ])('keeps %j', (md) => {
    expect(round(md)).toBe(md);
  });

  it('escapes what would otherwise turn into Markdown', () => {
    const doc = parseNote('\\- not a list');
    expect(doc.firstChild?.textContent).toBe('- not a list');
    expect(round('\\- not a list')).toBe('\\- not a list');
    expect(round('a\n\\- not a list')).toBe('a\n\\- not a list');
  });

  it('settles URLs ending in markup characters after one edit', () => {
    for (const md of ['https://e.com/x_', 'see https://e.com/a_b_ ok', 'https://e.com/~x~ and a~~b~~c']) {
      const once = round(md);
      expect(round(once)).toBe(once);
    }
  });

  it('keeps unbalanced parentheses inside a link address', () => {
    expect(round('[x](https://e.com/a%29b)')).toBe('[x](https://e.com/a%29b)');
    const doc = parseNote('[x](https://e.com/a\\)b)');
    expect(parseNote(serializeNote(doc)).firstChild?.firstChild?.marks[0]?.attrs.href).toBe('https://e.com/a%29b');
  });

  it('counts a note with no words left as empty', () => {
    expect(serializeNote(parseNote('# '))).toBe('');
    expect(serializeNote(parseNote('-'))).toBe('');
    expect(round('---')).toBe('---');
  });

  it('reads mentions as chips', () => {
    const doc = parseNote('[**Card**](at://did:plc:x/a.b/c)');
    const m = doc.firstChild?.firstChild;
    expect(m?.type.name).toBe('mention');
    expect(m?.attrs).toEqual({ href: 'at://did:plc:x/a.b/c', label: 'Card' });
  });

  it('treats an empty note as one empty paragraph', () => {
    expect(parseNote('').childCount).toBe(1);
    expect(round('')).toBe('');
  });
});
