import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { applyHighlightChanges } from '../src/services/highlight-store';
import { libraryPage, type LibraryPage, type LibrarySave } from '../src/services/library-sync';
import type { SaveBacking } from '../src/routes/settings';

const NATIVE: SaveBacking = { provider: 'skyreader' };
let did: string;
let n = 0;
beforeEach(() => {
  did = `did:plc:library${++n}`;
});

const run = (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .run();

const uriOf = (rkey: string) => `at://${did}/app.skyreader.feed.saved/${rkey}`;

async function save(rkey: string, more: Record<string, unknown> = {}) {
  const row = {
    user_did: did,
    rkey,
    record_uri: uriOf(rkey),
    url: `https://example.com/${rkey}`,
    title: rkey,
    saved_at: 1000,
    ...more,
  };
  const columns = Object.keys(row);
  await run(
    `INSERT INTO saved_articles (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ...Object.values(row)
  );
}

async function label(key: string, name: string, props: unknown, at = 1000) {
  await run('INSERT OR IGNORE INTO users (did, handle, pds_url) VALUES (?, ?, ?)', did, did, 'x');
  await run(
    `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, props, created_at, updated_at, client_updated_at)
     VALUES (?, ?, 'article', ?, ?, 1, 1, ?)
     ON CONFLICT(user_did, item_key, label) DO UPDATE SET props = excluded.props,
       client_updated_at = excluded.client_updated_at, deleted_at = NULL`,
    did,
    key,
    name,
    JSON.stringify(props),
    at
  );
}

const collection = (id: string, position = 0) =>
  run(
    `INSERT INTO shelf_collections (user_did, id, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)`,
    did,
    id,
    id,
    position
  );
const file = (id: string, rkey: string, position = 0) =>
  run(
    `INSERT OR IGNORE INTO shelf_collection_items (user_did, collection_id, saved_rkey, position, added_at) VALUES (?, ?, ?, ?, 1)`,
    did,
    id,
    rkey,
    position
  );

const page = (cursor: string | null = null, backing = NATIVE) =>
  libraryPage(env, did, backing, cursor);

/** An app's copy: every page applied as the app would, until there's no more. */
class Copy {
  saves = new Map<string, LibrarySave>();
  collections = new Map<string, string[]>();
  cursor: string | null = null;
  constructor(private backing = NATIVE) {}
  async sync() {
    const pages: LibraryPage[] = [];
    do {
      const next = await page(this.cursor, this.backing);
      if (next.full) {
        this.saves.clear();
        this.collections.clear();
      }
      for (const s of next.saves) this.saves.set(s.rkey, s);
      for (const c of next.collections) this.collections.set(c.id, c.saves);
      for (const rkey of next.removedSaves) this.saves.delete(rkey);
      for (const id of next.removedCollections) this.collections.delete(id);
      this.cursor = next.cursor;
      pages.push(next);
    } while (pages.at(-1)!.more);
    return pages;
  }
}

describe('the whole library', () => {
  it('is empty for a new reader, and up to date', async () => {
    const copy = new Copy();
    const [first] = await copy.sync();
    expect(first).toMatchObject({ full: true, saves: [], collections: [], more: false });
    await save('a');
    expect((await copy.sync())[0]).toMatchObject({ full: false, saves: [{ rkey: 'a' }] });
  });

  it('comes in pages, with saves made before anything was tracked', async () => {
    await run(
      `INSERT INTO saved_articles (user_did, rkey, url, title, saved_at)
       SELECT ?, 'r' || value, 'https://example.com/' || value, 't', 1000
         FROM json_each(?)`,
      did,
      JSON.stringify(Array.from({ length: 450 }, (_, i) => i))
    );
    await run('DELETE FROM library_changes WHERE user_did = ?', did);
    await collection('c');
    const copy = new Copy();
    const pages = await copy.sync();
    expect(pages.map((p) => [p.full, p.saves.length])).toEqual([
      [true, 200],
      [false, 200],
      [false, 50],
    ]);
    expect(copy.saves.size).toBe(450);
    expect([...copy.collections.keys()]).toEqual(['c']);
    expect((await copy.sync())[0]).toMatchObject({ saves: [], collections: [], more: false });
  });

  it('misses nothing that changes while it is being sent', async () => {
    for (let i = 0; i < 201; i++) await save(`r${i}`);
    const copy = new Copy();
    const first = await page();
    await collection('late');
    copy.cursor = first.cursor;
    for (const s of first.saves) copy.saves.set(s.rkey, s);
    await run('DELETE FROM saved_articles WHERE user_did = ? AND rkey = ?', did, 'r0');
    await label(uriOf('r1'), 'archived', { archivedAt: 5 });
    await copy.sync();
    expect(copy.saves.has('r0')).toBe(false);
    expect(copy.saves.get('r1')!.archivedAt).toBe(5);
    expect(copy.saves.size).toBe(200);
  });

  it('starts again for a cursor it doesn’t know', async () => {
    await save('a');
    for (const cursor of ['', 'nonsense', '2.5', '1.x']) {
      expect(await page(cursor)).toMatchObject({ full: true, saves: [{ rkey: 'a' }] });
    }
  });

  it('ends a page early when its saves are big', async () => {
    const long = { highlights: [{ id: 'h', note: 'x'.repeat(200_000) }] };
    for (let i = 0; i < 60; i++) {
      await save(`big${i}`);
      await label(uriOf(`big${i}`), 'highlights', long);
    }
    const copy = new Copy();
    const pages = await copy.sync();
    expect(pages.length).toBeGreaterThan(1);
    expect(copy.saves.size).toBe(60);
    // And the same in what changed.
    await run(`UPDATE saved_articles SET title = 'new' WHERE user_did = ?`, did);
    expect((await copy.sync()).length).toBeGreaterThan(1);
    expect([...copy.saves.values()].every((s) => s.title === 'new')).toBe(true);
  });
});

describe('what changed', () => {
  const synced = async () => {
    const copy = new Copy();
    await copy.sync();
    return copy;
  };

  it('is only what changed, however it was written', async () => {
    for (const rkey of ['a', 'b', 'c', 'd']) await save(rkey);
    const copy = await synced();
    // No stamp of any kind on these.
    await run(`UPDATE saved_articles SET word_count = 9 WHERE user_did = ? AND rkey = 'a'`, did);
    await run(`DELETE FROM saved_articles WHERE user_did = ? AND rkey = 'b'`, did);
    await label(uriOf('c'), 'tagged', { tags: ['t'] });
    const [changes] = await copy.sync();
    expect(changes.saves.map((s) => s.rkey).sort()).toEqual(['a', 'c']);
    expect(changes.removedSaves).toEqual(['b']);
    expect(copy.saves.get('a')!.wordCount).toBe(9);
    expect(copy.saves.get('c')!.tags).toEqual(['t']);
  });

  it('is sent once however often it changed, as it is now', async () => {
    await save('a');
    const copy = await synced();
    for (let i = 0; i < 5; i++) {
      await label(uriOf('a'), 'readProgress', {
        paragraphIndex: i,
        totalParagraphs: 9,
        lastReadAt: i,
      });
    }
    const [changes] = await copy.sync();
    expect(changes.saves).toHaveLength(1);
    expect(changes.saves[0].progress).toEqual({
      paragraphIndex: 4,
      totalParagraphs: 9,
      lastReadAt: 4,
    });
  });

  it('says nothing about feed items, read marks, or another reader', async () => {
    await save('a');
    const copy = await synced();
    await label('https://feed.example/item', 'archived', {});
    await label(uriOf('a'), 'read', { readAt: 1 });
    await run(
      `INSERT INTO saved_articles (user_did, rkey, url, saved_at) VALUES ('did:plc:else', 'a', 'https://x.example', 1)`
    );
    expect((await copy.sync())[0]).toMatchObject({ saves: [], removedSaves: [], more: false });
  });

  it('has a label taken off, and a save removed then put back', async () => {
    await save('a');
    await label(uriOf('a'), 'archived', { archivedAt: 5 });
    const copy = await synced();
    await run('UPDATE item_labels_cache SET deleted_at = 9 WHERE user_did = ?', did);
    await copy.sync();
    expect(copy.saves.get('a')!.archivedAt).toBeNull();
    await run('DELETE FROM saved_articles WHERE user_did = ?', did);
    await save('a');
    expect((await copy.sync())[0]).toMatchObject({ saves: [{ rkey: 'a' }], removedSaves: [] });
  });

  it('has a save made by INSERT OR IGNORE, which quiets a trigger’s OR clauses', async () => {
    await save('a');
    const copy = await synced();
    await run(`UPDATE saved_articles SET title = 'x' WHERE user_did = ?`, did);
    await copy.sync();
    await run('DELETE FROM saved_articles WHERE user_did = ?', did);
    await run(
      `INSERT OR IGNORE INTO saved_articles (user_did, rkey, url, title, saved_at) VALUES (?, 'a', 'https://x.example', 'again', 1)`,
      did
    );
    await copy.sync();
    expect(copy.saves.get('a')!.title).toBe('again');
  });

  it('has the old rkey removed when a save is given a new one', async () => {
    await save('a');
    const copy = await synced();
    await run(`UPDATE saved_articles SET rkey = 'b' WHERE user_did = ?`, did);
    await copy.sync();
    expect([...copy.saves.keys()]).toEqual(['b']);
  });

  it('has a label written again with only a newer time', async () => {
    await save('a', { item_guid: 'guid' });
    await label('guid', 'kept', { kept: true }, 1);
    await label(uriOf('a'), 'kept', { kept: false }, 2);
    const copy = await synced();
    expect(copy.saves.get('a')!.shelved).toBe(false);
    await label('guid', 'kept', { kept: true }, 3);
    await copy.sync();
    expect(copy.saves.get('a')!.shelved).toBe(true);
  });

  it('has a highlight changed one at a time', async () => {
    await save('a', { item_guid: 'guid' });
    await label('guid', 'tagged', { tags: ['t'] });
    const copy = await synced();
    const highlight = { id: 'h', selector: { exact: 'words' } };
    await applyHighlightChanges(env, did, [
      { id: 'h', itemKey: 'guid', itemType: 'article', highlight, at: 5 },
    ]);
    await copy.sync();
    expect(copy.saves.get('a')!.highlights).toEqual([highlight]);
    await applyHighlightChanges(env, did, [
      { id: 'h', itemKey: 'guid', itemType: 'article', highlight: null, at: 6 },
    ]);
    await copy.sync();
    expect(copy.saves.get('a')).toMatchObject({ highlights: [], tags: ['t'] });
  });
});

describe('one save under several names', () => {
  it('is found by each of them, and answers once', async () => {
    await save('a', { item_guid: 'guid', url_normalized: 'https://example.com/n' });
    const copy = new Copy();
    await copy.sync();
    const names = [
      'guid',
      uriOf('a'),
      'https://example.com/a',
      'https://example.com/n',
      'a',
      'saved:a',
    ];
    for (const [i, name] of names.entries()) {
      await label(name, 'tagged', { tags: [`t${i}`] }, i + 1);
      const [changes] = await copy.sync();
      expect(
        changes.saves.map((s) => s.rkey),
        name
      ).toEqual(['a']);
    }
    // Not by its address, which can be another save's guid…
    expect(copy.saves.get('a')!.tags).toEqual(['t0', 't1', 't4', 't5']);
    // …except for what the web app looks up that way.
    await label('https://example.com/a', 'archived', { archivedAt: 5 });
    await copy.sync();
    expect(copy.saves.get('a')!.archivedAt).toBe(5);
  });

  it('takes the newest place, Shelf choice and highlight, and any archive', async () => {
    await save('a', { item_guid: 'guid' });
    const uri = uriOf('a');
    const at = (paragraphIndex: number, lastReadAt: number) => ({
      paragraphIndex,
      totalParagraphs: 50,
      lastReadAt,
    });
    await label(uri, 'readProgress', at(30, 20), 1);
    await label('guid', 'readProgress', at(3, 10), 2);
    await label('a', 'readProgress', at(-1, 99), 3);
    await label(uri, 'kept', { kept: true }, 1);
    await label('guid', 'kept', { kept: false }, 2);
    await label('guid', 'archived', { archivedAt: 7 });
    await label(uri, 'highlights', { highlights: [{ id: 'h', note: 'old' }, { id: 'i' }] }, 1);
    await label('guid', 'highlights', { highlights: [{ id: 'h', note: 'new' }] }, 2);
    await label(uri, 'resurface', { at: 77, setAt: 1 });
    const day = 24 * 60 * 60 * 1000;
    await label(uri, 'readings', { readings: [{ startedAt: day }, { startedAt: 40 * day }] });
    await label('guid', 'readings', { readings: [{ startedAt: 41 * day }] });
    const [a] = (await page()).saves;
    expect(a).toMatchObject({
      progress: { paragraphIndex: 30, lastReadAt: 20 },
      shelved: false,
      archivedAt: 7,
      highlights: [{ id: 'h', note: 'new' }, { id: 'i' }],
      resurfaceAt: 77,
      readings: [day, 40 * day],
    });
  });

  it('takes the newest place on the Desk, and none for what was done since', async () => {
    await save('a', { item_guid: 'guid' });
    await label(uriOf('a'), 'desk', { place: 1 }, 10);
    const copy = new Copy();
    await copy.sync();
    expect(copy.saves.get('a')!.deskPlace).toBe(1);
    await label('guid', 'desk', { place: 0 }, 20);
    await copy.sync();
    expect(copy.saves.get('a')!.deskPlace).toBe(0);
    // By an app that doesn't know of the label, so leaves it there.
    await label('guid', 'archived', { archivedAt: 30 }, 30);
    await copy.sync();
    expect(copy.saves.get('a')!.deskPlace).toBeNull();
    await label('guid', 'desk', { place: 2 }, 40);
    await copy.sync();
    expect(copy.saves.get('a')!.deskPlace).toBe(2);
  });

  it('goes by its card when the library is kept in a collection elsewhere', async () => {
    const backing: SaveBacking = { provider: 'semble', collectionUri: 'at://me/collection/1' };
    await save('a', { record_uri: null, title: null, url_normalized: 'https://example.com/a' });
    await run(
      `INSERT INTO backed_collection_members (user_did, external_collection, url_normalized, url,
         external_provider, external_item_uri, external_link_uri, metadata)
       VALUES (?, ?, 'https://example.com/a', 'https://example.com/a', 'semble', 'at://me/card/1', 'l', ?)`,
      did,
      backing.collectionUri,
      JSON.stringify({ title: 'From the card', canonicalAtUri: 'at://them/doc/1' })
    );
    await label('at://me/card/1', 'archived', { archivedAt: 5 });
    const copy = new Copy(backing);
    await copy.sync();
    expect(copy.saves.get('a')).toMatchObject({
      uri: 'at://me/card/1',
      title: 'From the card',
      archivedAt: 5,
    });
    await label('at://them/doc/1', 'tagged', { tags: ['t'] });
    await copy.sync();
    expect(copy.saves.get('a')!.tags).toEqual(['t']);

    const setCard = (metadata: unknown) =>
      run(
        'UPDATE backed_collection_members SET metadata = ? WHERE user_did = ?',
        JSON.stringify(metadata),
        did
      );
    await setCard({ title: 'New title' });
    await copy.sync();
    expect(copy.saves.get('a')!.title).toBe('New title');
    await setCard({ title: 'New title' });
    expect((await copy.sync())[0].saves).toEqual([]);
    await run('DELETE FROM backed_collection_members WHERE user_did = ?', did);
    await copy.sync();
    expect(copy.saves.get('a')).toMatchObject({ uri: null, title: null, archivedAt: null });
  });
});

describe('the Shelf', () => {
  it('holds books and PDFs unless taken off, and anything in a collection', async () => {
    await save('article');
    await save('book', { content_type: 'epub' });
    await save('off', { content_type: 'pdf' });
    await save('filed');
    await label(uriOf('off'), 'kept', { kept: false });
    await collection('c');
    await file('c', 'filed');
    const { saves } = await page();
    expect(Object.fromEntries(saves.map((s) => [s.rkey, s.shelved]))).toEqual({
      article: false,
      book: true,
      off: false,
      filed: true,
    });
  });

  it('sends a save and its collection when it joins, moves, or leaves', async () => {
    await save('a');
    await save('b');
    await collection('c');
    const copy = new Copy();
    await copy.sync();
    await file('c', 'a', 0);
    await file('c', 'b', 1);
    await copy.sync();
    expect(copy.collections.get('c')).toEqual(['a', 'b']);
    expect(copy.saves.get('a')).toMatchObject({ collections: ['c'], shelved: true });

    await run(
      `UPDATE shelf_collection_items SET position = 2 WHERE user_did = ? AND saved_rkey = 'a'`,
      did
    );
    await run('UPDATE shelf_collections SET updated_at = updated_at WHERE user_did = ?', did);
    await copy.sync();
    expect(copy.collections.get('c')).toEqual(['b', 'a']);

    await run('DELETE FROM shelf_collection_items WHERE user_did = ?', did);
    await run('DELETE FROM shelf_collections WHERE user_did = ?', did);
    await copy.sync();
    expect(copy.collections.size).toBe(0);
    expect(copy.saves.get('a')).toMatchObject({ collections: [], shelved: false });
  });
});

describe('GET /api/library/sync', () => {
  const get = async (cookie?: string) => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      new Request<unknown, IncomingRequestCfProperties>('http://localhost/api/library/sync', {
        headers: { Origin: env.FRONTEND_URL, ...(cookie ? { Cookie: cookie } : {}) },
      }),
      env,
      ctx
    );
    await waitOnExecutionContext(ctx);
    return response;
  };

  it('answers the reader who is signed in, and nobody else', async () => {
    expect((await get()).status).toBe(401);
    await run(
      'INSERT INTO users (did, handle, pds_url) VALUES (?, ?, ?)',
      did,
      did,
      'https://p.test'
    );
    await run(
      `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at)
       VALUES (?, ?, 'h', 'https://p.test', 'a', 'r', '{"kty":"EC"}', ?)`,
      `s-${did}`,
      did,
      Date.now() + 3_600_000
    );
    await save('a', { content: 'the text' });
    const response = await get(`session_id=s-${did}`);
    expect(response.status).toBe(200);
    const body = await response.json<LibraryPage>();
    expect(body).toMatchObject({ full: true, more: false, saves: [{ rkey: 'a' }] });
    expect(JSON.stringify(body)).not.toContain('the text');
  });
});
