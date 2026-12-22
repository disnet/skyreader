// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const payloadFromInput = vi.hoisted(() => vi.fn());
vi.mock('../links/fromInput', () => ({ payloadFromInput }));

import { addLink } from '../ui.svelte';
import { cardShowing, embedPlaced, embedRecord } from './embeds.svelte';
import { link, recordRef, type CanvasNode } from './model';
import { board } from './store.svelte';

const DOC = 'at://did:plc:a/site.standard.document/3n4vfs2wwis2p';
const POST = 'at://did:plc:b/app.bsky.feed.post/3kabc';
const card = (id: string, x: number, content: CanvasNode['content']): CanvasNode => ({ id, x, y: 0, w: 300, h: 200, content });

beforeEach(() => {
  board.rkey = 'test';
  board.canvas = { name: 'Test', nodes: [card('post', 0, recordRef(POST))], edges: [] } as unknown as typeof board.canvas;
  payloadFromInput.mockReset();
});
afterEach(() => {
  board.canvas = null;
  board.rkey = null;
});

describe('embedRecord', () => {
  it('takes the record named, or the one an address is plainly of', () => {
    expect(embedRecord('https://a.test/post', DOC)).toBe(DOC);
    expect(embedRecord('https://bsky.app/profile/did:plc:b/post/3kabc')).toBe(POST);
    expect(embedRecord('https://a.test/post')).toBeUndefined();
  });
});

describe('embedPlaced', () => {
  const add = (content: CanvasNode['content']) => board.canvas!.nodes.push(card('there', 800, content));

  it('knows a record’s card, and a link card standing in for a record that’s gone', () => {
    expect(embedPlaced('https://a.test/post', DOC)).toBe(false);
    add(link('https://a.test/post'));
    expect(embedPlaced('https://a.test/post', DOC)).toBe(true);
    board.canvas!.nodes[1].content = recordRef(DOC);
    expect(embedPlaced('https://a.test/post', DOC)).toBe(true);
  });

  it('knows a repo by any of the records its address could be of', () => {
    add(recordRef('at://did:plc:a/sh.tangled.repo/loom'));
    expect(embedPlaced('https://tangled.org/alice.test/loom')).toBe(true);
  });

  it('doesn’t take one person’s profile for another’s', () => {
    add(recordRef('at://did:plc:b/app.bsky.actor.profile/self'));
    expect(embedPlaced('https://bsky.app/profile/alice.test')).toBe(false);
  });

  it('copes with an address that can’t be decoded', () => {
    expect(embedPlaced('https://bsky.app/profile/%25zz/post/3k')).toBe(false);
  });
});

describe('pulling an embed out of a card', () => {
  it('puts it beside the card, joined to it', async () => {
    payloadFromInput.mockResolvedValue({ kind: 'record', uri: DOC });
    const [id] = await addLink(DOC, undefined, { from: 'post' });
    const made = board.canvas!.nodes.find((n) => n.id === id)!;
    expect(made.content).toMatchObject({ uri: DOC });
    expect(made.x).toBeGreaterThanOrEqual(300);
    expect(board.canvas!.edges).toMatchObject([{ from: 'post', to: id }]);
  });

  it('lands where it was dropped', async () => {
    payloadFromInput.mockResolvedValue({ kind: 'link', url: 'https://a.test/post' });
    const [id] = await addLink('https://a.test/post', { x: 900, y: 40 }, { from: 'post' });
    expect(board.canvas!.nodes.find((n) => n.id === id)).toMatchObject({ x: 900, y: 40 });
    expect(board.canvas!.edges).toHaveLength(1);
  });

  it('joins the card already there instead of adding another', async () => {
    board.canvas!.nodes.push(card('doc', 800, recordRef(DOC)));
    payloadFromInput.mockResolvedValue({ kind: 'record', uri: DOC });
    for (let i = 0; i < 2; i++) expect(await addLink(DOC, undefined, { from: 'post' })).toEqual(['doc']);
    expect(board.canvas!.nodes).toHaveLength(2);
    expect(board.canvas!.edges).toHaveLength(1);
  });

  it('falls back to the web address when the record is gone', async () => {
    payloadFromInput.mockRejectedValueOnce(new Error('gone')).mockResolvedValueOnce({ kind: 'link', url: 'https://a.test/post' });
    await addLink(DOC, undefined, { from: 'post', fallback: 'https://a.test/post' });
    expect(cardShowing({ kind: 'link', url: 'https://a.test/post/?utm_source=x' })).toBeTruthy();
  });

  it('does nothing when its card is gone meanwhile', async () => {
    payloadFromInput.mockResolvedValue({ kind: 'link', url: 'https://a.test/post' });
    expect(await addLink('https://a.test/post', undefined, { from: 'gone' })).toEqual([]);
    expect(board.canvas!.nodes).toHaveLength(1);
  });

  it('tells a link card on the canvas from another page', () => {
    board.canvas!.nodes.push(card('l', 800, link('https://a.test/post')));
    expect(cardShowing({ kind: 'link', url: 'https://a.test/post' })?.id).toBe('l');
    expect(cardShowing({ kind: 'link', url: 'https://a.test/other' })).toBeUndefined();
  });
});
