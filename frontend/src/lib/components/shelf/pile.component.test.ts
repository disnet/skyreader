import { describe, expect, it, vi } from 'vitest';
import type { JoinedRoom } from '$lib/stores/rooms.svelte';
import type { RoomItem, ShelfCollection, ShelfSharedPlace } from '$lib/types';

// The address `save` was saved from, which leads to its page.
const TRACKED = 'https://click.example/a';
const save = { rkey: 'mine', url: 'https://a.example/', title: 'My copy' };
vi.mock('$lib/stores/saves.svelte', () => ({
  savesStore: { getByUrl: (url: string) => ([save.url, TRACKED].includes(url) ? save : undefined) },
}));
vi.mock('$lib/services/api', () => ({ savedCoverUrl: () => null, api: {} }));
vi.mock('$lib/stores/auth.svelte', () => ({ auth: { user: null } }));

const { sharedPieces, shelfPiles } = await import('./pile');

const own = (id: string, position: number, more: Partial<ShelfCollection> = {}) =>
  ({ id, name: id, position, items: [], ...more }) as unknown as ShelfCollection;
const joined = (subject: string) =>
  ({ subject, name: subject, items: [], info: {} }) as unknown as JoinedRoom;
const places =
  (known: ShelfSharedPlace[] = []) =>
  (uri: string) =>
    known.find((p) => p.uri === uri) ?? { uri, position: null, pinned: true };
const ids = (piles: { id: string }[]) => piles.map((p) => p.id);

describe('shelfPiles', () => {
  it('lies theirs and shared ones together, the pinned first', () => {
    const piles = shelfPiles(
      [own('a', 0), own('b', 2, { pinned: true })],
      [joined('at://x'), joined('at://y')],
      places([
        { uri: 'at://x', position: 1, pinned: false },
        { uri: 'at://y', position: 0, pinned: true },
      ])
    );
    expect(ids(piles)).toEqual(['at://y', 'b', 'a', 'at://x']);
  });

  it('puts one with no place after the rest of the pinned ones, in the order joined', () => {
    const rooms = [joined('at://x'), joined('at://y')];
    const piles = shelfPiles([own('a', 0), own('b', 5, { pinned: true })], rooms, places());
    expect(ids(piles)).toEqual(['b', 'at://x', 'at://y', 'a']);
  });

  it('has one pile for a collection of theirs that they show themselves reading', () => {
    const link = { provider: 'semble' as const, uri: 'at://x' };
    const piles = shelfPiles(
      [own('a', 0, { link: link as ShelfCollection['link'] })],
      [joined('at://x')],
      places()
    );
    expect(ids(piles)).toEqual(['a']);
  });
});

describe('sharedPieces', () => {
  it('is their own save of a page when they have one', () => {
    const item = (url: string, readByMe = false) =>
      ({ url, urlNormalized: url, title: url, readCount: 0, readByMe }) as RoomItem;
    const pieces = sharedPieces([item('https://b.example/', true), item(save.url)]);
    expect(pieces[0]).toBe(save);
    // Not a save, so nothing can act on it as one.
    expect(pieces[1]).toMatchObject({ rkey: '', url: 'https://b.example/', domain: 'b.example' });
  });

  it('has one of two that are the same save', () => {
    const item = (url: string) =>
      ({ url, urlNormalized: url, title: url, readCount: 0, readByMe: false }) as RoomItem;
    expect(sharedPieces([item(TRACKED), item(save.url)])).toEqual([save]);
  });
});
