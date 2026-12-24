import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { MERGE_HIGHLIGHTS_CONFLICT } from '../src/routes/labels';
import {
  applyHighlightChanges,
  applyHighlightList,
  type HighlightChange,
  type HighlightData,
} from '../src/services/highlight-store';

const DID = 'did:plc:highlightstore';
const SESSION = 'test-session-highlight-store';
const ITEM = 'https://example.com/piece';
const NOW = Date.UTC(2026, 11, 24, 12);
const min = (n: number) => NOW + n * 60_000;

const hl = (id: string, more: Record<string, unknown> = {}): HighlightData => ({
  id,
  selector: { exact: id },
  createdAt: min(-60),
  ...more,
});

const change = (
  highlight: HighlightData | string,
  at: number | undefined,
  more: Partial<HighlightChange> = {}
): HighlightChange => ({
  id: typeof highlight === 'string' ? highlight : highlight.id,
  itemKey: ITEM,
  itemType: 'article',
  highlight: typeof highlight === 'string' ? null : highlight,
  ...(at !== undefined ? { at } : {}),
  ...more,
});

const apply = (...changes: HighlightChange[]) => applyHighlightChanges(env, DID, changes);

async function label(itemKey = ITEM) {
  const row = await env.DB.prepare(
    `SELECT props, deleted_at, updated_at, client_updated_at, item_type FROM item_labels_cache
      WHERE user_did = ? AND item_key = ? AND label = 'highlights'`
  )
    .bind(DID, itemKey)
    .first<{
      props: string;
      deleted_at: number | null;
      updated_at: number;
      client_updated_at: number;
      item_type: string;
    }>();
  return row && { ...row, highlights: JSON.parse(row.props).highlights as HighlightData[] };
}
const list = async (itemKey = ITEM) => {
  const row = await label(itemKey);
  return row && row.deleted_at === null ? row.highlights : [];
};
const ids = async (itemKey = ITEM) => (await list(itemKey)).map((h) => h.id);

/** As the imports, the private space's sync and an older Worker write it. */
async function writeListDirectly(highlights: unknown[], at: number, itemKey = ITEM) {
  await env.DB.prepare(
    `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, props, created_at, updated_at, client_updated_at)
     VALUES (?, ?, 'article', 'highlights', ?, ?, ?, ?)
     ON CONFLICT(user_did, item_key, label) DO UPDATE SET props = excluded.props,
       updated_at = excluded.updated_at, client_updated_at = excluded.client_updated_at, deleted_at = NULL`
  )
    .bind(
      DID,
      itemKey,
      JSON.stringify({ highlights }),
      Math.floor(at / 1000),
      Math.floor(at / 1000),
      at
    )
    .run();
}

