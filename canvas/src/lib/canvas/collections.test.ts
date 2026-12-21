// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../atproto/identity', async (orig) => ({
  ...(await orig<typeof import('../atproto/identity')>()),
  getPublicRecord: vi.fn(async (uri: string) => ({ uri, cid: 'cid-fetched', value: { type: 'URL', url: 'https://example.com/mine', content: { url: 'https://example.com/mine' } } })),
  listPublicRecords: vi.fn(async () => links),
}));

import { auth } from '../atproto/auth.svelte';
import { library } from '../library.svelte';
import { emptyCanvas, GROUP, link, recordRef } from './model';
import { addNode, board } from './store.svelte';
import { addToCollection, nameMigratedGroup, removeFromCollection } from './collections.svelte';
import { notice } from '../notice.svelte';
import type { SembleLibrary } from '../sources/semble';

const ME = 'did:plc:me';
const COL = `at://${ME}/network.cosmik.collection/c`;
let links: { uri: string; cid: string; value: unknown }[] = [];
let calls: { nsid: string; body: Record<string, unknown> }[] = [];
let failLink = false;
let n = 0;

async function fetchHandler(path: string, init?: RequestInit) {
  const nsid = path.replace('/xrpc/', '');
  const body = JSON.parse(String(init?.body ?? '{}'));
  calls.push({ nsid, body });
  if (nsid.endsWith('createRecord')) {
    if (failLink && body.collection === 'network.cosmik.collectionLink') return new Response(JSON.stringify({ error: 'Boom' }), { status: 500 });
    const rkey = `r${++n}`;
    return new Response(JSON.stringify({ uri: `at://${ME}/${body.collection}/${rkey}`, cid: `cid-${rkey}` }));
  }
  return new Response('{}');
}

const writes = () => calls.map((c) => `${c.nsid.split('.').pop()} ${c.body.collection}`);
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  calls = [];
  links = [];
  failLink = false;
  board.rkey = null;
  board.canvas = emptyCanvas('t');
  auth.current = {
    status: 'signedIn', did: ME, handle: 'me.test', session: { fetchHandler } as never,
    skyreader: false, semble: false, collections: true, privateCanvases: true, sharing: false, highlights: false, margin: false,
  };
  library.semble = {
    collections: [{ uri: COL, cid: 'cid-c', name: 'Reading list', cardUris: [] }],
    cards: new Map(),
    loose: [],
  } as unknown as SembleLibrary;
});

describe('adding to your collection', () => {
  it('makes your card of a page first, with a plain short description, and Undo takes both away', async () => {
    const node = addNode(link('https://example.com/a'), { x: 0, y: 0 });
    await addToCollection(COL, node.id);
    expect(writes()).toEqual(['createRecord network.cosmik.card', 'createRecord network.cosmik.collectionLink']);
    expect(library.semble!.collections[0].cardUris).toHaveLength(1);
    notice.current!.action!.run();
    await settle();
    await settle();
    expect(writes().slice(2)).toEqual(['deleteRecord network.cosmik.collectionLink', 'deleteRecord network.cosmik.card']);
    expect(library.semble!.collections[0].cardUris).toEqual([]);
  });

  it('leaves no card behind when the link can’t be written', async () => {
    failLink = true;
    const node = addNode(link('https://example.com/a'), { x: 0, y: 0 });
    await addToCollection(COL, node.id);
    expect(writes()).toEqual(['createRecord network.cosmik.card', 'createRecord network.cosmik.collectionLink', 'deleteRecord network.cosmik.card']);
    expect(library.semble!.cards.size).toBe(0);
    expect(notice.current?.text).toMatch(/Couldn’t change the collection/);
  });

  it('collects a card of yours made since the library was read as it is, without copying it', async () => {
    const node = addNode(recordRef(`at://${ME}/network.cosmik.card/new`), { x: 0, y: 0 });
    await addToCollection(COL, node.id);
    expect(writes()).toEqual(['createRecord network.cosmik.collectionLink']);
    expect((calls[0].body.record as { card: { uri: string } }).card.uri).toBe(`at://${ME}/network.cosmik.card/new`);
  });

  it('makes one card of a page added to two collections at once', async () => {
    library.semble!.collections.push({ uri: `at://${ME}/network.cosmik.collection/d`, cid: 'cid-d', name: 'Other', cardUris: [] });
    const node = addNode(link('https://example.com/a'), { x: 0, y: 0 });
    await Promise.all([addToCollection(COL, node.id), addToCollection(`at://${ME}/network.cosmik.collection/d`, node.id)]);
    expect(writes().filter((w) => w.endsWith('network.cosmik.card'))).toHaveLength(1);
  });
});

describe('removing from your collection', () => {
  it('says so, and deletes nothing, when none of your links puts it there', async () => {
    const card = `at://${ME}/network.cosmik.card/k`;
    library.semble!.collections[0].cardUris = [card];
    await removeFromCollection(COL, [card]);
    expect(writes()).toEqual([]);
    expect(library.semble!.collections[0].cardUris).toEqual([card]);
    expect(notice.current?.text).toMatch(/none of your links/);
  });

  it('deletes your link and puts it back on Undo', async () => {
    const card = `at://${ME}/network.cosmik.card/k`;
    library.semble!.collections[0].cardUris = [card];
    links = [{ uri: `at://${ME}/network.cosmik.collectionLink/l1`, cid: 'x', value: { collection: { uri: COL }, card: { uri: card } } }];
    await removeFromCollection(COL, [card]);
    expect(writes()).toEqual(['deleteRecord network.cosmik.collectionLink']);
    expect(library.semble!.collections[0].cardUris).toEqual([]);
    notice.current!.action!.run();
    await settle();
    await settle();
    expect(calls.at(-1)).toMatchObject({ nsid: 'com.atproto.repo.putRecord', body: { rkey: 'l1' } });
    expect(library.semble!.collections[0].cardUris).toEqual([card]);
  });
});

describe('a group that was a collection’s frame', () => {
  it('takes the collection’s name, so the next save keeps it, but never over a name of yours', () => {
    const g = addNode({ $type: GROUP }, { x: 0, y: 0 });
    g.fromCollection = COL;
    nameMigratedGroup(g.id, 'Reading list');
    expect(board.canvas!.nodes[0].content).toEqual({ $type: GROUP, label: 'Reading list' });
    expect(board.canvas!.nodes[0].fromCollection).toBeUndefined();
    const named = addNode({ $type: GROUP, label: 'Mine' }, { x: 0, y: 0 });
    named.fromCollection = COL;
    nameMigratedGroup(named.id, 'Reading list');
    expect(board.canvas!.nodes[1].content).toEqual({ $type: GROUP, label: 'Mine' });
  });
});
