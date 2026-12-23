// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const repo = new Map<string, Record<string, unknown>>();
const calls: string[] = [];
let made = 0;
vi.mock('../atproto/xrpc', async (orig) => {
  const real = await orig<typeof import('../atproto/xrpc')>();
  return {
    ...real,
    xrpcGet: async (_s: unknown, m: string, p: { repo: string; collection: string; rkey: string }) => {
      if (m.endsWith('listRecords')) return { records: [...repo].map(([uri, value]) => ({ uri, value })) };
      const value = repo.get(`at://${p.repo}/${p.collection}/${p.rkey}`);
      if (!value) throw new real.XrpcError(400, 'RecordNotFound', 'gone');
      return { cid: 'c', value };
    },
    xrpcPost: async (_s: unknown, m: string, b: { repo: string; collection: string; rkey: string; record: Record<string, unknown> }) => {
      calls.push(m.split('.').pop()!);
      const uri = `at://${b.repo}/${b.collection}/${b.rkey ?? `new${++made}`}`;
      if (m.endsWith('deleteRecord')) repo.delete(uri);
      else repo.set(uri, b.record);
      return { uri };
    },
  };
});

import { auth } from '../atproto/auth.svelte';
import type { PageConnection } from '../sources/sembleConnections';
import { SETTLE_MS, redo, undo } from './history.svelte';
import { emptyCanvas, LINK } from './model';
import { fromRecord, toRecord } from './record';
import { joinAs } from './sembleLinks.svelte';
import { shareEdge, syncEdge, unshareEdge, wordsLocked } from './share.svelte';
import { addNode, board, historyHooks, removeEdge, updateEdge } from './store.svelte';

const ME = 'did:plc:me';
const MINE = `at://${ME}/network.cosmik.connection/mine`;
const at = '2026-12-01T00:00:00.000Z';
const conn = (did: string): PageConnection => ({
  id: 'semble-uuid',
  type: 'SUPPORTS',
  note: 'as Semble has it',
  createdAt: at,
  curator: { did },
  direction: 'out',
  other: { url: 'https://b.com/' },
});
const edge = () => board.canvas!.edges[0];
const signIn = (semble = true) => (auth.current = { status: 'signedIn', did: ME, handle: 'me', session: {}, semble } as unknown as typeof auth.current);
const settle = () => vi.advanceTimersByTimeAsync(SETTLE_MS + 2000);

let a: string;
let b: string;
beforeEach(async () => {
  vi.useFakeTimers();
  signIn();
  repo.clear();
  calls.length = 0;
  repo.set(MINE, { source: 'at://did:plc:x/network.cosmik.card/1', target: 'https://b.com', connectionType: 'SUPPORTS', note: 'newer', createdAt: at, extra: 1 });
  board.rkey = null; // keeps saving off
  board.canvas = emptyCanvas('t');
  historyHooks.opened();
  a = addNode({ $type: LINK, url: 'https://a.com/' }, { x: 0, y: 0 }).id;
  b = addNode({ $type: LINK, url: 'https://b.com/' }, { x: 0, y: 0 }).id;
  await settle();
});
afterEach(() => {
  vi.useRealTimers();
  auth.current = { status: 'signedOut' };
});

describe("someone else's connection", () => {
  beforeEach(() => joinAs(a, b, conn('did:plc:other')));

  it('is locked, survives a save, and never touches Semble', async () => {
    expect(edge()).toMatchObject({ sembleBy: 'did:plc:other', connectionType: 'SUPPORTS', note: 'as Semble has it' });
    expect(wordsLocked(edge())).toBe('theirs');
    expect(fromRecord(toRecord(board.canvas!)).edges[0].sembleBy).toBe('did:plc:other');
    await shareEdge(edge().id);
    syncEdge(edge().id, 'type');
    await settle();
    removeEdge(edge().id);
    await settle();
    expect(calls).toEqual([]);
    undo();
    expect(wordsLocked(edge())).toBe('theirs');
  });
});

describe('your own connection', () => {
  beforeEach(() => joinAs(a, b, conn(ME)));

  it('takes its words from the record and can be edited', () => {
    expect(edge()).toMatchObject({ sembleBy: ME, semble: MINE, note: 'newer' });
    expect(wordsLocked(edge())).toBeNull();
  });

  it('waits for permission to write to Semble', () => {
    signIn(false);
    expect(wordsLocked(edge())).toBe('grant');
  });

  it('writes a note onto the record, keeping the rest', async () => {
    updateEdge(edge().id, { note: 'mine now' });
    syncEdge(edge().id, 'note');
    await settle();
    expect(calls).toEqual(['putRecord']);
    expect(repo.get(MINE)).toMatchObject({ note: 'mine now', source: 'at://did:plc:x/network.cosmik.card/1', connectionType: 'SUPPORTS', createdAt: at, extra: 1 });
  });

  it('replaces the record for a new type, with a note still being typed', async () => {
    updateEdge(edge().id, { note: 'both' });
    syncEdge(edge().id, 'note');
    updateEdge(edge().id, { connectionType: 'OPPOSES' });
    syncEdge(edge().id, 'type');
    await settle();
    expect(calls).toEqual(['createRecord', 'deleteRecord']);
    expect([...repo.values()]).toEqual([expect.objectContaining({ connectionType: 'OPPOSES', note: 'both', createdAt: at, extra: 1 })]);
    expect(repo.has(edge().semble!)).toBe(true);
  });

  it('stays on Semble when removed, and undo brings back its current record', async () => {
    await settle();
    updateEdge(edge().id, { connectionType: 'OPPOSES' });
    syncEdge(edge().id, 'type');
    await settle();
    calls.length = 0;
    removeEdge(edge().id);
    await settle();
    expect(calls).toEqual([]);
    undo();
    expect(repo.has(edge().semble!)).toBe(true);
    expect(edge().sembleBy).toBe(ME);
    redo();
    expect(board.canvas!.edges).toEqual([]);
  });

  it('becomes an ordinary private connection when made private', async () => {
    await settle();
    await unshareEdge(edge().id);
    expect(repo.size).toBe(0);
    expect(edge()).not.toHaveProperty('sembleBy');
    removeEdge(edge().id);
    await settle();
    undo();
    expect(edge()).not.toHaveProperty('sembleBy');
    expect(edge()).not.toHaveProperty('semble');
  });
});

it("locks your own when its record isn't found", async () => {
  repo.clear();
  await joinAs(a, b, conn(ME));
  expect(wordsLocked(edge())).toBe('missing');
});
