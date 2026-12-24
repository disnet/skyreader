// Highlights, one row each (migration 0143). Two devices that change one item's
// highlights while apart keep both changes: a highlight is added, edited field by
// field, or removed on its own, each at the time the reader did it.
//
// The `highlights` row in item_labels_cache is the list those rows make. Everything
// that reads highlights (the label delta, search, export, the private space) reads
// it, and every write here rewrites it in the same transaction.
//
// Some code still writes that list directly: the imports, the private space's sync,
// and an older Worker during a deploy. Rows and list only ever change together here,
// so a list that says something else was written since: it's taken as it stands
// (`foldList`) before anything new is applied. The same step makes an item's rows the
// first time, from the list it has.

import type { Env } from '../types';
import { generateTid } from '../utils/tid';

export type HighlightData = Record<string, unknown> & { id: string };

export interface HighlightChange {
  id: string;
  /** The key the item's highlights are kept under. */
  itemKey: string;
  itemType: string;
  /** The item's other keys: highlights found under them move to `itemKey`. */
  aliases?: string[];
  /** The highlight as it is now; null removes it. */
  highlight: HighlightData | null;
  /** The fields this change set (one absent from `highlight` was cleared). None: the whole highlight. */
  fields?: string[];
  /** When the reader did it, unix ms. */
  at: number;
}

interface HighlightRow {
  id: string;
  itemType: string;
  data: Record<string, unknown>;
  clocks: Record<string, number>;
  putAt: number;
  deletedAt: number | null;
  dirty: boolean;
}

interface ListRow {
  item_key: string;
  item_type: string;
  props: string | null;
  updated_at: number;
  client_updated_at: number | null;
  deleted_at: number | null;
}

interface Item {
  key: string;
  list: ListRow | undefined;
  /** In the order the list holds them. */
  rows: Map<string, HighlightRow>;
}

/** Items one transaction covers. */
const ITEMS_PER_BATCH = 20;
/** Characters of rows one statement carries (D1 takes 2 MB a value). */
const ROWS_JSON_BUDGET = 500_000;
const MAX_ATTEMPTS = 5;

const clockOf = (row: HighlightRow, field: string) =>
  row.clocks[field] ?? row.clocks['*'] ?? row.putAt;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function setField(row: HighlightRow, field: string, value: unknown, at: number): void {
  if (value === undefined) delete row.data[field];
  else row.data[field] = value;
  row.clocks[field] = at;
  row.dirty = true;
}

