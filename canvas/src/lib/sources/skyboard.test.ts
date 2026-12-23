import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicRecord } from '../atproto/identity';

/** The network: each repo's records by address, and the repos whose server is down. */
let records: Record<string, Record<string, unknown>> = {};
let down = new Set<string>();
/** Repos whose server never answers, and records a server lists that aren't its own. */
let hung = new Set<string>();
let forged: Record<string, PublicRecord[]> = {};

vi.mock('../atproto/identity', () => ({
  resolveHandle: async (h: string) => (h === 'owner.test' ? OWNER : h),
  getPublicRecord: async (uri: string) => {
    if (down.has(uri.split('/')[2])) throw new Error('HTTP 500');
    if (!records[uri]) throw new Error('Record not found');
    return { uri, cid: 'c', value: records[uri] };
  },
  listPublicRecords: async (did: string, collection: string) => {
    if (hung.has(did)) return new Promise(() => {});
    if (down.has(did)) throw new Error('HTTP 500');
    const own = Object.entries(records)
      .filter(([u]) => u.startsWith(`at://${did}/${collection}/`))
      .map(([uri, value]) => ({ uri, cid: 'c', value }) as PublicRecord);
    return [...own, ...(forged[`${did} ${collection}`] ?? [])];
  },
}));

import { boardUrl, loadSkyboardLibrary, orderToPosition, READ_MS, readBoard, readTask, summarizeBoard } from './skyboard';

const OWNER = 'did:plc:owner';
const FRIEND = 'did:plc:friend';
const STRANGER = 'did:plc:stranger';
const BOARD = `at://${OWNER}/dev.skyboard.board/b`;
const at = (did: string, kind: string, rkey: string) => `at://${did}/dev.skyboard.${kind}/${rkey}`;
const day = (n: number) => `2026-03-0${n}T00:00:00.000Z`;

function task(did: string, rkey: string, more: Record<string, unknown> = {}) {
  const uri = at(did, 'task', rkey);
  records[uri] = { title: rkey, columnId: 'todo', boardUri: BOARD, position: 'a0', createdAt: day(1), ...more };
  return uri;
}
function op(did: string, rkey: string, target: string, fields: Record<string, unknown>, createdAt = day(2)) {
  records[at(did, 'op', rkey)] = { targetTaskUri: target, boardUri: BOARD, fields, createdAt };
}
const read = () => readBoard(BOARD, true);
const shape = async () => Object.fromEntries((await read()).columns.map((c) => [c.name, c.uris.map((u) => u.split('/').pop())]));

beforeEach(() => {
  down = new Set();
  hung = new Set();
  forged = {};
  records = {
    [BOARD]: {
      name: 'Plans',
      columns: [
        { id: 'done', name: 'Done', order: 1 },
        { id: 'todo', name: 'To do', order: 0 },
      ],
      labels: [{ id: 'l1', name: 'bug', color: '#ef4444' }],
      createdAt: day(1),
    },
    [at(OWNER, 'trust', 't')]: { trustedDid: FRIEND, boardUri: BOARD, createdAt: day(1) },
  };
});

