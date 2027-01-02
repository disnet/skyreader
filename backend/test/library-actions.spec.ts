import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as trash from '../src/services/saved-trash';
import * as link from '../src/services/shelf-link';
import { label, save, setUp } from './library-helpers';

// What the shared cases can't say: which names a label goes under, ids and clocks.

const A = '3ksaveaaaaaaa';
const URL_A = `https://example.com/${A}`;
let app: Awaited<ReturnType<typeof setUp>>;
let uri: string;
let n = 0;
beforeEach(async () => {
  app = await setUp();
  uri = `at://${app.did}/app.skyreader.feed.saved/${A}`;
});

const act = (type: string, more: Record<string, unknown> = {}) => ({
  id: `id${++n}`,
  type,
  save: A,
  at: 5000,
  ...more,
});
const only = async () => (await app.library()).saves[0];
/** name → props of the live labels of this kind. */
const under = async (name: string) => {
  const { results } = await env.DB.prepare(
    `SELECT item_key, props FROM item_labels_cache
      WHERE user_did = ? AND label = ? AND deleted_at IS NULL`
  )
    .bind(app.did, name)
    .all<{ item_key: string; props: string }>();
  return Object.fromEntries(results.map((r) => [r.item_key, JSON.parse(r.props)]));
};

describe('the names a save goes by', () => {
  beforeEach(() => save(app.did, A, { record_uri: uri, item_guid: 'guid' }));

  it('files each thing where the web app looks for it', async () => {
    await app.send([
      act('archive', { archived: true }),
      act('shelve', { shelved: true }),
      act('tag', { tag: 't', on: true }),
      act('progress', { paragraphIndex: 1, totalParagraphs: 2 }),
      act('reading', { startedAt: 1 }),
      act('highlight', { highlightId: 'h', highlight: { id: 'h' } }),
    ]);
    expect(Object.keys(await under('archived')).sort()).toEqual([uri, 'guid', URL_A, A].sort());
    expect(Object.keys(await under('kept'))).toEqual(['guid']);
    expect(Object.keys(await under('tagged'))).toEqual([uri]);
    expect(Object.keys(await under('readProgress'))).toEqual([uri]);
    expect(Object.keys(await under('readings'))).toEqual(['guid']);
    expect(Object.keys(await under('highlights'))).toEqual(['guid']);
  });

  it('undoes what was filed under any of them', async () => {
    await label(app.did, URL_A, 'archived', { archivedAt: 1000 });
    await label(app.did, `saved:${A}`, 'tagged', { tags: ['t', 'u'] });
    await label(app.did, 'guid', 'tagged', { tags: ['t'] });
    await label(app.did, A, 'kept', { kept: true });
    await label(app.did, A, 'highlights', { highlights: [{ id: 'h' }, { id: 'i' }] });
    await app.send([
      act('archive', { archived: false }),
      act('tag', { tag: 't', on: false }),
      act('shelve', { shelved: false }),
      act('highlight', { highlightId: 'h', highlight: null }),
    ]);
    expect(await only()).toMatchObject({
      archivedAt: null,
      tags: ['u'],
      shelved: false,
      highlights: [{ id: 'i' }],
    });
  });
});

describe('saves that share a name', () => {
  // A link post: its guid is the page it was posted on, which is saved too.
  const B = '3ksavebbbbbbb';
  const PAGE = 'https://news.example/item?id=1';

  it('keeps each one’s tags and highlights its own', async () => {
    await save(app.did, A, { item_guid: PAGE });
    await save(app.did, B, { url: PAGE, url_normalized: PAGE });
    await label(app.did, PAGE, 'highlights', { highlights: [{ id: 'mine' }] });
    await label(app.did, PAGE, 'tagged', { tags: ['mine'] });
    await app.send([
      act('highlight', { save: B, highlightId: 'new', highlight: { id: 'new' } }),
      act('tag', { save: B, tag: 'mine', on: false }),
    ]);
    const { saves } = await app.library();
    expect(saves.find((s) => s.rkey === A)).toMatchObject({
      tags: ['mine'],
      highlights: [{ id: 'mine' }],
    });
    expect(saves.find((s) => s.rkey === B)).toMatchObject({
      tags: [],
      highlights: [{ id: 'new' }],
    });
  });

  it('pins one to the Desk without the other, and takes off only that one', async () => {
    await save(app.did, A, { item_guid: PAGE });
    await save(app.did, B, { url: PAGE, url_normalized: PAGE });
    const places = async () =>
      Object.fromEntries((await app.library()).saves.map((s) => [s.rkey, s.deskPlace]));
    await app.send([act('desk', { place: 1 })]);
    expect(await places()).toEqual({ [A]: 1, [B]: null });
    await app.send([act('desk', { save: B, place: 2 })]);
    expect(await places()).toEqual({ [A]: 1, [B]: 2 });
    await app.send([act('desk', { save: B, place: null })]);
    expect(await places()).toEqual({ [A]: 1, [B]: null });
  });
});

