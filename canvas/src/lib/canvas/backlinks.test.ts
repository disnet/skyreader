import { describe, expect, it } from 'vitest';
import { library } from '../library.svelte';
import { placeBacklink, saveBacklink, yourSaves } from './backlinks.svelte';
import { board } from './store.svelte';

const space = 'at:space/did:plc:me/app.skyreader.space.saved/self/did:plc:me/app.skyreader.feed.saved';
const save = (rkey: string, url: string) => ({ uri: `${space}/${rkey}`, rkey, value: { url, savedAt: '2026-12-01T00:00:00Z' } });

describe('yourSaves', () => {
  it('finds your saves of the same page, however its address is spelled, leaving out the card itself', () => {
    library.saves = [save('a', 'https://www.example.com/post/?utm_source=x'), save('b', 'https://example.com/other'), save('c', 'http://example.com/post')];
    expect(yourSaves('https://example.com/post').map((s) => s.rkey)).toEqual(['a', 'c']);
    expect(yourSaves('https://example.com/post', [`${space}/a`]).map((s) => s.rkey)).toEqual(['c']);
    expect(yourSaves(undefined)).toEqual([]);
  });
});

describe('placeBacklink', () => {
  it('puts a save on the canvas as a space record, joined to the card', () => {
    board.canvas = { nodes: [{ id: 'n1', x: 0, y: 0, w: 260, h: 170, content: { $type: 'app.skyreader.canvas.board#link', url: 'https://example.com/post' } }], edges: [] } as unknown as NonNullable<typeof board.canvas>;
    const id = placeBacklink('n1', saveBacklink(save('a', 'https://example.com/post'), 'did:plc:me'));
    const placed = board.canvas!.nodes.find((n) => n.id === id);
    expect(placed?.content).toEqual({ $type: 'app.skyreader.canvas.board#spaceRecordRef', uri: `${space}/a` });
    expect(board.canvas!.edges).toHaveLength(1);
    expect(board.canvas!.edges[0].connectionType).toBeUndefined();
  });
});
