// jsdom, for DOMParser.
import { describe, it, expect } from 'vitest';
import { markSavedLinks, SAVED_LINK_ATTR } from './savedLinkMarks';

const ARTICLE = 'https://essays.example/how-cities-remember';

function body(html: string) {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

function marked(el: HTMLElement) {
  return [...el.querySelectorAll(`a[${SAVED_LINK_ATTR}]`)].map((a) => a.textContent);
}

describe('markSavedLinks', () => {
  it('marks links to saved pages, matched loosely, and only those', () => {
    const saved = new Set(['https://maps.example/streets', 'https://essays.example/plaques']);
    const el = body(`
      <a href="https://maps.example/streets/?utm_source=x">streets</a>
      <a href="/plaques">plaques</a>
      <a href="https://other.example/">other</a>`);
    markSavedLinks(el, ARTICLE, (u) => {
      const k = u.replace(/\/?\?.*$/, '').replace(/\/$/, '');
      return saved.has(k);
    });
    expect(marked(el)).toEqual(['streets', 'plaques']);
  });

  it('leaves the article itself, footnotes, pictures and non-web links alone', () => {
    const el = body(`
      <a href="${ARTICLE}#fn1">self</a>
      <a href="http://www.essays.example/how-cities-remember">self over http</a>
      <a href="https://x.example/a" data-note-marker>1</a>
      <a href="https://x.example/b"><img src="b.png"></a>
      <a href="https://x.example/card"><div>Card title</div><div>card.example</div></a>
      <a href="mailto:a@b.example">mail</a>
      <a href="https://x.example/c">kept</a>`);
    markSavedLinks(el, ARTICLE, () => true);
    expect(marked(el)).toEqual(['kept']);
  });

  it('unmarks a link once its page is no longer saved, without touching the text', () => {
    const el = body('<p>See <a href="https://x.example/a">this</a>.</p>');
    expect(markSavedLinks(el, ARTICLE, () => true)).toBe(true);
    expect(marked(el)).toEqual(['this']);
    expect(markSavedLinks(el, ARTICLE, () => true)).toBe(false);
    expect(markSavedLinks(el, ARTICLE, () => false)).toBe(true);
    expect(marked(el)).toEqual([]);
    expect(el.textContent).toBe('See this.');
  });
});
