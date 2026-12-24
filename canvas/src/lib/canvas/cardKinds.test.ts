// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const payloadFromInput = vi.hoisted(() => vi.fn());
vi.mock('../links/fromInput', async (orig) => ({ ...(await orig<typeof import('../links/fromInput')>()), payloadFromInput }));

import { auth } from '../atproto/auth.svelte';
import { library } from '../library.svelte';
import type { ArticleSummary } from '../sources/longform';
import type { CardSummary, SembleLibrary } from '../sources/semble';
import { cardKinds, lookUpKinds, swapCard } from './cardKinds.svelte';
import { collectable } from './collections.svelte';
import { undo } from './history.svelte';
import { emptyCanvas, link, note, recordRef, spaceRecordRef, type NodeContent } from './model';
import { seed, seedLink } from './resolve.svelte';
import { sembleEnd } from './share.svelte';
import { addEdge, addNode, attachNote, board, findNode, updateNode } from './store.svelte';

const ME = 'did:plc:me';
const SAVE = `at:space/${ME}/app.skyreader.space.saved/self/${ME}/app.skyreader.feed.saved/s1`;
const MINE = `at://${ME}/network.cosmik.card/c1`;
const THEIRS = 'at://did:plc:them/network.cosmik.card/c9';
let page = '';
let n = 0;

const semble = (uri: string, url: string): CardSummary => ({ uri, cid: `cid-${uri}`, kind: 'url', url, title: 'T' });
const put = (content: NodeContent) => addNode(content, { x: 10, y: 20 }, { w: 260, h: 170 });
const kinds = (id: string) => cardKinds(findNode(id)!).map((k) => k.kind);
const swap = (id: string, kind: string) => swapCard(id, cardKinds(findNode(id)!).find((k) => k.kind === kind)!);
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  // A page of its own each time: what a page turned out to be is kept for the session.
  page = `https://example.com/post-${++n}`;
  seedLink(page, { url: page });
  payloadFromInput.mockReset().mockResolvedValue({ kind: 'link', url: page });
  board.rkey = null;
  board.canvas = emptyCanvas('t');
  auth.current = { status: 'signedIn', did: ME, handle: 'me.test' } as typeof auth.current;
  const save = { url: page, title: 'T', savedAt: '2026-12-01T00:00:00Z' };
  library.bookmarks = null;
  library.saves = [{ uri: SAVE, rkey: 's1', value: save }];
  seed(SAVE, { type: 'save', save });
  const card = semble(MINE, `${page}/?utm_source=x`);
  library.semble = { collections: [], cards: new Map([[MINE, card]]), loose: [] } as SembleLibrary;
  seed(MINE, { type: 'card', card });
  seed(THEIRS, { type: 'card', card: semble(THEIRS, page) });
});

describe('cardKinds', () => {
  it('offers your save, your Semble card and the link of the same page, however its address is spelled', () => {
    for (const c of [spaceRecordRef(SAVE), recordRef(MINE), link(page)]) expect(kinds(put(c).id)).toEqual(['save', 'card', 'link']);
  });

  it('offers your bookmark of the page, which swaps both ways', () => {
    const uri = `at://${ME}/community.lexicon.bookmarks.bookmark/b1`;
    const bookmark = { uri, cid: 'cid-b1', subject: `${page}/`, url: `${page}/`, tags: [] };
    library.bookmarks = [bookmark];
    seed(uri, { type: 'bookmark', bookmark });
    const { id } = put(recordRef(MINE));
    expect(kinds(id)).toEqual(['save', 'card', 'bookmark', 'link']);
    swap(id, 'bookmark');
    expect(findNode(id)!.content).toMatchObject({ uri });
    // It's still that page to Semble.
    expect(sembleEnd(findNode(id))).toBe(`${page}/`);
    expect(collectable(findNode(id))?.page?.url).toBe(`${page}/`);
    expect(kinds(id)).toEqual(['save', 'card', 'bookmark', 'link']);
  });

  it('offers nothing for a note, or beyond itself for a link that is nothing else', () => {
    expect(kinds(put(note('hi')).id)).toEqual([]);
    expect(kinds(put(link('https://other.example/')).id)).toEqual(['link']);
  });

  it('adds the record the page turns out to be, once looked up', async () => {
    const uri = 'at://did:plc:them/site.standard.document/d1';
    seed(uri, { type: 'article', article: { uri, title: 'A', url: 'https://blog.example/other-address', blocks: [] } as unknown as ArticleSummary });
    payloadFromInput.mockResolvedValue({ kind: 'record', uri, cid: 'cid-d1' });
    const { id } = put(spaceRecordRef(SAVE));
    lookUpKinds(findNode(id)!);
    lookUpKinds(findNode(id)!);
    await flush();
    expect(payloadFromInput).toHaveBeenCalledTimes(1);
    expect(kinds(id)).toEqual(['save', 'card', 'article', 'link']);
    // The article gives another address, but the card can still go back.
    swap(id, 'article');
    expect(kinds(id)).toContain('save');
  });
});