beforeEach(async () => {
  for (const table of ['highlights', 'item_labels_cache', 'sessions', 'users']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  await env.DB.prepare(
    `INSERT INTO users (did, handle, pds_url, tier, created_at) VALUES (?, 'h.test', 'https://pds.test', 'free', unixepoch())`
  )
    .bind(DID)
    .run();
  await env.DB.prepare(
    `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at)
     VALUES (?, ?, 'h.test', 'https://pds.test', 'a', 'r', ?, ?)`
  )
    .bind(SESSION, DID, JSON.stringify({ kty: 'EC' }), Date.now() + 3_600_000)
    .run();
});

describe('two devices, both offline', () => {
  it('keeps a highlight each one added, whichever comes back first', async () => {
    await apply(change(hl('phone'), min(0)));
    await apply(change(hl('laptop'), min(-10)));
    expect(await ids()).toEqual(['phone', 'laptop']);
  });

  it('keeps a note written on one and a pin made on the other', async () => {
    await apply(change(hl('a'), min(-30)));
    // The phone pinned it later, without having seen the note.
    await apply(change(hl('a', { pinnedAt: 5 }), undefined, { fields: { pinnedAt: min(0) } }));
    await apply(change(hl('a', { note: 'mine' }), undefined, { fields: { note: min(-10) } }));
    expect(await list()).toEqual([hl('a', { pinnedAt: 5, note: 'mine' })]);
  });

  it('gives one field to whoever set it last, whatever order they arrive in', async () => {
    await apply(change(hl('a'), min(-30)));
    await apply(change(hl('a', { note: 'later' }), undefined, { fields: { note: min(0) } }));
    await apply(change(hl('a', { note: 'earlier' }), undefined, { fields: { note: min(-10) } }));
    expect((await list())[0].note).toBe('later');
  });

  it('clears a field the change names and the highlight no longer has', async () => {
    await apply(change(hl('a', { note: 'x', tags: ['t'] }), min(-30)));
    await apply(change(hl('a', { tags: ['t'] }), undefined, { fields: { note: min(0) } }));
    expect(await list()).toEqual([hl('a', { tags: ['t'] })]);
  });

  it('leaves a removed highlight removed when the other edits it', async () => {
    await apply(change(hl('a'), min(-30)), change(hl('b'), min(-30)));
    await apply(change('a', min(-10)));
    await apply(
      change(hl('a', { lastReviewedAt: 9 }), undefined, { fields: { lastReviewedAt: min(0) } })
    );
    expect(await ids()).toEqual(['b']);
  });
});

describe('removing and putting back', () => {
  it('tombstones the list when the last one goes, and undo brings it back', async () => {
    await apply(change(hl('a', { note: 'n' }), min(-30)));
    await apply(change('a', min(-10)));
    expect((await label())!.deleted_at).not.toBeNull();
    await apply(change(hl('a', { note: 'n' }), min(-5)));
    expect(await list()).toEqual([hl('a', { note: 'n' })]);
    // The removal arriving again (a retry) doesn't undo the undo.
    await apply(change('a', min(-10)));
    expect(await ids()).toEqual(['a']);
  });

  it('remembers a removal that arrives before the highlight does', async () => {
    await apply(change('a', min(0)));
    await apply(change(hl('a'), min(-10)));
    expect(await ids()).toEqual([]);
  });

  it('is the same however many times it is sent', async () => {
    const changes = [
      change(hl('a', { note: 'n' }), min(-20)),
      change('b', min(-10)),
      change(hl('a', { note: 'm' }), undefined, { fields: { note: min(-5) } }),
    ];
    await apply(...changes);
    const once = await list();
    await apply(...changes);
    expect(await list()).toEqual(once);
  });
});

describe('the item under several keys', () => {
  it('moves everything to the key it settled on, and empties the others', async () => {
    await writeListDirectly([hl('a', { note: 'old' }), hl('b')], min(-30), 'at://save');
    await apply(change(hl('c'), min(0), { aliases: ['at://save'] }));
    expect(await ids()).toEqual(['a', 'b', 'c']);
    expect((await label('at://save'))!.deleted_at).not.toBeNull();
  });

  it('keeps the newer copy of one filed under both, and a removal', async () => {
    await writeListDirectly([hl('a', { note: 'old' }), hl('gone')], min(-30), 'at://save');
    await writeListDirectly([hl('a', { note: 'new' }), hl('gone')], min(-20));
    await apply(change('gone', min(0), { aliases: ['at://save'] }));
    expect(await list()).toEqual([hl('a', { note: 'new' })]);
    expect(await ids('at://save')).toEqual([]);
  });
});

describe('what the first review found', () => {
  it('sends an edit under a key the item has left to where it is now', async () => {
    await apply(change(hl('a'), min(-30), { itemKey: 'rkey' }));
    await apply(change(hl('b'), min(-20), { aliases: ['rkey'] }));
    await apply(
      change(hl('a', { note: 'n' }), undefined, { itemKey: 'rkey', fields: { note: min(-10) } })
    );
    expect(await list()).toEqual([hl('a', { note: 'n' }), hl('b')]);
    await apply(change('a', min(0), { itemKey: 'rkey' }));
    expect(await ids()).toEqual(['b']);
  });

  it('follows an item that settled on another key twice', async () => {
    await apply(change(hl('a'), min(-30), { itemKey: 'x' }));
    await apply(change(hl('b'), min(-25), { itemKey: 'y', aliases: ['x'] }));
    await apply(change(hl('c'), min(-20), { aliases: ['y'] }));
    await apply(change('a', min(-10), { itemKey: 'x' }));
    expect(await ids()).toEqual(['b', 'c']);
  });

  it('carries a removal over to the key the item settled on', async () => {
    await apply(change(hl('a'), min(-30), { itemKey: 'at://save' }));
    await apply(change('a', min(-20), { itemKey: 'at://save' }));
    const edit = { aliases: ['at://save'], fields: { note: min(-10) } };
    await apply(change(hl('a', { note: 'n' }), undefined, edit));
    expect(await ids()).toEqual([]);
  });

  it('clears a note removed before an add was known to have arrived', async () => {
    await apply(change(hl('a', { note: 'n' }), min(-30)));
    await apply(change(hl('a'), min(-30), { fields: { note: min(-20) } }));
    expect(await list()).toEqual([hl('a')]);
  });

  it('keeps a removal that meets the add it undoes', async () => {
    for (let i = 0; i < 5; i++) {
      const itemKey = `meet-${i}`;
      await Promise.all([
        apply(change(hl('a'), min(-10), { itemKey })),
        apply(change('a', min(-9), { itemKey })),
      ]);
      expect(await ids(itemKey)).toEqual([]);
    }
  });

  it('sends the list out again when a change lost to a later one', async () => {
    await apply(change(hl('a', { note: 'kept' }), min(-10)));
    await env.DB.prepare('UPDATE item_labels_cache SET updated_at = 1000').run();
    await apply(change(hl('a', { note: 'late' }), undefined, { fields: { note: min(-20) } }));
    expect((await list())[0].note).toBe('kept');
    expect((await label())!.updated_at).toBeGreaterThan(1000);
  });

  it('never dates a list before the last time it was sent out', async () => {
    await apply(change(hl('a'), min(-10)));
    const ahead = Math.floor(Date.now() / 1000) + 30;
    await env.DB.prepare('UPDATE item_labels_cache SET updated_at = ?').bind(ahead).run();
    await apply(change(hl('b'), min(-5)));
    expect((await label())!.updated_at).toBe(ahead);
  });

  it('dates each item by its own changes', async () => {
    await apply(
      change(hl('x'), min(-20), { itemKey: 'x' }),
      change(hl('y'), min(0), { itemKey: 'y' })
    );
    expect((await label('x'))!.client_updated_at).toBe(min(-20));
  });

  it('leaves an emptied list what it held, for the notes-app sync to go by', async () => {
    await apply(change(hl('a', { url: ITEM }), min(-10)), change('a', min(0)));
    await apply(change(hl('a', { url: ITEM }), min(1)));
    await apply(change('a', min(2)));
    expect(await list()).toEqual([]);
    expect((await label())!.highlights[0]).toMatchObject({ url: ITEM });
  });
});

describe('a list written directly', () => {
  it('is where an item’s rows come from the first time', async () => {
    await writeListDirectly([hl('a', { note: 'n' }), hl('b')], min(-30));
    await apply(change(hl('b', { pinnedAt: 1 }), undefined, { fields: { pinnedAt: min(0) } }));
    expect(await list()).toEqual([hl('a', { note: 'n' }), hl('b', { pinnedAt: 1 })]);
  });

  it('is taken as it stands over the rows: an import, a pulled edit, a removal', async () => {
    await apply(change(hl('a', { note: 'n' }), min(-30)), change(hl('b'), min(-30)));
    // The private space's sync leaves client_updated_at where it was.
    await writeListDirectly([hl('a', { note: 'from elsewhere' }), hl('c')], min(-30));
    await apply(change(hl('d'), min(0)));
    expect(await list()).toEqual([hl('a', { note: 'from elsewhere' }), hl('c'), hl('d')]);
  });

  it('merged by the import SQL keeps both', async () => {
    await apply(change(hl('a'), min(-30)));
    await env.DB.prepare(
      `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, props, created_at, updated_at, client_updated_at)
       VALUES (?, ?, 'saved', 'highlights', ?, 1, 1, ?) ${MERGE_HIGHLIGHTS_CONFLICT}`
    )
      .bind(DID, ITEM, JSON.stringify({ highlights: [hl('imported')] }), min(-20))
      .run();
    await apply(change(hl('b'), min(0)));
    expect((await ids()).sort()).toEqual(['a', 'b', 'imported']);
  });

  it('keeps a highlight that has no id', async () => {
    await writeListDirectly([{ selector: { exact: 'no id' } }], min(-30));
    await apply(change(hl('a'), min(0)));
    const after = await list();
    expect(after).toHaveLength(2);
    expect(after[0]).toMatchObject({ selector: { exact: 'no id' }, id: expect.any(String) });
  });
});

describe('an app that sends the whole list', () => {
  const send = (highlights: HighlightData[], at: number) =>
    applyHighlightList(env, DID, { itemKey: ITEM, itemType: 'article', highlights, at });

  it('adds, edits, clears and removes by what the list says', async () => {
    await send([hl('a', { note: 'n' }), hl('b')], min(-30));
    await send([hl('a'), hl('c')], min(-10));
    expect(await list()).toEqual([hl('a'), hl('c')]);
  });

  it('is let go when it is older than what is here: what it lacks or adds is a guess', async () => {
    await send([hl('a', { note: 'n' }), hl('gone')], min(-30));
    await send([hl('a', { note: 'n' })], min(0));
    await send([hl('a'), hl('gone'), hl('new')], min(-10));
    expect(await list()).toEqual([hl('a', { note: 'n' })]);
  });
});

describe('writes that meet', () => {
  it('keeps every highlight when many requests write one item at once', async () => {
    const names = ['a', 'b', 'c', 'd'];
    await Promise.all(names.map((n, i) => apply(change(hl(n), min(i)))));
    expect((await ids()).sort()).toEqual(names);
  });

  it('takes a big first change to a heavily marked book', async () => {
    const many = Array.from({ length: 1200 }, (_, i) => hl(`h${i}`, { note: 'x'.repeat(800) }));
    await writeListDirectly(many, min(-30));
    await apply(change('h7', min(0)));
    expect(await ids()).toHaveLength(1199);
  });

  it('covers many items in one request', async () => {
    const changes = Array.from({ length: 45 }, (_, i) =>
      change(hl(`h${i}`), min(0), { itemKey: `item-${i}` })
    );
    await apply(...changes);
    expect(await ids('item-0')).toEqual(['h0']);
    expect(await ids('item-44')).toEqual(['h44']);
  });
});

describe('POST /api/highlights', () => {
  async function post(body: unknown, signedIn = true) {
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      new Request<unknown, IncomingRequestCfProperties>('http://localhost/api/highlights', {
        method: 'POST',
        headers: {
          ...(signedIn ? { Cookie: `session_id=${SESSION}` } : {}),
          Origin: env.FRONTEND_URL,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
      env,
      ctx
    );
    await waitOnExecutionContext(ctx);
    return response.status;
  }
  const sent = (more: Record<string, unknown> = {}) => ({
    id: 'a',
    itemKey: ITEM,
    itemType: 'article',
    highlight: hl('a'),
    at: Date.now(),
    ...more,
  });

  it('applies changes at the time they were made, never later than now', async () => {
    const before = Date.now();
    expect(await post({ changes: [sent()] })).toBe(200);
    expect(await ids()).toEqual(['a']);
    expect((await label())!.client_updated_at).toBeGreaterThanOrEqual(before);
    // A clock ahead of ours can't hold the highlight against later changes.
    expect(await post({ changes: [sent({ highlight: null, at: before + 1e10 })] })).toBe(200);
    expect(await ids()).toEqual([]);
  });

  it('reads a device’s times by its own clock when that’s off', async () => {
    const now = Date.now();
    await post({ changes: [sent({ at: now - 30_000 })] });
    // Three minutes slow, and removing it ten seconds after it was added.
    const slow = now - 180_000;
    await post({ now: slow, changes: [sent({ highlight: null, at: slow - 20_000 })] });
    expect(await ids()).toEqual([]);
  });

  it('needs a session', async () => {
    expect(await post({ changes: [sent()] }, false)).toBe(401);
  });

  it.each([
    ['nothing', {}],
    ['an empty list', { changes: [] }],
    ['no id', { changes: [sent({ id: '' })] }],
    ['another highlight’s id', { changes: [sent({ highlight: hl('b') })] }],
    ['no highlight at all', { changes: [sent({ highlight: undefined })] }],
    ['fields without times', { changes: [sent({ fields: ['note'] })] }],
    ['no time at all', { changes: [sent({ at: undefined })] }],
    ['one bad change among good ones', { changes: [sent(), sent({ itemKey: 7 })] }],
    ['too many', { changes: Array.from({ length: 201 }, () => sent()) }],
  ])('refuses %s', async (_name, body) => {
    expect(await post(body)).toBe(400);
    expect(await label()).toBeNull();
  });
});
