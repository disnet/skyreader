import { beforeEach, describe, expect, it } from 'vitest';
import { createEndDrag } from './endDrag';
import { highlightOfBlock, markAll, unmark } from './highlightMarks';
import { createSelectionSteps } from './selectionSteps';
import { createSelectorForElement, selectorFromText } from './textSelector';

let article: HTMLElement;

function render(html: string) {
  article = document.createElement('div');
  article.innerHTML = html;
  document.body.replaceChildren(article);
}

const quote = (id: string, exact: string, prefix?: string) => ({
  id,
  selector: { type: 'TextQuoteSelector' as const, exact, prefix },
});

/** Draw them, and say what each one's marks cover. */
function draw(highlights: ReturnType<typeof quote>[]) {
  const all: HTMLElement[] = [];
  const covered: Record<string, string> = {};
  markAll(highlights, article, (h, marks) => {
    all.push(...marks);
    covered[h.id] = marks.map((m) => m.textContent).join('');
  });
  return { all, covered };
}

describe('drawing highlights', () => {
  const html = '<p>One two <em>three</em> four five six.</p><p>Seven eight nine.</p>';
  beforeEach(() => render(html));

  it('draws neighbours, overlaps and quotes across blocks, whatever the order', () => {
    const highlights = [
      quote('mid', 'three four'),
      quote('over', 'two three'),
      quote('touching', ' five'),
      quote('across', 'six.Seven'),
      quote('inside', 'four'),
      quote('whole', 'One two three four five six.'),
    ];
    for (const list of [highlights, highlights.toReversed()]) {
      const { all, covered } = draw(list);
      expect(covered).toEqual(Object.fromEntries(list.map((h) => [h.id, h.selector.exact])));
      unmark(all);
      expect(article.innerHTML).toBe(html);
    }
  });

  it('draws overlaps in the right place when the text repeats', () => {
    const text = 'aaa .a. aaa';
    render('<p>aaa .a<em>. </em>aaa</p>');
    const spans = [
      [6, 9],
      [1, 10],
      [2, 5],
      [3, 10],
      [10, 11],
      [9, 11],
    ];
    const highlights = spans.map(([start, end]) => ({
      id: `${start}-${end}`,
      selector: selectorFromText(text, start, end),
    }));
    const places: string[] = [];
    markAll(highlights, article, (_, marks) => {
      const before = document.createRange();
      before.setStart(article, 0);
      before.setEndBefore(marks[0]);
      const start = before.toString().length;
      places.push(`${start}-${start + marks.map((m) => m.textContent).join('').length}`);
    });
    expect(places).toEqual(highlights.map((h) => h.id));
  });

  it('reports a quote that is not there with no marks', () => {
    expect(draw([quote('gone', 'ten'), quote('here', 'nine')]).covered).toEqual({
      gone: '',
      here: 'nine',
    });
  });
});

describe('the highlight of a paragraph', () => {
  it('is not one on another paragraph that says the same', () => {
    render('<p>Before.</p><p>So it goes.</p><p>Between.</p><p>So it goes.</p>');
    const [, first, , second] = article.querySelectorAll('p');
    const highlight = { id: 'a', selector: createSelectorForElement(second, article) };
    expect(highlightOfBlock(second, article, [highlight])).toBe(highlight);
    expect(highlightOfBlock(first, article, [highlight])).toBeUndefined();
  });

  it('can be taken off when the text around it repeats too', () => {
    render('<p>So.</p>'.repeat(150));
    const block = article.querySelectorAll('p')[70];
    const highlight = { id: 'a', selector: createSelectorForElement(block, article) };
    expect(highlightOfBlock(block, article, [highlight])).toBe(highlight);
  });

  it('is found once drawn, and is not one on part of it', () => {
    render('<p>So it <em>goes</em>.</p>');
    const p = article.querySelector('p')!;
    const whole = quote('whole', 'So it goes.');
    const part = quote('part', 'So it');
    draw([whole, part]);
    expect(highlightOfBlock(p, article, [part, whole])).toBe(whole);
    expect(highlightOfBlock(p, article, [part])).toBeUndefined();
  });
});

describe('moving an end by the arrow keys', () => {
  beforeEach(() => render('<p>ab <em>cd</em> ef</p>'));
  const drag = (exact: string, side: 'start' | 'end') =>
    createEndDrag(draw([quote('a', exact)]).all, side, article)!;

  it('crosses from one text node to the next', () => {
    const end = drag('b cd', 'end');
    end.step(1);
    end.step(1);
    expect(end.range.toString()).toBe('b cd e');
    const start = drag('d e', 'start');
    start.step(-1);
    start.step(-1);
    expect(start.range.toString()).toBe(' cd e');
  });

  it('stops at the end that stays, and at the edge of the article', () => {
    const end = drag('cd', 'end');
    for (let i = 0; i < 5; i++) end.step(-1);
    expect(end.range.toString()).toBe('c');
    for (let i = 0; i < 9; i++) end.step(1);
    expect(end.range.toString()).toBe('cd ef');
  });

  it('steps over a note unfolded in the article', () => {
    render('<p>ab</p><aside data-marginalia>my note</aside><p>cd</p>');
    const end = drag('ab', 'end');
    end.step(1);
    expect(end.range.endContainer.textContent).toBe('cd');
  });
});

describe('growing a selection', () => {
  it('steps from what was selected, not from the last step', () => {
    render('<p>One two. Three four. Five six.</p>');
    const text = article.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 9);
    range.setEnd(text, 14);
    const units: string[] = [];
    const steps = createSelectionSteps((unit) => units.push(unit));
    const live = () => window.getSelection()!.getRangeAt(0);

    steps.follow(range);
    steps.grow('paragraph', article);
    expect(live().toString()).toBe('One two. Three four. Five six.');
    // Our own step coming back as a selection change isn't a new selection.
    steps.follow(live());
    steps.grow('sentence', article);
    expect(live().toString()).toBe('Three four.');
    expect(units).toEqual(['word', 'paragraph', 'sentence']);

    range.setStart(text, 0);
    range.setEnd(text, 3);
    steps.follow(range);
    steps.grow('sentence', article);
    expect(live().toString()).toBe('One two.');
  });

  it('refuses a step too long to keep, and leaves the selection', () => {
    render(`<p>word ${'more '.repeat(1200)}</p>`);
    const text = article.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 4);
    window.getSelection()!.removeAllRanges();
    const steps = createSelectionSteps();
    steps.follow(range);
    expect(steps.grow('paragraph', article)).toBe('too-long');
    expect(window.getSelection()!.rangeCount).toBe(0);
  });
});
