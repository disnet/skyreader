// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  countWithin,
  countWords,
  creaseContent,
  laterEnd,
  rangeBetween,
  readCrease,
} from './readerFold';

function article() {
  const root = document.createElement('div');
  root.innerHTML = `
    <p>One two three <mark id="a">four five</mark>, six seven.</p>
    <h2>Later on</h2>
    <p>Eight <em>nine</em> ten.<iframe src="about:blank"></iframe></p>
    <h2>Last <mark id="b">part</mark></h2>
    <p id="end">Eleven <mark id="c">twelve <mark id="d">thirteen</mark></mark>.</p>`;
  const at = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;
  return { root, at };
}

describe('countWords', () => {
  it('counts words with their apostrophes and hyphens', () => {
    expect(countWords('It’s a well-read, 19th-century book.')).toBe(5);
    expect(countWords(' … ')).toBe(0);
  });
  it('finds words where they aren’t spaced', () => {
    expect(countWords('私は本を読みます。')).toBeGreaterThan(3);
  });
});

describe('creases', () => {
  it('counts the words between two highlights and names the last whole heading', () => {
    const { root, at } = article();
    expect(readCrease(root, rangeBetween(root, null, at('a')))).toMatchObject({
      words: 3,
      heading: '',
    });
    expect(readCrease(root, rangeBetween(root, at('a'), at('b')))).toEqual({
      words: 8,
      heading: 'Later on',
      pictures: 0,
    });
  });

  it('is empty where highlights touch or overlap', () => {
    const { root, at } = article();
    expect(readCrease(root, rangeBetween(root, at('c'), at('d'))).words).toBe(0);
  });

  it('opens as a clean copy, leaving the article alone', () => {
    const { root, at } = article();
    const before = root.innerHTML;
    const copy = document.createElement('div');
    copy.append(creaseContent(rangeBetween(root, at('a'), at('b'))));
    expect(copy.textContent?.trim().startsWith('six seven.')).toBe(true);
    expect(copy.querySelector('iframe, mark, [id]')).toBeNull();
    expect(copy.querySelector('em')).not.toBeNull();
    expect(root.innerHTML).toBe(before);
  });
});

it('laterEnd keeps the outer of two nested marks', () => {
  const { at } = article();
  expect(laterEnd(at('a'), at('b')).id).toBe('b');
  expect(laterEnd(at('c'), at('d')).id).toBe('c');
  expect(laterEnd(at('d'), at('c')).id).toBe('c');
});

it('countWithin counts a section’s highlights, its heading’s own included', () => {
  const { root, at } = article();
  const [first, second] = root.querySelectorAll('h2');
  const marks = ['a', 'b', 'c'].map(at);
  expect(countWithin(marks, first, second)).toBe(0);
  expect(countWithin(marks, second, null)).toBe(2);
});
