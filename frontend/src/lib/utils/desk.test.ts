import { describe, expect, it } from 'vitest';
import {
  DESK_LIMIT,
  EMPTY_DESK,
  addToDesk,
  deskRoom,
  arrangeDesk,
  leaveOnDesk,
  type DeskState,
  noteOpened,
  parseDesk,
  placeOnDesk,
  previousPiece,
  removeFromDesk,
  type DeskEntry,
} from './desk';

const entry = (key: string, title = key.toUpperCase()): DeskEntry => ({
  key,
  title,
  source: 'example.com',
  progressKeys: [key],
});

describe('the Desk', () => {
  it('takes the order of the row, with what is not in it last', () => {
    const desk = {
      entries: [{ ...entry('a'), left: 2 }, entry('b'), entry('c'), entry('d')],
      recent: [],
    };
    const next = arrangeDesk(desk, [entry('c'), entry('x'), entry('a')]);
    expect(next.entries.map((e) => e.key).join('')).toBe('cabd');
    expect(next.entries[1].left).toBe(2);
    expect(arrangeDesk(next, [entry('c'), entry('a')])).toBe(next);
  });

  it('adds in order, refreshes an entry already there, and refuses past the limit', () => {
    let desk = addToDesk(EMPTY_DESK, entry('a'))!;
    desk = addToDesk(desk, entry('b'))!;
    expect(desk.entries.map((e) => e.key)).toEqual(['a', 'b']);

    desk = addToDesk(desk, entry('a', 'Renamed'))!;
    expect(desk.entries.map((e) => e.title)).toEqual(['Renamed', 'B']);

    for (let i = desk.entries.length; i < DESK_LIMIT; i++) desk = addToDesk(desk, entry(`x${i}`))!;
    expect(addToDesk(desk, entry('one-too-many'))).toBeNull();
    // Re-adding one that's there still works when full.
    expect(addToDesk(desk, entry('a'))).not.toBeNull();
  });

  it('places an entry where it is asked to, moving one already there', () => {
    let desk = placeOnDesk(EMPTY_DESK, entry('b'), 0)!;
    desk = placeOnDesk(desk, entry('a'), 0)!;
    desk = placeOnDesk(desk, { ...entry('c'), stays: true }, 1)!;
    expect(desk.entries.map((e) => e.key)).toEqual(['a', 'c', 'b']);
    desk = placeOnDesk(desk, entry('c'), 2)!;
    expect(desk.entries.map((e) => e.key)).toEqual(['a', 'b', 'c']);
    expect(desk.entries[2].stays).toBe(true);

    for (let i = 3; i < DESK_LIMIT; i++) desk = placeOnDesk(desk, entry(`x${i}`), i)!;
    expect(placeOnDesk(desk, entry('one-too-many'), 0)).toBeNull();
    expect(placeOnDesk(desk, entry('a'), 1)?.entries[1].key).toBe('a');
  });

  it('removes, and leaves the state alone when the key is not there', () => {
    const desk = addToDesk(EMPTY_DESK, entry('a'))!;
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
    let desk = addToDesk(EMPTY_DESK, entry('guid'))!;
    desk = addToDesk(desk, entry('b'))!;
    desk = noteOpened(desk, entry('guid'));
    const saved = { ...entry('at://save'), progressKeys: ['at://save', 'guid'] };
    desk = addToDesk(desk, saved)!;
    desk = noteOpened(desk, saved);
    expect(desk.entries.map((e) => e.key)).toEqual(['at://save', 'b']);
    expect(desk.recent.map((e) => e.key)).toEqual(['at://save']);
  });

  it('noting the open piece again is a no-op, and refreshes its Desk row when it changed', () => {
    let desk = addToDesk(EMPTY_DESK, entry('a', 'Loading'))!;
    desk = noteOpened(desk, entry('a', 'Loading'));
    expect(noteOpened(desk, entry('a', 'Loading'))).toBe(desk);
    desk = noteOpened(desk, entry('a', 'The real title'));
    expect(desk.entries[0].title).toBe('The real title');
    expect(desk.recent[0].title).toBe('The real title');
  });

  it('leaving a page keeps every place; when full, the one left longest ago makes room', () => {
    let desk = addToDesk(EMPTY_DESK, entry('kept'))!;
    for (const key of ['a', 'b', 'c', 'd', 'e']) desk = leaveOnDesk(desk, entry(key))!;
    desk = noteOpened(desk, entry('a'));
    // Read again and left, it's the latest one, where it was.
    desk = leaveOnDesk(desk, entry('a'))!;
    expect(desk.entries.map((e) => e.key)).toEqual(['e', 'd', 'c', 'b', 'a', 'kept']);
    // The one just opened never makes room, though it was left longest ago.
    desk = noteOpened(desk, entry('b'));
    desk = leaveOnDesk(desk, entry('f'))!;
    expect(desk.entries.map((e) => e.key)).toEqual(['f', 'e', 'd', 'b', 'a', 'kept']);
    // Putting one on by hand makes room the same way.
    expect(deskRoom(desk)).toBe(4);
    expect(placeOnDesk(desk, entry('g'), 5)!.entries.map((e) => e.key)).toEqual([
      ...['f', 'e', 'b', 'a', 'g', 'kept'],
    ]);
    desk = addToDesk(desk, entry('g'))!;
    expect(desk.entries.map((e) => e.key)).toEqual(['f', 'e', 'b', 'a', 'kept', 'g']);
    // Nor does one that's open beside it.
    expect(leaveOnDesk(desk, entry('h'), [entry('e')])!.entries.map((e) => e.key)).toEqual([
      ...['h', 'f', 'e', 'b', 'kept', 'g'],
    ]);
    // Put on by hand, it stays, and a Desk of only those takes no more.
    for (const e of desk.entries) desk = addToDesk(desk, entry(e.key))!;
    expect(leaveOnDesk(desk, entry('h'))).toBeNull();
    expect(deskRoom(desk)).toBe(0);
  });

  it('lies in the order of the row the pieces were read in', () => {
    const keys = (d: DeskState | null) => d!.entries.map((e) => e.key).join('');
    const row = ['x', 'a', 'b', 'c', 'y'].map((k) => entry(k));
    let desk = addToDesk(addToDesk(EMPTY_DESK, entry('a'))!, entry('c'))!;
    desk = leaveOnDesk(desk, entry('b'), [], row)!;
    expect(keys(desk)).toBe('abc');
    expect(keys(leaveOnDesk(desk, entry('x'), [], row))).toBe('xabc');
    expect(keys(addToDesk(desk, entry('x'), [], row))).toBe('xabc');
    expect(keys(addToDesk(desk, entry('y'), [], row))).toBe('abcy');
    // One that isn't in it: first when left, last when put on.
    expect(keys(leaveOnDesk(desk, entry('z'), [], row))).toBe('zabc');
    expect(keys(addToDesk(desk, entry('z'), [], row))).toBe('abcz');
  });

  it('a piece left before they were counted makes room before one left since', () => {
    const old = ['a', 'b', 'c', 'd', 'e'].map((k) => ({ ...entry(k), left: true }));
    let desk = parseDesk(JSON.parse(JSON.stringify({ entries: old, recent: [] })));
    desk = leaveOnDesk(desk, entry('e'))!;
    desk = leaveOnDesk(desk, entry('f'))!;
    desk = leaveOnDesk(desk, entry('g'))!;
    expect(desk.entries.map((e) => e.key)).toEqual(['g', 'f', 'a', 'b', 'c', 'e']);
    expect(parseDesk(JSON.parse(JSON.stringify(desk))).entries).toEqual(desk.entries);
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

  it('keeps a piece put on the Desk already done marked to stay, through refreshes', () => {
    let desk = addToDesk(EMPTY_DESK, { ...entry('a'), stays: true })!;
    desk = noteOpened(desk, entry('a', 'Fresh title'));
    desk = addToDesk(desk, entry('a', 'Again'))!;
    expect(desk.entries[0]).toMatchObject({ title: 'Again', stays: true });
    expect(parseDesk(JSON.parse(JSON.stringify(desk))).entries[0].stays).toBe(true);
  });
});
