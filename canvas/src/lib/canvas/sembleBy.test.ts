// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const repo = new Map<string, Record<string, unknown>>();
const calls: string[] = [];
let made = 0;
let offline = false;
vi.mock('../atproto/xrpc', async (orig) => {
  const real = await orig<typeof import('../atproto/xrpc')>();
  return {
    ...real,
    xrpcGet: async (_s: unknown, m: string, p: { repo: string; collection: string; rkey: string }) => {
      if (m.endsWith('listRecords')) {
        if (offline) throw new Error('offline');
        return { records: [...repo].map(([uri, value]) => ({ uri, cid: 'c', value })) };
      }
      const value = repo.get(`at://${p.repo}/${p.collection}/${p.rkey}`);
      if (!value) throw new real.XrpcError(400, 'RecordNotFound', 'gone');
      return { cid: 'c', value };
    },
    xrpcPost: async (_s: unknown, m: string, b: { repo: string; collection: string; rkey: string; record: Record<string, unknown>; writes?: { $type: string; collection: string; rkey?: string; value?: Record<string, unknown> }[] }) => {
      calls.push(m.split('.').pop()!);
      const uri = `at://${b.repo}/${b.collection}/${b.rkey ?? `new${++made}`}`;
      if (m.endsWith('applyWrites')) {
        for (const w of b.writes!) {
          if (w.$type.endsWith('#delete')) repo.delete(`at://${b.repo}/${w.collection}/${w.rkey}`);
          else repo.set(`at://${b.repo}/${w.collection}/new${++made}`, w.value!);
        }
      } else if (m.endsWith('deleteRecord')) repo.delete(uri);
      else repo.set(uri, b.record);
      return { uri };
    },
  };
});

import { auth } from '../atproto/auth.svelte';
import type { PageConnection } from '../sources/sembleConnections';
import { SETTLE_MS, undo } from './history.svelte';
import { emptyCanvas, LINK } from './model';
import { fromMarkdown } from '../sources/articleBody';
import { parseNote, serializeNote } from '../notes/markdown';
import { fromRecord, toRecord } from './record';
import { joinAs, plainNote } from './sembleLinks.svelte';
import { semblePlain, shareEdge, shareState, syncEdge, unshareEdge, wordsLocked } from './share.svelte';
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
  offline = false;
  board.visibility = 'private';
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

  it('can be edited, and keeps no address an older build could delete', () => {
    expect(edge()).toMatchObject({ sembleBy: ME, sembleAt: at });
    expect(edge()).not.toHaveProperty('semble');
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
    expect(calls).toEqual(['applyWrites']);
    expect([...repo.values()]).toEqual([expect.objectContaining({ connectionType: 'OPPOSES', note: 'both', createdAt: at, extra: 1 })]);
  });

  it('stays on Semble when removed, and undo brings it back editable', async () => {
    await settle();
    updateEdge(edge().id, { connectionType: 'OPPOSES' });
    syncEdge(edge().id, 'type');
    await settle();
    calls.length = 0;
    removeEdge(edge().id);
    await settle();
    expect(calls).toEqual([]);
    undo();
    updateEdge(edge().id, { note: 'again' });
    syncEdge(edge().id, 'note');
    await settle();
    expect([...repo.values()]).toEqual([expect.objectContaining({ connectionType: 'OPPOSES', note: 'again' })]);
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

  it('sends a note still being typed when it leaves the canvas, or another canvas opens', async () => {
    updateEdge(edge().id, { note: 'one' });
    syncEdge(edge().id, 'note');
    removeEdge(edge().id);
    await vi.advanceTimersByTimeAsync(10);
    expect(repo.get(MINE)!.note).toBe('one');
    joinAs(a, b, conn(ME));
    updateEdge(edge().id, { note: 'two' });
    syncEdge(edge().id, 'note');
    board.canvas = emptyCanvas('other');
    await settle();
    expect(repo.get(MINE)!.note).toBe('two');
  });

  it('keeps a note that failed to save for the next change', async () => {
    offline = true;
    updateEdge(edge().id, { note: 'kept' });
    syncEdge(edge().id, 'note');
    await settle();
    expect(shareState.get(edge().id)?.state).toBe('error');
    offline = false;
    updateEdge(edge().id, { connectionType: 'OPPOSES' });
    syncEdge(edge().id, 'type');
    await settle();
    expect([...repo.values()]).toEqual([expect.objectContaining({ connectionType: 'OPPOSES', note: 'kept' })]);
  });

  it("doesn't call it private when its record can't be found", async () => {
    repo.clear();
    await unshareEdge(edge().id);
    expect(edge().sembleBy).toBe(ME);
    expect(shareState.get(edge().id)?.state).toBe('error');
  });

  it("on a shared canvas, only writes to a record between these cards' pages", async () => {
    board.visibility = 'shared';
    repo.set(MINE, { source: 'https://elsewhere.com/', target: 'https://b.com/', note: 'untouched', createdAt: at });
    updateEdge(edge().id, { note: 'x' });
    syncEdge(edge().id, 'note');
    await settle();
    expect(repo.get(MINE)!.note).toBe('untouched');
    repo.set(MINE, { source: 'https://a.com', target: 'https://b.com/', createdAt: at });
    syncEdge(edge().id, 'note');
    await settle();
    expect(repo.get(MINE)!.note).toBe('x');
  });
});

it('tells apart two of yours made at the same moment', async () => {
  const other = `at://${ME}/network.cosmik.connection/other`;
  repo.set(MINE, { source: 'https://a.com/', target: 'https://b.com/', createdAt: at });
  repo.set(other, { source: 'https://c.com/', target: 'https://b.com/', createdAt: at });
  joinAs(a, b, conn(ME));
  updateEdge(edge().id, { note: 'here' });
  syncEdge(edge().id, 'note');
  await settle();
  expect(repo.get(MINE)!.note).toBe('here');
  expect(repo.get(other)).not.toHaveProperty('note');
});

it("keeps Semble's plain text the same through the note editor and back", () => {
  for (const t of ['__init__ and *x*', 'C:\\[x] C:\\*new', '[lbl](url) a|b', '# not a title\n- nor a list\n1. or this', 'Title\n---', 'see https://x.org/a_b_c. ok', 'List<T> &amp; <b>', 'two\n\nparagraphs'])
    expect(semblePlain(serializeNote(parseNote(plainNote(t))))).toBe(t);
  expect(fromMarkdown(plainNote('# a'), { note: true })).toHaveLength(1);
});
