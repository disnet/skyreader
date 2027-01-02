import { describe, expect, it } from 'vitest';
import {
  type DeskState,
  EMPTY_DESK,
  addToDesk,
  arrangeDesk,
  carryPins,
  deskPlaces,
  layOnDesk,
  loosenOnDesk,
  noteOpened,
  parseDesk,
  placeOnDesk,
  previousPiece,
  putBack,
  removeFromDesk,
  takePins,
  type DeskEntry,
  type DeskPin,
  moreLabel,
  offLabel,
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

describe('the Desk on several devices', () => {
  const pinned = (key: string, place: number): DeskEntry => ({
    ...entry(key),
    pin: { key, place },
  });
  const pin = (key: string, place: number, more: Partial<DeskPin> = {}): DeskPin => ({
    id: key,
    key,
    place,
    done: false,
    fromArchive: false,
    entry: () => entry(key),
    ...more,
  });
  const keys = (state: DeskState) => state.entries.map((e) => e.key);
  const take = (state: DeskState, pins: DeskPin[], open?: string) =>
    takePins(state, pins, (e) => e.key, open);
  const desk = (...entries: DeskEntry[]): DeskState => ({ entries, recent: [] });

  it('moves as few places as it can', () => {
    const at = (...places: (number | undefined)[]) =>
      deskPlaces(places.map((place, i) => ({ place, id: `r${i}` })));
    expect(at()).toEqual([]);
    expect(at(undefined, undefined)).toEqual([0, 1]);
    expect(at(1, 2, 3)).toEqual([1, 2, 3]);
    expect(at(undefined, 1, 2)).toEqual([0, 1, 2]);
    expect(at(1, 2, undefined)).toEqual([1, 2, 3]);
    expect(at(1, undefined, undefined, 4)).toEqual([1, 2, 3, 4]);
    // The last one moved first, the first one last, and one in between.
    expect(at(3, 1, 2)).toEqual([0, 1, 2]);
    expect(at(2, 3, 1)).toEqual([2, 3, 4]);
    expect(at(1, 3, 2, 4)).toEqual([1, 3, 3.5, 4]);
  });

  it('starts the count afresh when there is no room between two', () => {
    const pieces = [{ place: 1, id: 'a' }, { id: 'b' }, { place: 1 + Number.EPSILON, id: 'c' }];
    expect(deskPlaces(pieces)).toEqual([0, 1, 2]);
    // Two at one place stand by their id, and that's in order too.
    expect(
      deskPlaces([
        { place: 1, id: 'a' },
        { place: 1, id: 'b' },
      ])
    ).toEqual([1, 1]);
  });

  it('takes in what was pinned, moved and taken off elsewhere', () => {
    const here = desk(pinned('a', 0), pinned('b', 1), pinned('c', 2));
    const next = take(here, [pin('c', -1), pin('a', 0), pin('new', 5)]);
    expect(keys(next)).toEqual(['c', 'a', 'new']);
    expect(next.entries[1]).toBe(here.entries[0]);
    expect(next.entries[2].pin).toEqual({ key: 'new', place: 5 });
  });

  it('is the same Desk when nothing changed', () => {
    const here = desk({ ...entry('loose'), loose: true }, pinned('a', 0), pinned('b', 1));
    expect(take(here, [pin('a', 0), pin('b', 1)])).toBe(here);
  });

  it('leaves the loose piece, and one only this device has, beside what they were beside', () => {
    const loose = { ...entry('loose'), loose: true };
    const here = desk(loose, pinned('a', 0), entry('mine'), pinned('b', 1));
    expect(keys(take(here, [pin('b', -1), pin('a', 0)]))).toEqual(['loose', 'b', 'a', 'mine']);
  });

  it('leaves the open piece loose when it is taken off elsewhere', () => {
    const here = desk({ ...entry('loose'), loose: true }, pinned('a', 0), pinned('b', 1));
    const next = take(here, [pin('b', 1)], 'a');
    expect(next.entries).toEqual([{ ...entry('a'), loose: true, unpinned: true }, here.entries[2]]);
  });

  it('keeps the loose piece once it is pinned elsewhere', () => {
    const next = take(desk({ ...entry('a'), loose: true }), [pin('a', 3)]);
    expect(next.entries[0].loose).toBeUndefined();
    expect(next.entries[0].pin).toEqual({ key: 'a', place: 3 });
  });

  it('waits for a save that is not here yet, and keeps one here whose save is not in', () => {
    const fromArchive = { ...pinned('a', 0), fromArchive: true };
    const unknown = { entry: undefined, fromArchive: undefined };
    const next = take(desk(fromArchive), [pin('a', 0, unknown), pin('later', 1, unknown)]);
    expect(next.entries).toEqual([fromArchive]);
  });

  it('puts nothing here that is done with, unless it was pinned since', () => {
    const next = take(desk(pinned('here', 0)), [
      pin('here', 0, { done: true }),
      pin('done', 1, { done: true }),
      pin('again', 2, { fromArchive: true }),
    ]);
    expect(keys(next)).toEqual(['here', 'again']);
    expect(next.entries[1].fromArchive).toBe(true);
  });

  it('keeps the pin of a piece whose row is made anew', () => {
    expect(carryPins([entry('a'), entry('b')], [pinned('a', 4)])).toEqual([
      pinned('a', 4),
      entry('b'),
    ]);
  });

  it('tells two saves of one page apart', () => {
    const page = 'https://p/x';
    const a = { ...entry('a'), progressKeys: ['a', page], pin: { key: 'a', place: 1 } };
    const b = { ...entry('b'), progressKeys: ['b', page] };
    const next = takePins(desk(a), [pin('b', 0, { entry: () => b }), pin('a', 1)], (e) => e.key);
    expect(keys(next)).toEqual(['b', 'a']);
    expect(carryPins([b, { ...a, pin: undefined }], [a])[1].pin).toEqual(a.pin);
  });
});

describe('what the labels call a piece', () => {
  const [loose, kept] = [{ loose: true }, {}];
  it('says pinned only of what is', () => {
    expect([offLabel(loose), offLabel(kept)]).toEqual(['Close', 'Unpin']);
    expect(moreLabel([kept, kept, kept])).toBe('3 more pinned');
    expect(moreLabel([kept, loose])).toBe('2 more');
  });
});
