import { describe, expect, it } from 'vitest';
import {
  type DeskState,
  EMPTY_DESK,
  addToDesk,
  arrangeDesk,
  layOnDesk,
  loosenOnDesk,
  noteOpened,
  parseDesk,
  placeOnDesk,
  previousPiece,
  putBack,
  removeFromDesk,
  type DeskEntry,
} from './desk';

const entry = (key: string, title = key.toUpperCase()): DeskEntry => ({
  key,
  title,
  source: 'example.com',
  progressKeys: [key],
});

const keys = (d: DeskState) => d.entries.map((e) => e.key).join('');

describe('the Desk', () => {
  it('takes the order of the row, with what is not in it last', () => {
    const desk = {
      entries: [{ ...entry('a'), fromArchive: true }, entry('b'), entry('c'), entry('d')],
      recent: [],
    };
    const next = arrangeDesk(desk, [entry('c'), entry('x'), entry('a')]);
    expect(next.entries.map((e) => e.key).join('')).toBe('cabd');
    expect(next.entries[1].fromArchive).toBe(true);
    expect(arrangeDesk(next, [entry('c'), entry('a')])).toBe(next);
  });

  it('takes as many as it is given, the newest first, and refreshes one already there', () => {
    let desk = EMPTY_DESK;
    for (const key of ['c', 'b', 'a']) desk = addToDesk(desk, entry(key));
    expect(keys(desk)).toBe('abc');
    desk = addToDesk(desk, entry('b', 'Renamed'));
    expect(desk.entries.map((e) => e.title)).toEqual(['A', 'Renamed', 'C']);

    for (let i = 0; i < 40; i++) desk = addToDesk(desk, entry(`x${i}`));
    expect(desk.entries).toHaveLength(43);
    expect(parseDesk(JSON.parse(JSON.stringify(desk))).entries).toEqual(desk.entries);
  });

  it('puts one right after the piece whose link it is, or first when that is not there', () => {
    let desk = addToDesk(addToDesk(EMPTY_DESK, entry('b')), entry('a'));
    desk = addToDesk(desk, entry('l'), [], entry('a'));
    expect(keys(desk)).toBe('alb');
    expect(keys(addToDesk(desk, entry('m'), [], entry('gone')))).toBe('malb');
    // Open, but not there itself yet: where it stands in the row.
    const row = ['a', 'l', 'o', 'b'].map((k) => entry(k));
    expect(keys(addToDesk(desk, entry('m'), row, entry('o')))).toBe('almb');
    // One there already keeps its place.
    expect(keys(addToDesk(desk, entry('b'), [], entry('a')))).toBe('alb');
  });

  it('places an entry where it is asked to, moving one already there', () => {
    let desk = placeOnDesk(EMPTY_DESK, entry('b'), 0);
    desk = placeOnDesk(desk, entry('a'), 0);
    desk = placeOnDesk(desk, entry('c'), 1);
    expect(keys(desk)).toBe('acb');
    expect(keys(placeOnDesk(desk, entry('c'), 2))).toBe('abc');
  });

  it('puts back what was cleared where it was, after what has come since', () => {
    const before = ['a', 'b', 'c', 'd', 'e'].map((k) => entry(k));
    const gone = [before[1], before[3]];
    const left = { entries: ['n', 'a', 'c', 'e'].map((k) => entry(k)), recent: [] };
    expect(keys(putBack(left, gone, before))).toBe('nabcde');
    // One taken off since stays off, and one there again isn't there twice.
    const since = { entries: ['b', 'a', 'c'].map((k) => entry(k)), recent: [] };
    expect(keys(putBack(since, gone, before))).toBe('abcd');
  });

  it('removes, and leaves the state alone when the key is not there', () => {
    const desk = addToDesk(EMPTY_DESK, entry('a'));
    expect(removeFromDesk(desk, 'a').entries).toEqual([]);
    expect(removeFromDesk(desk, 'nope')).toBe(desk);
  });

  it('remembers the last two pieces opened, for the toggle', () => {
    let desk = noteOpened(EMPTY_DESK, entry('a'));
    expect(previousPiece(desk, 'a')).toBeNull();
    desk = noteOpened(desk, entry('b'));
    expect(previousPiece(desk, 'b')?.key).toBe('a');
    desk = noteOpened(desk, entry('a'));
    expect(previousPiece(desk, 'a')?.key).toBe('b');
    desk = noteOpened(desk, entry('c'));
    expect(desk.recent.map((e) => e.key)).toEqual(['c', 'a']);
  });

  it('keeps one row for a piece saved since, under the key it opens by now', () => {
    let desk = addToDesk(EMPTY_DESK, entry('guid'));
    desk = addToDesk(desk, entry('b'));
    desk = noteOpened(desk, entry('guid'));
    const saved = { ...entry('at://save'), progressKeys: ['at://save', 'guid'] };
    desk = addToDesk(desk, saved);
    desk = noteOpened(desk, saved);
    expect(desk.entries.map((e) => e.key)).toEqual(['b', 'at://save']);
    expect(desk.recent.map((e) => e.key)).toEqual(['at://save']);
  });

  it('noting the open piece again is a no-op, and refreshes its Desk row when it changed', () => {
    let desk = addToDesk(EMPTY_DESK, entry('a', 'Loading'));
    desk = noteOpened(desk, entry('a', 'Loading'));
    expect(noteOpened(desk, entry('a', 'Loading'))).toBe(desk);
    desk = noteOpened(desk, entry('a', 'The real title'));
    expect(desk.entries[0].title).toBe('The real title');
    expect(desk.recent[0].title).toBe('The real title');
  });

  it('lies in the order of the row the pieces were read in', () => {
    const row = ['x', 'a', 'b', 'c', 'y'].map((k) => entry(k));
    let desk = addToDesk(addToDesk(EMPTY_DESK, entry('c')), entry('a'));
    desk = addToDesk(desk, entry('b'), row);
    expect(keys(desk)).toBe('abc');
    expect(keys(addToDesk(desk, entry('x'), row))).toBe('xabc');
    expect(keys(addToDesk(desk, entry('y'), row))).toBe('abcy');
    // One that isn't in it comes first.
    expect(keys(addToDesk(desk, entry('z'), row))).toBe('zabc');
  });

  it('reads back a stored Desk, dropping what is malformed or repeated', () => {
    expect(parseDesk(null)).toEqual(EMPTY_DESK);
    expect(parseDesk('nope')).toEqual(EMPTY_DESK);
    const parsed = parseDesk({
      entries: [
        entry('a'),
        { key: 'b' },
        entry('a'),
        entry('c'),
        { ...entry('d'), progressKeys: [1] },
      ],
      recent: [entry('c'), entry('a'), entry('z')],
    });
    expect(parsed.entries.map((e) => e.key)).toEqual(['a', 'c']);
    expect(parsed.recent.map((e) => e.key)).toEqual(['c', 'a']);
  });

  it('keeps a piece archived already when it was put here marked to stay', () => {
    let desk = addToDesk(EMPTY_DESK, { ...entry('a'), fromArchive: true });
    desk = noteOpened(desk, entry('a', 'Fresh title'));
    expect(desk.entries[0]).toMatchObject({ title: 'Fresh title', fromArchive: true });
    expect(parseDesk(JSON.parse(JSON.stringify(desk))).entries[0].fromArchive).toBe(true);
    // Out of the Archive again, it's as any other.
    expect(addToDesk(desk, entry('a')).entries[0].fromArchive).toBeUndefined();
  });

  const lie = (d: DeskState) => d.entries.map((e) => (e.loose ? '~' : '') + e.key).join('');

  it('lays a piece opened loose, in place of the loose one before it', () => {
    let desk = addToDesk(EMPTY_DESK, entry('k'));
    desk = layOnDesk(desk, entry('a'));
    expect(lie(desk)).toBe('~ak');
    desk = layOnDesk(desk, entry('b'));
    expect(lie(desk)).toBe('~bk');
    // One there already is as it was, and so is the loose one.
    expect(layOnDesk(desk, entry('k'))).toBe(desk);
    expect(layOnDesk(desk, entry('b'))).toBe(desk);
    // A link's page goes after its page, and the loose one still makes way.
    expect(lie(layOnDesk(desk, entry('l'), [], entry('k')))).toBe('k~l');
  });

  it('keeps one put there on purpose, and only ever has one loose', () => {
    let desk = layOnDesk(addToDesk(EMPTY_DESK, entry('k')), entry('a'));
    // Refreshed as it's read, it's still loose; put there, it isn't.
    expect(lie(noteOpened(desk, entry('a', 'Fresh')))).toBe('~ak');
    expect(lie(addToDesk(desk, entry('a')))).toBe('ak');
    desk = loosenOnDesk(desk, entry('k'));
    expect(lie(desk)).toBe('~k');
    // That the reader unpinned it is kept as it's read and stored, until it's pinned.
    const unpinned = noteOpened(loosenOnDesk(desk, entry('k'), true), entry('k', 'Fresh'));
    expect(parseDesk(JSON.parse(JSON.stringify(unpinned))).entries[0].unpinned).toBe(true);
    expect(addToDesk(unpinned, entry('k')).entries[0].unpinned).toBeUndefined();
    // Put back after another was opened, it stays.
    const [gone] = desk.entries;
    const next = layOnDesk(removeFromDesk(desk, 'k'), entry('n'));
    expect(lie(putBack(next, [gone], desk.entries))).toBe('~nk');
    const stored = {
      entries: [
        { ...entry('x'), loose: true },
        { ...entry('y'), loose: true },
      ],
    };
    expect(lie(parseDesk(stored))).toBe('~xy');
  });
});
