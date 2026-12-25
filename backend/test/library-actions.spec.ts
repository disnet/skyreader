import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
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
    const { archivedAt } = await only();
    expect(Math.abs(archivedAt! - (now - 60_000))).toBeLessThan(5000);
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
  });

  it('leaves another reader’s library alone', async () => {
    const other = await setUp();
    const { body } = await other.send([act('archive', { archived: true }), act('delete')]);
    expect(body.results[0].ok).toBe(false);
    expect(await only()).toMatchObject({ rkey: A, archivedAt: null });
  });
});
