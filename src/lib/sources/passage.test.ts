// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { articleKey, findPassage, sameArticle } from './passage';

function root(html: string): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
}

describe('sameArticle', () => {
  it('ignores www, trailing slashes, hashes and utm tracking', () => {
    expect(sameArticle('https://www.example.com/a/b/?utm_source=x#top', 'http://example.com/a/b')).toBe(true);
    expect(sameArticle('https://example.com/a?id=2&p=1', 'https://example.com/a?p=1&id=2')).toBe(true);
  });

  it('keeps paths and real query params apart', () => {
    expect(sameArticle('https://example.com/a', 'https://example.com/b')).toBe(false);
    expect(sameArticle('https://example.com/a?id=1', 'https://example.com/a?id=2')).toBe(false);
  });

  it('never matches missing or non-web URLs', () => {
    expect(sameArticle(undefined, undefined)).toBe(false);
    expect(articleKey('javascript:alert(1)')).toBeNull();
    expect(articleKey('not a url')).toBeNull();
  });
});

describe('findPassage', () => {
  it('finds a passage across elements, ignoring spacing, case and quote style', () => {
    const r = root('<p>Intro.</p><p>The <em>quick</em>   brown\n fox’s den</p><p>Outro</p>');
    const range = findPassage(r, 'the quick brown fox\'s den');
    expect(range!.toString().replace(/\s+/g, ' ')).toBe('The quick brown fox’s den');
  });

  it('matches across paragraph boundaries with no whitespace between them', () => {
    const range = findPassage(root('<p>first part</p><p>second part</p>'), 'part second');
    expect(range).not.toBeNull();
  });

  it('falls back to the opening words when the page changed', () => {
    const r = root('<p>One two three four five six seven eight nine ten, then something new.</p>');
    const range = findPassage(r, 'One two three four five six seven eight and the old ending');
    expect(range?.toString()).toBe('One two three four five six seven eight');
  });

  it('returns null when the passage is not there', () => {
    expect(findPassage(root('<p>hello world</p>'), 'goodbye')).toBeNull();
    expect(findPassage(root('<p>hello world</p>'), '   ')).toBeNull();
  });
});