describe('a save given a new rkey', () => {
  it('still takes what was done to it under an older one', async () => {
    const rekey = (from: string, to: string) =>
      env.DB.prepare('UPDATE saved_articles SET rkey = ? WHERE user_did = ? AND rkey = ?')
        .bind(to, app.did, from)
        .run();
    await save(app.did, A);
    await rekey(A, '3ksavecccccc1');
    await rekey('3ksavecccccc1', '3ksavecccccc2');
    const { body } = await app.send([
      act('tag', { tag: 't', on: true }),
      act('highlight', { highlightId: 'h', highlight: { id: 'h' } }),
    ]);
    expect(body.results).toEqual([{ ok: true }, { ok: true }]);
    expect(await only()).toMatchObject({
      rkey: '3ksavecccccc2',
      tags: ['t'],
      highlights: [{ id: 'h' }],
    });
  });
});

describe('a save made again', () => {
  const rekey = (to: string, savedAt: number) =>
    env.DB.prepare('UPDATE saved_articles SET rkey = ?, saved_at = ? WHERE user_did = ?')
      .bind(to, savedAt, app.did)
      .run();

  it('stays, in the Queue, when an older one was put away', async () => {
    await save(app.did, A);
    await rekey('3ksavecccccc1', 9000);
    const { body } = await app.send([act('archive', { archived: true }), act('delete')]);
    expect(body.results).toEqual([{ ok: true }, { ok: true }]);
    expect(await only()).toMatchObject({ rkey: '3ksavecccccc1', archivedAt: null });
  });

  it('is itself, whatever its rkey once became', async () => {
    await save(app.did, A);
    await rekey('3ksavecccccc1', 1000);
    await app.send([act('delete', { save: '3ksavecccccc1' })]);
    await save(app.did, A);
    await app.send([act('tag', { tag: 't', on: true })]);
    expect(await only()).toMatchObject({ rkey: A, tags: ['t'] });
  });

  it('is not on the Desk because the one deleted before it was', async () => {
    await save(app.did, A, { item_guid: 'guid' });
    await app.send([act('desk', { place: 1 }), act('delete', {})]);
    await save(app.did, '3ksavecccccc1', { item_guid: 'guid', url: URL_A });
    expect((await only()).deskPlace).toBeNull();
  });
});