/** The highlights a list row holds. One without an id gets one, so it's never dropped. */
function highlightsOf(props: string | null): HighlightData[] {
  let list: unknown;
  try {
    list = props ? (JSON.parse(props) as { highlights?: unknown } | null)?.highlights : null;
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((h): h is Record<string, unknown> => !!h && typeof h === 'object' && !Array.isArray(h))
    .map((h) => (typeof h.id === 'string' && h.id ? h : { ...h, id: crypto.randomUUID() }))
    .map((h) => h as HighlightData);
}

const live = (item: Item) => [...item.rows.values()].filter((row) => row.deletedAt === null);

/** Take what the list says over what the rows say: it was written since. */
function foldList(item: Item): void {
  const { list, rows } = item;
  if (!list) return;
  const at = list.client_updated_at ?? list.updated_at * 1000;
  const listed = new Set<string>();
  for (const h of list.deleted_at === null ? highlightsOf(list.props) : []) {
    listed.add(h.id);
    const row = rows.get(h.id);
    if (!row || row.deletedAt !== null) {
      const createdAt = typeof h.createdAt === 'number' && h.createdAt > 0 ? h.createdAt : at;
      rows.set(h.id, {
        id: h.id,
        itemType: list.item_type,
        data: h,
        clocks: { '*': at },
        putAt: row ? at : Math.min(Math.floor(createdAt), at),
        deletedAt: null,
        dirty: true,
      });
      continue;
    }
    for (const field of new Set([...Object.keys(row.data), ...Object.keys(h)])) {
      if (!same(row.data[field], h[field])) {
        setField(row, field, h[field], Math.max(at, clockOf(row, field)));
      }
    }
  }
  for (const row of live(item)) {
    if (listed.has(row.id)) continue;
    row.deletedAt = at;
    row.dirty = true;
  }
}

/** File everything kept under another of the item's keys under its own. */
function moveRows(from: Item, to: Item, at: number): void {
  for (const row of live(from)) {
    const there = to.rows.get(row.id);
    if (!there || (there.deletedAt !== null && row.putAt > there.deletedAt)) {
      to.rows.set(row.id, {
        ...row,
        data: { ...row.data },
        clocks: { ...row.clocks },
        dirty: true,
      });
    } else if (there.deletedAt === null) {
      for (const field of new Set([...Object.keys(there.data), ...Object.keys(row.data)])) {
        if (
          !same(there.data[field], row.data[field]) &&
          clockOf(row, field) > clockOf(there, field)
        ) {
          setField(there, field, row.data[field], clockOf(row, field));
        }
      }
    }
    row.deletedAt = at;
    row.dirty = true;
  }
}

/**
 * Apply one change to an item's rows. A field goes to whoever set it last; a removal
 * beats any edit, and only putting the whole highlight back later beats a removal.
 */
function applyChange(item: Item, change: HighlightChange): void {
  const { id, highlight, at } = change;
  const row = item.rows.get(id);
  if (!highlight) {
    if (!row) {
      // Removed before it got here (it's still in that device's queue): remembered.
      item.rows.set(id, {
        id,
        itemType: change.itemType,
        data: {},
        clocks: {},
        putAt: at,
        deletedAt: at,
        dirty: true,
      });
    } else if (row.deletedAt === null ? at >= row.putAt : at > row.deletedAt) {
      row.deletedAt = at;
      row.dirty = true;
    }
    return;
  }
  if (!row || (row.deletedAt !== null && !change.fields && at > row.deletedAt)) {
    item.rows.set(id, {
      id,
      itemType: change.itemType,
      data: { ...highlight },
      clocks: { '*': at },
      putAt: at,
      deletedAt: null,
      dirty: true,
    });
    return;
  }
  if (row.deletedAt !== null) return;
  if (!change.fields && at > row.putAt) {
    row.putAt = at;
    row.dirty = true;
  }
  for (const field of change.fields ?? Object.keys(highlight)) {
    if (field !== 'id' && at >= clockOf(row, field)) setField(row, field, highlight[field], at);
  }
}

/** What an app that sends an item's whole list means by it. */
function listChanges(
  item: Item,
  itemType: string,
  highlights: HighlightData[],
  at: number,
  mode: 'replace' | 'merge'
): HighlightChange[] {
  const change = { itemKey: item.key, itemType, at };
  if (mode === 'merge') return highlights.map((h) => ({ ...change, id: h.id, highlight: h }));
  // A list from before the last write can't say what the reader removed or edited,
  // only what it holds that nothing here has heard of.
  const stale = at < (item.list?.client_updated_at ?? 0);
  const changes: HighlightChange[] = [];
  for (const h of highlights) {
    const row = item.rows.get(h.id);
    if (!row || (row.deletedAt !== null && !stale)) {
      changes.push({ ...change, id: h.id, highlight: h });
    } else if (!stale) {
      const fields = [...new Set([...Object.keys(row.data), ...Object.keys(h)])].filter(
        (field) => !same(row.data[field], h[field])
      );
      if (fields.length > 0) changes.push({ ...change, id: h.id, highlight: h, fields });
    }
  }
  if (!stale) {
    const listed = new Set(highlights.map((h) => h.id));
    for (const row of live(item)) {
      if (!listed.has(row.id)) changes.push({ ...change, id: row.id, highlight: null });
    }
  }
  return changes;
}

async function loadItems(env: Env, did: string, keys: string[]): Promise<Map<string, Item>> {
  const wanted = JSON.stringify(keys);
  const [lists, rows] = await env.DB.batch([
    env.DB.prepare(
      `SELECT item_key, item_type, props, updated_at, client_updated_at, deleted_at
         FROM item_labels_cache
        WHERE user_did = ? AND label = 'highlights'
          AND item_key IN (SELECT value FROM json_each(?))`
    ).bind(did, wanted),
    env.DB.prepare(
      `SELECT item_key, highlight_id, item_type, data, clocks, put_at, deleted_at
         FROM highlights
        WHERE user_did = ? AND item_key IN (SELECT value FROM json_each(?))
        ORDER BY id`
    ).bind(did, wanted),
  ]);
  const items = new Map<string, Item>(
    keys.map((key) => [key, { key, list: undefined, rows: new Map() }])
  );
  for (const list of lists.results as ListRow[]) items.get(list.item_key)!.list = list;
  for (const row of rows.results as {
    item_key: string;
    highlight_id: string;
    item_type: string;
    data: string;
    clocks: string;
    put_at: number;
    deleted_at: number | null;
  }[]) {
    items.get(row.item_key)!.rows.set(row.highlight_id, {
      id: row.highlight_id,
      itemType: row.item_type,
      data: JSON.parse(row.data),
      clocks: JSON.parse(row.clocks),
      putAt: row.put_at,
      deletedAt: row.deleted_at,
      dirty: false,
    });
  }
  return items;
}

/** The rows that changed, and the list they make, for each item: all of it or nothing. */
function writeItems(
  env: Env,
  did: string,
  items: Iterable<Item>,
  at: number,
  nowMs: number
): D1PreparedStatement[] {
  const now = Math.floor(nowMs / 1000);
  const guards: D1PreparedStatement[] = [];
  const writes: D1PreparedStatement[] = [];
  let chunk: string[] = [];
  let size = 0;
  const flush = () => {
    if (chunk.length === 0) return;
    writes.push(
      env.DB.prepare(
        `INSERT INTO highlights
           (user_did, item_key, highlight_id, item_type, data, clocks, put_at, deleted_at, updated_at)
         SELECT ?, value ->> '$.key', value ->> '$.id', value ->> '$.type', value ->> '$.data',
                value ->> '$.clocks', value ->> '$.putAt', value ->> '$.deletedAt', ?
           FROM json_each(?) WHERE true
         ON CONFLICT(user_did, item_key, highlight_id) DO UPDATE SET
           item_type = excluded.item_type, data = excluded.data, clocks = excluded.clocks,
           put_at = excluded.put_at, deleted_at = excluded.deleted_at, updated_at = excluded.updated_at`
      ).bind(did, now, `[${chunk.join(',')}]`)
    );
    chunk = [];
    size = 0;
  };

  for (const item of items) {
    const dirty = [...item.rows.values()].filter((row) => row.dirty);
    if (dirty.length === 0) continue;
    // Someone else wrote this item since it was read: json() of nothing valid fails
    // the whole batch, and it's worked out again from what's there now.
    const { list } = item;
    guards.push(
      env.DB.prepare(
        `SELECT json(CASE WHEN ${
          list
            ? `EXISTS (SELECT 1 FROM item_labels_cache
                        WHERE user_did = ? AND item_key = ? AND label = 'highlights'
                          AND props IS ? AND updated_at IS ? AND client_updated_at IS ? AND deleted_at IS ?)`
            : `NOT EXISTS (SELECT 1 FROM item_labels_cache
                        WHERE user_did = ? AND item_key = ? AND label = 'highlights')`
        } THEN '1' ELSE 'moved' END)`
      ).bind(
        did,
        item.key,
        ...(list ? [list.props, list.updated_at, list.client_updated_at, list.deleted_at] : [])
      )
    );
    for (const row of dirty) {
      const json = JSON.stringify({
        key: item.key,
        id: row.id,
        type: row.itemType,
        data: JSON.stringify(row.data),
        clocks: JSON.stringify(row.clocks),
        putAt: row.putAt,
        deletedAt: row.deletedAt,
      });
      if (size + json.length > ROWS_JSON_BUDGET) flush();
      chunk.push(json);
      size += json.length;
    }

    const highlights = live(item).map((row) => row.data);
    if (highlights.length === 0 && (!list || list.deleted_at !== null)) continue;
    writes.push(
      env.DB.prepare(
        `INSERT INTO item_labels_cache
           (user_did, item_key, item_type, label, props, rkey, created_at, updated_at, client_updated_at, deleted_at)
         VALUES (?, ?, ?, 'highlights', ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_did, item_key, label) DO UPDATE SET
           props = excluded.props, updated_at = excluded.updated_at,
           client_updated_at = MAX(excluded.client_updated_at,
                                   COALESCE(item_labels_cache.client_updated_at, 0)),
           deleted_at = excluded.deleted_at`
      ).bind(
        did,
        item.key,
        list?.item_type ?? dirty[0].itemType,
        JSON.stringify({ highlights }),
        generateTid(),
        now,
        now,
        at,
        highlights.length > 0 ? null : now
      )
    );
  }
  flush();
  return writes.length > 0 ? [...guards, ...writes] : [];
}

/**
 * Read these items, change them, write them back. Run again from the start if
 * something else wrote one of them in between.
 */
async function updateItems(
  env: Env,
  did: string,
  keys: string[],
  at: number,
  nowMs: number,
  change: (items: Map<string, Item>) => void
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const items = await loadItems(env, did, keys);
    for (const item of items.values()) foldList(item);
    change(items);
    const statements = writeItems(env, did, items.values(), at, nowMs);
    if (statements.length === 0) return;
    try {
      await env.DB.batch(statements);
      return;
    } catch (error) {
      const moved = error instanceof Error && error.message.includes('malformed JSON');
      if (!moved || attempt >= MAX_ATTEMPTS) throw error;
    }
  }
}

