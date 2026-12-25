// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { articleHighlights, locateHighlights, type ArticleHighlight } from './articleHighlights';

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

describe('locateHighlights', () => {
  const html = '<p>A phrase that repeats. Then more.</p><p>A phrase that repeats. The one we meant.</p>';
  const h = (selector: Record<string, string>) =>
    ({ uri: 'x', uris: ['x'], passage: selector.exact, comment: '', from: 'skyreader', note: { target: { source: 'https://e.com', selector } } }) as ArticleHighlight;

  it('uses the quote’s context to find the right one of a repeated phrase', () => {
    const root = document.createElement('div');
    root.innerHTML = html;
    const range = locateHighlights(root, [h({ type: 'TextQuoteSelector', exact: 'A phrase that repeats.', prefix: 'Then more.', suffix: ' The one' })])[0]?.range;
    expect(range?.startContainer.parentElement).toBe(root.querySelectorAll('p')[1]);
  });

  it('falls back to the passage alone when the quote isn’t there as stored', () => {
    const root = document.createElement('div');
    root.innerHTML = html;
    const range = locateHighlights(root, [h({ type: 'TextQuoteSelector', exact: 'a  PHRASE that repeats' })])[0]?.range;
    expect(range?.toString()).toBe('A phrase that repeats');
  });
  it('leaves out one that isn’t there, keeping the rest with their own places', () => {
    const root = document.createElement('div');
    root.innerHTML = html;
    const [gone, there] = [h({ type: 'TextQuoteSelector', exact: 'not in the text' }), h({ type: 'TextQuoteSelector', exact: 'The one we meant.' })];
    const found = locateHighlights(root, [gone, there]);
    expect(found.map((f) => [f.h, f.range.toString()])).toEqual([[there, 'The one we meant.']]);
  });
});