describe('a board', () => {
  it('lists columns in order, with tasks by position where their changes put them', async () => {
    const a = task(OWNER, 'a', { position: 'a1' });
    task(OWNER, 'b', { position: 'Zz' });
    const c = task(FRIEND, 'c');
    op(FRIEND, 'o1', a, { columnId: 'done' });
    op(OWNER, 'o2', c, { position: 'a2' });
    expect(await shape()).toEqual({ 'To do': ['b', 'c'], Done: ['a'] });
  });

  it('takes the latest change to each field, whatever order they come in', async () => {
    const a = task(OWNER, 'a', { description: 'first' });
    op(OWNER, 'o1', a, { title: 'newest' }, day(4));
    op(FRIEND, 'o2', a, { title: 'older', columnId: 'done', description: '', labelIds: ['l1', 'gone'] }, day(3));
    const t = (await read()).tasks.get(a);
    expect(t).toMatchObject({ title: 'newest', column: 'Done', labels: [{ name: 'bug', color: '#ef4444' }], board: { uri: BOARD, name: 'Plans' } });
    expect(t?.description).toBeUndefined();
  });

  it('ignores strangers: their tasks, and their changes to others’ tasks', async () => {
    const a = task(OWNER, 'a');
    task(STRANGER, 'spam');
    op(STRANGER, 'o', a, { title: 'defaced' });
    // Someone else's say-so isn't the owner's.
    records[at(FRIEND, 'trust', 't')] = { trustedDid: STRANGER, boardUri: BOARD, createdAt: day(1) };
    expect(await shape()).toEqual({ 'To do': ['a'], Done: [] });
  });

  it('shows a stranger’s approved task, with their own changes to it, only while the board is open', async () => {
    const s = task(STRANGER, 's');
    task(STRANGER, 'waiting');
    op(STRANGER, 'o', s, { columnId: 'done' });
    records[at(OWNER, 'approval', 'x')] = { targetUri: s, boardUri: BOARD, createdAt: day(2) };
    expect(await shape()).toEqual({ 'To do': [], Done: [] });
    records[BOARD].open = true;
    expect(await shape()).toEqual({ 'To do': [], Done: ['s'] });
  });

  it('skips malformed records, and keeps tasks whose column is gone', async () => {
    const a = task(OWNER, 'a', { columnId: 'deleted' });
    task(OWNER, 'bad', { title: 7 });
    op(OWNER, 'o', a, { title: { evil: true } });
    expect(await shape()).toEqual({ 'To do': [], Done: [], 'No column': ['a'] });
  });

  it('says so when someone’s server is down, and fails when it’s the owner’s', async () => {
    task(OWNER, 'a');
    expect((await read()).partial).toBe(false);
    down.add(FRIEND);
    expect(await read()).toMatchObject({ partial: true, columns: [{ uris: [at(OWNER, 'task', 'a')] }, { uris: [] }] });
    down.add(OWNER);
    await expect(read()).rejects.toThrow('HTTP 500');
  });

  it('takes who wrote a record from the repo it was asked of, not the address the server gives', async () => {
    const a = task(OWNER, 'a');
    const fake = (uri: string, value: unknown) => ({ uri, cid: 'c', value }) as PublicRecord;
    forged[`${FRIEND} dev.skyboard.op`] = [fake(at(OWNER, 'op', 'x'), { targetTaskUri: a, boardUri: BOARD, fields: { title: 'forged' }, createdAt: day(5) }), fake(at(FRIEND, 'op', 'n'), null)];
    forged[`${FRIEND} dev.skyboard.task`] = [fake('at://did:plc:victim/app.bsky.feed.post/1', { title: 'x', columnId: 'todo', boardUri: BOARD, createdAt: day(1) })];
    const b = await read();
    expect([...b.tasks.values()].map((t) => t.title)).toEqual(['a']);
  });

  it('doesn’t wait forever for a server that never answers', async () => {
    const a = task(OWNER, 'a');
    hung.add(FRIEND);
    vi.useFakeTimers();
    const reading = read();
    await vi.advanceTimersByTimeAsync(READ_MS);
    vi.useRealTimers();
    const b = await reading;
    expect(b.partial).toBe(true);
    expect(b.tasks.get(a)?.partial).toBe(true);
  });

  it('is open, on an old board, when a rule lets anyone in', () => {
    const open = (value: Record<string, unknown>) => summarizeBoard({ uri: BOARD, cid: 'c', value }).open;
    expect(open({ permissions: { rules: [{ scope: 'anyone' }] } })).toBe(true);
    expect(open({ open: false, permissions: { rules: [{ scope: 'anyone' }] } })).toBe(false);
    expect(open({})).toBe(false);
  });

  it('keeps one column and label of each id', () => {
    const twice = [{ id: 'x', name: 'one', order: 0 }, { id: 'x', name: 'two', order: 1 }];
    const b = summarizeBoard({ uri: BOARD, cid: 'c', value: { columns: twice, labels: twice } });
    expect([b.columns.length, b.labels.length, b.columns[0].name]).toEqual([1, 1, 'one']);
  });

  it('is found by its owner’s handle too', async () => {
    task(OWNER, 'a');
    expect((await readBoard('at://owner.test/dev.skyboard.board/b', true)).board.uri).toBe(BOARD);
  });
});

describe('a task', () => {
  it('is shown as its board has it now', async () => {
    const a = task(OWNER, 'a');
    op(OWNER, 'o', a, { columnId: 'done', title: 'Renamed' });
    await read();
    expect(await readTask(a)).toMatchObject({ title: 'Renamed', column: 'Done' });
  });

  it('is an error, not its first wording, while its board can’t be read', async () => {
    const f = task(FRIEND, 'f');
    await readBoard(BOARD, true);
    down.add(OWNER);
    await readBoard(BOARD, true).catch(() => {});
    await expect(readTask(f)).rejects.toThrow('HTTP 500');
    down.delete(OWNER);
    expect(await readTask(f)).toMatchObject({ column: 'To do' });
  });

  it('claims no column when the board is gone or doesn’t show it', async () => {
    const w = task(STRANGER, 'w');
    await read();
    expect((await readTask(w)).column).toBeUndefined();
    const lost = task(OWNER, 'lost', { boardUri: at(OWNER, 'board', 'gone') });
    expect(await readTask(lost)).toMatchObject({ title: 'lost', column: undefined, board: undefined });
  });
});

it('places old numbered tasks as Skyboard does', () => {
  // From fractional-indexing's generateKeyBetween, applied n + 1 times.
  expect([undefined, 0, 1, 10, 61, 62, 63, 3905, 3906, -4].map(orderToPosition)).toEqual(['a0', 'a0', 'a1', 'aA', 'az', 'b00', 'b01', 'bzz', 'c000', 'a0']);
});

it('only takes plain hex label colours', () => {
  const b = summarizeBoard({ uri: BOARD, cid: 'c', value: { labels: [{ id: '1', name: 'x', color: 'url(https://evil.test)' }], columns: 'no' } });
  expect(b).toMatchObject({ name: 'Untitled board', columns: [], labels: [{ name: 'x', color: undefined }] });
});

it('links to a board’s page', () => {
  expect(boardUrl(BOARD)).toBe(`https://skyboard.dev/board/${OWNER}/b`);
});

it('lists your boards and ones you joined, leaving out what can’t be read', async () => {
  records[at(FRIEND, 'board', 'mine')] = { name: 'Mine', columns: [], createdAt: day(5) };
  records[at(FRIEND, 'trust', '1')] = { trustedDid: OWNER, boardUri: BOARD, createdAt: day(1) };
  records[at(FRIEND, 'trust', '2')] = { trustedDid: STRANGER, boardUri: at(STRANGER, 'board', 'gone'), createdAt: day(1) };
  expect((await loadSkyboardLibrary(FRIEND)).map((b) => b.name)).toEqual(['Mine', 'Plans']);
});