describe('when something goes wrong', () => {
  beforeEach(() => save(app.did, A));
  afterEach(() => vi.restoreAllMocks());

  it('adds up tags sent at the same moment', async () => {
    const tags = ['a', 'b', 'c', 'd'];
    const answers = await Promise.all(tags.map((tag) => app.send([act('tag', { tag, on: true })])));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200]);
    expect((await only()).tags.sort()).toEqual(tags);
  });

  it('doesn’t do again what it did before it failed', async () => {
    const actions = [
      act('edit', { title: 'Phone' }),
      act('tag', { tag: 't', on: true }),
      act('delete', { save: A }),
    ];
    const failing = vi.spyOn(trash, 'trashSaves').mockRejectedValue(new Error('down'));
    expect((await app.send(actions)).status).toBe(500);
    failing.mockRestore();
    await app.call('PATCH', `/api/saved/${A}`, { title: 'Web' });
    await app.call('DELETE', '/api/labels', { itemKey: A, label: 'tagged' });
    expect((await app.send(actions.slice(0, 2))).body.results).toEqual([
      { ok: true },
      { ok: true },
    ]);
    expect(await only()).toMatchObject({ title: 'Web', tags: [] });
  });

  it('turns down a highlight too big to keep', async () => {
    const highlight = { id: 'h', selector: { exact: 'x'.repeat(100_000) } };
    const { body } = await app.send([
      act('highlight', { highlightId: 'h', highlight }),
      act('archive', { archived: true }),
    ]);
    expect(body.results.map((r: { ok: boolean }) => r.ok)).toEqual([false, true]);
  });

  it('takes a save out of more collections than a statement has parameters', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `3kshelf${String(i).padStart(6, '0')}`);
    await env.DB.batch(
      ids.flatMap((id) => [
        env.DB.prepare(
          `INSERT INTO shelf_collections (user_did, id, name, position, created_at, updated_at)
           VALUES (?, ?, 'c', 0, 1, 1)`
        ).bind(app.did, id),
        env.DB.prepare(
          `INSERT INTO shelf_collection_items (user_did, collection_id, saved_rkey, position, added_at)
           VALUES (?, ?, ?, 0, 1)`
        ).bind(app.did, id, A),
      ])
    );
    expect((await app.send([act('shelve', { shelved: false })])).status).toBe(200);
    expect((await only()).collections).toEqual([]);
  });

  it('reconciles a linked collection once for all that was filed in it', async () => {
    const spy = vi.spyOn(link, 'reconcileShelfLink').mockResolvedValue({} as never);
    const C = '3kshelfaaaaaa';
    await env.DB.prepare(
      `INSERT INTO shelf_collections (user_did, id, name, position, created_at, updated_at, link_provider, link_uri)
       VALUES (?, ?, 'c', 0, 1, 1, 'semble', 'at://did:plc:x/network.cosmik.collection/c')`
    )
      .bind(app.did, C)
      .run();
    const rkeys = ['3ksavebbbbbb1', '3ksavebbbbbb2', '3ksavebbbbbb3'];
    for (const rkey of rkeys) await save(app.did, rkey);
    await app.send(rkeys.map((rkey) => act('collect', { save: rkey, collection: C, on: true })));
    expect((await app.library()).collections[0].saves).toEqual(rkeys);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('sending', () => {
  beforeEach(() => save(app.did, A));

  it('does nothing the second time, whatever has happened since', async () => {
    const add = act('tag', { tag: 't', on: true });
    await app.send([add]);
    await app.call('DELETE', '/api/labels', { itemKey: A, label: 'tagged' });
    expect((await app.send([add])).body.results).toEqual([{ ok: true }]);
    expect((await only()).tags).toEqual([]);
  });

  it('reads times by the clock of the device that sent them', async () => {
    const now = Date.now();
    const fast = 3 * 3_600_000;
    await app.send([act('archive', { archived: true, at: now + fast - 60_000 })], now + fast);
    const startedAt = now + fast - 60_000;
    await app.send([act('reading', { at: startedAt, startedAt })], now + fast);
    const { archivedAt, readings } = await only();
    expect(Math.abs(archivedAt! - (now - 60_000))).toBeLessThan(5000);
    expect(Math.abs(readings[0] - (now - 60_000))).toBeLessThan(5000);
  });

  it('turns down only what it can’t do', async () => {
    const { body } = await app.send([
      null,
      { ...act('archive', { archived: true }), id: undefined },
      act('dance'),
      act('toString'),
      act('collect', { collection: 'x', on: true }),
      act('archive', { archived: true }),
    ]);
    expect(body.results.map((r: { ok: boolean }) => r.ok)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect((await only()).archivedAt).toBe(5000);
  });

  it('takes fifty at a time, from a signed-in reader', async () => {
    expect((await app.send([])).status).toBe(400);
    expect((await app.send(Array(51).fill(act('archive', { archived: true })))).status).toBe(400);
    const { body } = await app.send(
      Array.from({ length: 50 }, () => act('archive', { archived: true }))
    );
    expect(body.results).toHaveLength(50);
    const signedOut = await app.call('POST', '/api/library/actions', { actions: [] }, 'nobody');
    expect(signedOut.status).toBe(401);
  });

  it('leaves another reader’s library alone', async () => {
    const other = await setUp();
    const { body } = await other.send([act('archive', { archived: true }), act('delete')]);
    expect(body.results[0].ok).toBe(false);
    expect(await only()).toMatchObject({ rkey: A, archivedAt: null });
  });
});
