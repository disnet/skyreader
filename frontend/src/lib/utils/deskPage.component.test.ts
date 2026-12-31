import { describe, expect, it } from 'vitest';
import { PLACE_ATTR, pageAt, pageCopy, pageFrom } from './deskPage';

const para = (n: number) => `<p>Paragraph ${n}, long enough to be counted as one.</p>`;
const many = (n: number) => Array.from({ length: n }, (_, i) => para(i)).join('');

describe('pageFrom', () => {
  it('starts at the saved place, counting as the reader does', () => {
    const page = pageFrom(`<p>Too short</p>${many(5)}`, 3)!;
    expect(page).not.toContain('Paragraph 2,');
    expect(page.indexOf('Paragraph 3,')).toBeGreaterThan(-1);
    expect(page).toContain('Paragraph 4,');
  });

  it('starts at the very top when it has not been started', () => {
    expect(pageFrom(`<img src="a.jpg">${many(2)}`, 0)).toMatch(/^<img/);
  });

  it('keeps what lies between paragraphs, and what they are inside', () => {
    const page = pageFrom(
      `<div class="wrap">${para(0)}<blockquote>${para(1)}</blockquote><img src="b.jpg">${para(2)}</div>`,
      2
    )!;
    // Paragraph 1 is the blockquote, 2 the text in it.
    expect(page).toContain('b.jpg');
    expect(page).toContain('Paragraph 2,');
    expect(page).not.toContain('Paragraph 0,');
  });

  it('takes only as much as a page shows', () => {
    expect(pageFrom(many(500), 10)!.length).toBeLessThan(6000);
  });

  it('is null when the place is past the text, which must be another one', () => {
    expect(pageFrom(many(3), 40)).toBeNull();
  });

  it('keeps a list a list, counting on from where it was', () => {
    const items = Array.from(
      { length: 90 },
      (_, n) => `<li>Item ${n} of a long list, in full.</li>`
    );
    const page = pageFrom(`<div><ol>${items.join('')}</ol></div>`, 5)!;
    expect(page).toMatch(/^<div><ol start="6"><li>Item 5 /);
  });

  it('keeps a list’s numbers when the page goes on past it', () => {
    const items = Array.from(
      { length: 8 },
      (_, n) => `<li>Item ${n} of a long list, in full.</li>`
    );
    const page = pageFrom(`<ol start="3">${items.join('')}</ol>${many(3)}`, 5)!;
    expect(page).toMatch(/^<ol start="8"><li>Item 5 /);
    expect(page).toContain('Paragraph 2,');
  });

  it('drops ids and anything live', () => {
    const page = pageFrom(
      `<p id="fn1">A paragraph with an id, long enough.</p><iframe src="https://x.test"></iframe>${para(1)}`,
      0
    )!;
    expect(page).not.toContain('id=');
    expect(page).not.toContain('iframe');
  });

  it('is null when there is no text', () => {
    expect(pageFrom('<img src="a.jpg"><p>Short</p>', 0)).toBeNull();
    expect(pageFrom('', 0)).toBeNull();
  });
});

describe('pageAt', () => {
  it('has as much before the place as after it, and marks the place', () => {
    const { page, fromTop } = pageAt(many(500), 200, true)!;
    expect(page.querySelectorAll(`[${PLACE_ATTR}]`)).toHaveLength(1);
    expect(page.querySelector(`[${PLACE_ATTR}]`)!.textContent).toContain('Paragraph 200,');
    expect(page.textContent).toContain('Paragraph 190,');
    expect(page.textContent).not.toContain('Paragraph 100,');
    expect(fromTop).toBe(false);
  });

  it('says when it goes back to the very top', () => {
    const { page, fromTop } = pageAt(`<img src="a.jpg">${many(9)}`, 3, true)!;
    expect(fromTop).toBe(true);
    expect(page.querySelector('img')).not.toBeNull();
  });
});

describe('pageCopy', () => {
  it('copies what is shown and one more either side, and leaves the page as it was', () => {
    const body = document.createElement('div');
    body.innerHTML = many(9);
    const was = body.innerHTML;
    const { html, fromTop } = pageCopy(body, [...body.children], 4, 5);
    expect(html.match(/Paragraph \d/g)).toEqual([3, 4, 5, 6].map((n) => `Paragraph ${n}`));
    expect(html).toMatch(new RegExp(`<p ${PLACE_ATTR}="">Paragraph 4`));
    expect(fromTop).toBe(false);
    expect(body.innerHTML).toBe(was);
  });
});