const aliasesOf = (change: HighlightChange) =>
  (change.aliases ?? []).filter((key) => key && key !== change.itemKey);

/** Apply changes, in order. Each item's go in together or not at all; sending them again is harmless. */
export async function applyHighlightChanges(
  env: Env,
  did: string,
  changes: HighlightChange[],
  nowMs = Date.now()
): Promise<void> {
  const byItem = new Map<string, HighlightChange[]>();
  for (const change of changes) {
    const forItem = byItem.get(change.itemKey);
    if (forItem) forItem.push(change);
    else byItem.set(change.itemKey, [change]);
  }
  const groups = [...byItem.values()];
  for (let i = 0; i < groups.length; i += ITEMS_PER_BATCH) {
    const batch = groups.slice(i, i + ITEMS_PER_BATCH).flat();
    const keys = [...new Set(batch.flatMap((c) => [c.itemKey, ...aliasesOf(c)]))];
    const at = Math.max(...batch.map((c) => c.at));
    await updateItems(env, did, keys, at, nowMs, (items) => {
      for (const change of batch) {
        const item = items.get(change.itemKey)!;
        for (const alias of aliasesOf(change)) moveRows(items.get(alias)!, item, change.at);
        applyChange(item, change);
      }
    });
  }
}

/** An app that keeps highlights as one list per item (before these rows) sent the list. */
export async function applyHighlightList(
  env: Env,
  did: string,
  list: {
    itemKey: string;
    itemType: string;
    highlights: HighlightData[];
    at: number;
    mode?: 'replace' | 'merge';
  },
  nowMs = Date.now()
): Promise<void> {
  const { itemKey, itemType, highlights, mode = 'replace' } = list;
  // A merge always lands, however long ago it was made.
  const at = mode === 'merge' ? nowMs : list.at;
  await updateItems(env, did, [itemKey], list.at, nowMs, (items) => {
    const item = items.get(itemKey)!;
    for (const change of listChanges(item, itemType, highlights, at, mode)) {
      applyChange(item, change);
    }
  });
}