describe('what isn’t offered', () => {
  const article = (uri: string, url?: string) => {
    seed(uri, { type: 'article', article: { uri, title: 'A', url, blocks: [] } as unknown as ArticleSummary });
    payloadFromInput.mockResolvedValue({ kind: 'record', uri });
  };

  it('a save of another route of the same app; tracking parameters don’t matter', () => {
    library.saves[0].value.url = 'https://app.example/#/post/1';
    expect(kinds(put(link('https://app.example/#/post/2')).id)).toEqual(['link']);
    library.saves[0].value.url = 'https://a.example/p?fbclid=1';
    expect(kinds(put(link('https://a.example/p')).id)).toEqual(['save', 'link']);
  });

  it('an article with no address, or only its site’s front page', async () => {
    for (const [i, url] of [undefined, 'https://example.com/'].entries()) {
      page = `${page}-${i}`;
      article(`at://did:plc:them/site.standard.document/no${i}`, url);
      const { id } = put(link(page));
      lookUpKinds(findNode(id)!);
      await flush();
      expect(kinds(id)).toEqual(['link']);
    }
  });

  it('your save, on another member’s card', () => {
    const { id } = put(link(page));
    updateNode(id, { by: 'did:plc:them' });
    expect(kinds(id)).toEqual(['card', 'link']);
  });

  it('nothing for good after a lookup that failed: the next one asks again', async () => {
    const { id } = put(spaceRecordRef(SAVE));
    payloadFromInput.mockRejectedValueOnce(new Error('offline'));
    lookUpKinds(findNode(id)!);
    await flush();
    lookUpKinds(findNode(id)!);
    expect(payloadFromInput).toHaveBeenCalledTimes(2);
  });
});

describe('swapCard', () => {
  it('changes what the card is and its size, and keeps its place, colour, notes and connections; undo puts it back', () => {
    const other = put(note('x'));
    const { id } = put(recordRef(MINE));
    updateNode(id, { color: 'blue' });
    attachNote(id);
    addEdge(id, other.id);
    // A press on the picker starts a step of its own.
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(new Event('pointerup'));
    swap(id, 'save');
    expect(findNode(id)).toMatchObject({ x: 10, y: 20, w: 320, h: 340, color: 'blue', content: spaceRecordRef(SAVE) });
    expect(findNode(id)!.notes).toHaveLength(1);
    expect(board.canvas!.edges).toHaveLength(1);
    undo();
    expect(findNode(id)).toMatchObject({ w: 260, h: 170, color: 'blue', content: recordRef(MINE) });
  });

  it('keeps the card’s size preset', () => {
    const { id } = put(recordRef(MINE));
    updateNode(id, { preset: 'small' });
    swap(id, 'save');
    expect(findNode(id)).toMatchObject({ preset: 'small', w: 280, h: 60 });
  });

  it('goes back to someone else’s Semble card it came from, not to yours', () => {
    const { id } = put(recordRef(THEIRS));
    swap(id, 'link');
    swap(id, 'save');
    swap(id, 'card');
    expect(findNode(id)!.content).toEqual(recordRef(THEIRS));
  });
});
