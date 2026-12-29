import { describe, expect, it } from 'vitest';
import type { DeskEntry } from './desk';
import { keepRow, moveInRow, shareSlots, slotFor, spinesAround } from './pieceRow';

const piece = (key: string, ...also: string[]): DeskEntry => ({
  key,
  title: key,
  source: '',
  progressKeys: [key, ...also],
});
const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((k) => piece(k));
const keys = (row: DeskEntry[]) => row.map((p) => p.key).join('');

describe('keepRow', () => {
  it('starts as the Desk lies, with a piece not on it first', () => {
    expect(keys(keepRow([], [a, b, c], [b]))).toBe('abc');
    expect(keys(keepRow([], [a, b, c], [d]))).toBe('dabc');
  });

  it('keeps every place as the reader goes along it, whatever the Desk does', () => {
    let row = keepRow([], [a, b, c], [b]);
    // Between leaving a piece and the Desk taking it, and once it lies there first.
    row = keepRow(row, [a, c], [c], b);
    expect(keys(row)).toBe('abc');
    expect(keys(keepRow(row, [b, a, c], [c], c))).toBe('abc');
  });

  it('puts a piece just opened first, or after the page whose link it is', () => {
    const row = keepRow([], [a, b, c], [b]);
    expect(keys(keepRow(row, [a, b, c], [d]))).toBe('dabc');
    expect(keys(keepRow(row, [a, b, c], [b, d]))).toBe('dabc');
    expect(keys(keepRow(row, [a, b, c], [b, d], b))).toBe('abdc');
    expect(keys(keepRow(row, [a, b, c], [d], b))).toBe('abdc');
  });

  it('takes in one put on the Desk where it lies there', () => {
    // The open page isn't on the Desk itself yet: its link's page is first there.
    const row = keepRow([], [a, b], [c]);
    expect(keys(keepRow(row, [d, a, b], [c]))).toBe('cdab');
    expect(keys(keepRow(row, [a, d, b], [c]))).toBe('cadb');
    expect(keys(keepRow(row, [a, b, d, e], [c]))).toBe('cabde');
  });

  it('has a link put on the Desk from an open page right after it', () => {
    // c is open beside a, whose link it is, and isn't on the Desk itself yet.
    expect(keys(keepRow([a, c, b], [a, d, b], [a, c]))).toBe('acdb');
  });

  it('is quick with hundreds on the Desk', () => {
    const many = Array.from({ length: 1000 }, (_, n) => piece(`p${n}`, `u${n}`, `g${n}`));
    const start = performance.now();
    const row = keepRow([], many, [many[500]]);
    expect(keepRow(row, many, [a])).toHaveLength(1001);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('leaves two open pages where they stand, whichever was opened last', () => {
    const row = keepRow([], [a, b, c, d], [c]);
    expect(keys(keepRow(row, [a, b, c, d], [c, a], c))).toBe('abcd');
  });

  it('leaves a piece open twice, as a post and as its save, where it stands', () => {
    const [post, save] = [piece('p', 'x'), piece('s', 'x')];
    expect(keys(keepRow([a, b, post, c], [a, b, post, c], [post, save], post))).toBe('abpc');
  });

  it('knows a piece saved since by its other key', () => {
    const row = keepRow([], [a, piece('post', 'x')], [a]);
    const now = keepRow(row, [piece('save', 'x'), a], [a], a);
    expect(now.map((p) => p.key)).toEqual(['a', 'save']);
  });
});

describe('moving a piece along the row', () => {
  // A page between two spines, 58 apart, with room for notes after it.
  const page = { entry: b, left: 100, width: 700 };
  const spine = (entry: DeskEntry, left: number) => ({ entry, left, width: 46 });

  it('passes another once its leading edge is past the middle of it', () => {
    const others = [page, spine(c, 1000)];
    expect(slotFor(spine(a, 42), others, 0)).toBe(0);
    expect(slotFor(spine(a, 390), others, 0)).toBe(0);
    expect(slotFor(spine(a, 410), others, 0)).toBe(1);
    expect(slotFor(spine(a, 980), others, 0)).toBe(2);
    // Going the other way, by its left edge.
    expect(slotFor(spine(d, 460), [page], 1)).toBe(1);
    expect(slotFor(spine(d, 440), [page], 1)).toBe(0);
  });

  it('stays put once the one passed has made way', () => {
    // a, held at 410, has just passed the page, which moved into its place.
    const moved = [{ ...page, left: 42 }, spine(c, 1000)];
    expect(slotFor(spine(a, 410), moved, 1)).toBe(1);
  });

  it('goes between the ones drawn, leaving those out of sight where they are', () => {
    const row = [a, b, c, d, e];
    expect(keys(moveInRow(row, b, [c, d], 1))).toBe('acbde');
    expect(keys(moveInRow(row, d, [b, c], 0))).toBe('adbce');
    expect(keys(moveInRow(row, b, [c, d], 2))).toBe('acdbe');
  });
});

describe('spinesAround', () => {
  const around = (open: DeskEntry[], most: number) => {
    const { before, between, after } = spinesAround([a, b, c, d, e], open, most);
    return [before, between, after].map(keys).join('|');
  };
  it('has them on the side they stand on', () => {
    expect(around([b], 9)).toBe('a||cde');
    expect(around([b, c], 9)).toBe('a||de');
    expect(around([d, b], 9)).toBe('a|c|e');
  });
  it('shows the first of the row when there is less room, wherever the page stands', () => {
    expect(around([c], 2)).toBe('ab||');
    expect(around([e], 2)).toBe('ab||');
    expect(around([a], 2)).toBe('||bc');
    expect(around([a], 0)).toBe('||');
    expect(around([d, a], 1)).toBe('|b|');
    expect(around([d, a], 3)).toBe('|bc|e');
  });
});

describe('shareSlots', () => {
  const share = (slots: number, others: number, withEmpty = true) => {
    const { empty, pieces, rest } = shareSlots(slots, others, withEmpty);
    return `${empty ? '+' : ''}${pieces}${rest ? '…' : ''}`;
  };
  it('has the empty place, all that fit, and the rest in one', () => {
    expect(share(4, 3)).toBe('+3');
    expect(share(4, 4)).toBe('+2…');
    expect(share(4, 9)).toBe('+2…');
    expect(share(4, 4, false)).toBe('4');
    expect(share(1, 0)).toBe('+0');
  });
  it('has the pieces before the empty place where there is room for one thing', () => {
    expect(share(1, 1)).toBe('1');
    expect(share(1, 5)).toBe('0…');
    expect(share(2, 5)).toBe('+0…');
    expect(share(0, 5)).toBe('0');
  });
});
