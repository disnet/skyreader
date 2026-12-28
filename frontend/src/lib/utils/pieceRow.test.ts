import { describe, expect, it } from 'vitest';
import type { DeskEntry } from './desk';
import { keepRow, spinesAround } from './pieceRow';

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

  it('puts a piece just opened after the one it was opened from', () => {
    const row = keepRow([], [a, b, c], [b]);
    expect(keys(keepRow(row, [a, b, c], [b, d], b))).toBe('abdc');
    expect(keys(keepRow(row, [a, b, c], [d], b))).toBe('abdc');
  });

  it('stands two open pages together', () => {
    const row = keepRow([], [a, b, c, d], [c]);
    expect(keys(keepRow(row, [a, b, c, d], [c, a], c))).toBe('bcad');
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

describe('spinesAround', () => {
  const around = (open: DeskEntry[], most: number) => {
    const { before, after } = spinesAround([a, b, c, d, e], open, most);
    return `${keys(before)}|${keys(after)}`;
  };
  it('has them on the side they stand on', () => {
    expect(around([b], 9)).toBe('a|cde');
    expect(around([b, c], 9)).toBe('a|de');
  });
  it('gives up the furthest when there is less room', () => {
    expect(around([c], 2)).toBe('b|d');
    expect(around([e], 2)).toBe('cd|');
    expect(around([a], 0)).toBe('|');
  });
});
