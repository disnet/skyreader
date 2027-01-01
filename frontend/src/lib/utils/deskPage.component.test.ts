import { describe, expect, it } from 'vitest';
import { PLACE_ATTR, drawHighlights, pageAround, pageCopy, pageFrom as cut } from './deskPage';

const para = (n: number) => `<p>Paragraph ${n}, long enough to be counted as one.</p>`;
const many = (n: number) => Array.from({ length: n }, (_, i) => para(i)).join('');

const bodyOf = (html: string) =>
  new DOMParser().parseFromString(html, 'text/html').body as HTMLElement;
const pageFrom = (html: string, at: number) => cut(bodyOf(html), at);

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

const marked = (html: string) => bodyOf(html).querySelector(`[${PLACE_ATTR}]`)?.textContent;

describe('pageAround', () => {
  it('has as much before the place as after it, and marks the place', () => {
    const { html, fromTop, first } = pageAround(bodyOf(many(500)), 200)!;
    expect(marked(html)).toContain('Paragraph 200,');
    expect(html).toContain('Paragraph 190,');
    expect(html).toContain('Paragraph 210,');
    expect(html).not.toContain('Paragraph 50,');
    expect({ fromTop, first }).toEqual({ fromTop: false, first: 200 });
  });

  it('goes back to the very top, and on to the very end, whatever is there', () => {
    const { html, fromTop } = pageAround(bodyOf(`<hr>${many(9)}<p>Short</p>`), 3)!;
    expect(fromTop).toBe(true);
    expect(html).toMatch(/^<hr>.*<p>Short<\/p>$/s);
  });

  it('is at the first line of a quote left at, as the reader opens it', () => {
    const body = bodyOf(`${para(0)}<blockquote>${para(1)}${para(2)}</blockquote>`);
    const { html, first } = pageAround(body, 1)!;
    expect(first).toBe(2);
    expect(marked(html)).toMatch(/^Paragraph 1,/);
  });

  it('keeps room for an embed', () => {
    const { html } = pageAround(bodyOf(`<iframe src="https://x.test"></iframe>${para(0)}`), 0)!;
    expect(html).not.toContain('iframe');
    expect(html).toContain('16/9');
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

  it('leaves out a note open in the text, and copies a page that shows no paragraph', () => {
    const body = bodyOf(`${para(0)}<aside data-marginalia>A note</aside><hr>${para(1)}`);
    const { html } = pageCopy(body, [...body.querySelectorAll('p')], 1, 1);
    expect(html).not.toContain('A note');
    expect(html).toContain('<hr>');
  });
});

describe('drawHighlights', () => {
  const quote = (id: string, exact: string) => ({
    id,
    selector: { type: 'TextQuoteSelector' as const, exact },
  });

  it('marks each in the text, and says how far down it starts', () => {
    const body = bodyOf(`<p>${'a'.repeat(50)}</p><p>${'b'.repeat(25)}<em>here</em> on</p>`);
    const length = body.textContent!.length;
    const at = drawHighlights(body, [quote('1', 'here on'), quote('2', 'aaa')]);
    expect(at).toEqual([75 / length, 0]);
    const marks = [...body.querySelectorAll<HTMLElement>('mark.highlight')];
    expect(marks.map((m) => [m.textContent, m.dataset.edge])).toEqual([
      ['aaa', undefined],
      ['here', 'start'],
      [' on', 'end'],
    ]);
    // Or the open reader could take one for its own.
    expect(body.querySelector('[data-highlight-id]')).toBeNull();
  });

  it('draws one from an earlier reading as the reader does', () => {
    const body = bodyOf(para(0) + para(1));
    drawHighlights(body, [{ ...quote('1', 'Paragraph 0'), earlier: true }, quote('2', 'graph 1')]);
    const marks = [...body.querySelectorAll<HTMLElement>('mark.highlight')];
    expect(marks.map((m) => m.dataset.reading)).toEqual(['earlier', undefined]);
  });

  it('leaves out one the text no longer has', () => {
    const body = bodyOf(para(0));
    expect(drawHighlights(body, [quote('1', 'gone from here')])).toEqual([]);
  });

  it('does not move the place the page is cut from', () => {
    const body = bodyOf(many(9));
    drawHighlights(body, [quote('1', 'Paragraph 4, long enough')]);
    const page = cut(body, 4)!;
    expect(bodyOf(page).querySelector('p')!.firstElementChild!.textContent).toBe(
      'Paragraph 4, long enough'
    );
  });
});
