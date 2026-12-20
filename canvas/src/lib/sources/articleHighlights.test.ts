import { describe, expect, it } from 'vitest';
import { articleHighlights } from './articleHighlights';

const note = (source: string, exact: string, comment?: string) => ({
  target: { source, selector: { type: 'TextQuoteSelector', exact } },
  ...(comment ? { body: { value: comment } } : {}),
});

describe('articleHighlights', () => {
  it('keeps only highlights on the same article that quote something', () => {
    const got = articleHighlights(
      'https://example.com/post',
      [
        { uri: 'a', note: note('https://www.example.com/post/', 'one') },
        { uri: 'b', note: note('https://example.com/other', 'two') },
        { uri: 'c', note: { target: { source: 'https://example.com/post' } } },
      ],
      [],
    );
    expect(got.map((h) => h.uri)).toEqual(['a']);
  });

  it('folds a Margin copy into the Skyreader highlight of the same passage', () => {
    const got = articleHighlights(
      'https://example.com/post',
      [{ uri: 'sky', note: note('https://example.com/post', 'Same  words') }],
      [
        { uri: 'pub', note: note('https://example.com/post', 'same words', 'a thought') },
        { uri: 'own', note: note('https://example.com/post', 'only on margin') },
      ],
    );
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ uri: 'sky', uris: ['sky', 'pub'], comment: 'a thought', from: 'skyreader' });
    expect(got[1]).toMatchObject({ uri: 'own', from: 'margin' });
  });

  it('has nothing for a save without a URL', () => {
    expect(articleHighlights(undefined, [{ uri: 'a', note: note('https://example.com', 'x') }], [])).toEqual([]);
  });
});
