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
  /** The highlight as it is now; null: removed. */
  highlight: HighlightData | null;
  /** When it was added, put back or removed (unix ms). Unset: it was only edited. */
  at?: number;
  /** The fields set since then, or by this edit, and when. One `highlight` lacks was cleared. */
  fields?: Record<string, number>;
}

interface HighlightRow {
  id: string;
  itemType: string;
  data: Record<string, unknown>;
  clocks: Record<string, number>;
  putAt: number;
  deletedAt: number | null;
  /** Deleted here because the item settled on another key, where it is now. */
  movedTo: string | null;
  dirty: boolean;
}

interface ListRow {
  item_key: string;
  item_type: string;
  props: string | null;
  rkey: string | null;
  updated_at: number;
  client_updated_at: number | null;
  deleted_at: number | null;
}

interface Item {
  key: string;
  list: ListRow | undefined;
  /** In the order the list holds them. */
  rows: Map<string, HighlightRow>;
  /** When the reader last changed something here, of what's being applied. */
  at: number;
  /** A change lost to a later one: the list is sent out again, so its device catches up. */
  resend: boolean;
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
        movedTo: null,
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

/** File everything kept under another of the item's keys, removals included, under its own. */
function moveRows(from: Item, to: Item, at: number): void {
  for (const row of from.rows.values()) {
    if (row.movedTo !== null) continue;
    const there = to.rows.get(row.id);
    if (!there || there.movedTo !== null) {
      to.rows.set(row.id, copyOf(row));
    } else if (row.deletedAt !== null) {
      if (
        there.deletedAt === null ? row.deletedAt >= there.putAt : row.deletedAt > there.deletedAt
      ) {
        there.deletedAt = row.deletedAt;
        there.dirty = true;
      }
    } else if (there.deletedAt !== null) {
      if (row.putAt > there.deletedAt) to.rows.set(row.id, copyOf(row));
    } else {
      for (const field of new Set([...Object.keys(there.data), ...Object.keys(row.data)])) {
        const clock = clockOf(row, field);
        if (!same(there.data[field], row.data[field]) && clock > clockOf(there, field)) {
          setField(there, field, row.data[field], clock);
        }
      }
    }
    row.deletedAt ??= at;
    row.movedTo = to.key;
    row.dirty = true;
    from.at = Math.max(from.at, at);
    to.at = Math.max(to.at, at);
  }
}

const copyOf = (row: HighlightRow): HighlightRow => ({
  ...row,
  data: { ...row.data },
  clocks: { ...row.clocks },
  dirty: true,
});

/** When a change was made, as one time. */
export const changedAt = (change: HighlightChange) =>
  Math.max(change.at ?? 0, ...Object.values(change.fields ?? {}));

/**
 * Apply one change to an item's rows. A field goes to whoever set it last; a removal
 * beats any edit, and only putting the highlight back later beats a removal.
 */
function applyChange(item: Item, change: HighlightChange): void {
  const { id, highlight, at, fields = {} } = change;
  const row = item.rows.get(id);
  item.at = Math.max(item.at, changedAt(change));

  if (!highlight) {
    const removedAt = at!;
    if (!row) {
      // Removed before it got here (it's still in that device's queue): remembered.
      item.rows.set(id, newRow(change, {}, removedAt, removedAt));
    } else if (row.deletedAt === null ? removedAt >= row.putAt : removedAt > row.deletedAt) {
      row.deletedAt = removedAt;
      row.dirty = true;
    } else if (row.deletedAt === null) {
      item.resend = true;
    }
    return;
  }

  if (!row || (row.deletedAt !== null && at !== undefined && at > row.deletedAt)) {
    const made = newRow(change, { ...highlight }, at ?? changedAt(change), null);
    for (const [field, when] of Object.entries(fields)) made.clocks[field] = when;
    item.rows.set(id, made);
    return;
  }
  if (row.deletedAt !== null) {
    item.resend = true;
    return;
  }
  const times = { ...fields };
  if (at !== undefined) {
    for (const field of Object.keys(highlight)) times[field] ??= at;
    if (at > row.putAt) {
      row.putAt = at;
      row.dirty = true;
    }
  }
  for (const [field, when] of Object.entries(times)) {
    if (field === 'id') continue;
    if (when >= clockOf(row, field)) {
      if (row.clocks[field] !== when || !same(row.data[field], highlight[field])) {
        setField(row, field, highlight[field], when);
      }
    } else if (!same(row.data[field], highlight[field])) {
      item.resend = true;
    }
  }
}

const newRow = (
  { id, itemType }: HighlightChange,
  data: Record<string, unknown>,
  putAt: number,
  deletedAt: number | null
): HighlightRow => ({
  id,
  itemType,
  data,
  clocks: { '*': putAt },
  putAt,
  deletedAt,
  movedTo: null,
  dirty: true,
});

/** What an app that sends an item's whole list means by it. */
function listChanges(
  item: Item,
  itemType: string,
  highlights: HighlightData[],
  at: number,
  mode: 'replace' | 'merge'
): HighlightChange[] {
  const change = { itemKey: item.key, itemType };
  if (mode === 'merge') return highlights.map((h) => ({ ...change, id: h.id, highlight: h, at }));
  // A list from before the last write can't say which of its highlights are new and
  // which were removed since: it's let go, as it always was.
  if (at < (item.list?.client_updated_at ?? 0)) return [];
  const changes: HighlightChange[] = [];
  const listed = new Set<string>();
  for (const h of highlights) {
    listed.add(h.id);
    const row = item.rows.get(h.id);
    if (!row || row.deletedAt !== null) {
      changes.push({ ...change, id: h.id, highlight: h, at });
      continue;
    }
    const fields: Record<string, number> = {};
    for (const field of new Set([...Object.keys(row.data), ...Object.keys(h)])) {
      if (!same(row.data[field], h[field])) fields[field] = at;
    }
    if (Object.keys(fields).length > 0) changes.push({ ...change, id: h.id, highlight: h, fields });
  }
  for (const row of live(item)) {
    if (!listed.has(row.id)) changes.push({ ...change, id: row.id, highlight: null, at });
  }
  return changes;
}

/** These items, and any their highlights were moved to. */
async function loadItems(env: Env, did: string, keys: string[]): Promise<Map<string, Item>> {
  const items = new Map<string, Item>();
  for (let wanted = keys; wanted.length > 0;) {
    const found = await readItems(env, did, wanted);
    for (const [key, item] of found) items.set(key, item);
    const moved = [...found.values()].flatMap((item) =>
      [...item.rows.values()].flatMap((row) => row.movedTo ?? [])
    );
    wanted = [...new Set(moved)].filter((key) => !items.has(key));
  }
  return items;
}

async function readItems(env: Env, did: string, keys: string[]): Promise<Map<string, Item>> {
  const wanted = JSON.stringify(keys);
  const [lists, rows] = await env.DB.batch([
    env.DB.prepare(
      `SELECT item_key, item_type, props, rkey, updated_at, client_updated_at, deleted_at
         FROM item_labels_cache
        WHERE user_did = ? AND label = 'highlights'
          AND item_key IN (SELECT value FROM json_each(?))`
    ).bind(did, wanted),
    env.DB.prepare(
      `SELECT item_key, highlight_id, item_type, data, clocks, put_at, deleted_at, moved_to
         FROM highlights
        WHERE user_did = ? AND item_key IN (SELECT value FROM json_each(?))
        ORDER BY id`
    ).bind(did, wanted),
  ]);
  const items = new Map<string, Item>(
    keys.map((key) => [key, { key, list: undefined, rows: new Map(), at: 0, resend: false }])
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
    moved_to: string | null;
  }[]) {
    items.get(row.item_key)!.rows.set(row.highlight_id, {
      id: row.highlight_id,
      itemType: row.item_type,
      data: JSON.parse(row.data),
      clocks: JSON.parse(row.clocks),
      putAt: row.put_at,
      deletedAt: row.deleted_at,
      movedTo: row.moved_to,
      dirty: false,
    });
  }
  return items;
}

/** The rows that changed, and the list they make, for each item: all of it or nothing. */
function writeItems(env: Env, did: string, items: Iterable<Item>): D1PreparedStatement[] {
  // The clock as this goes in, not as the request began: a device's cursor may
  // already be past that.
  const now = Math.floor(Date.now() / 1000);
  const guards: D1PreparedStatement[] = [];
  const writes: D1PreparedStatement[] = [];
  let chunk: string[] = [];
  let size = 0;
  const flush = () => {
    if (chunk.length === 0) return;
    writes.push(
      env.DB.prepare(
        `INSERT INTO highlights
           (user_did, item_key, highlight_id, item_type, data, clocks, put_at, deleted_at, moved_to, updated_at)
         SELECT ?, value ->> '$.key', value ->> '$.id', value ->> '$.type', value ->> '$.data',
                value ->> '$.clocks', value ->> '$.putAt', value ->> '$.deletedAt', value ->> '$.movedTo', ?
           FROM json_each(?) WHERE true
         ON CONFLICT(user_did, item_key, highlight_id) DO UPDATE SET
           item_type = excluded.item_type, data = excluded.data, clocks = excluded.clocks,
           put_at = excluded.put_at, deleted_at = excluded.deleted_at,
           moved_to = excluded.moved_to, updated_at = excluded.updated_at`
      ).bind(did, now, `[${chunk.join(',')}]`)
    );
    chunk = [];
    size = 0;
  };

  for (const item of items) {
    const dirty = [...item.rows.values()].filter((row) => row.dirty);
    if (dirty.length === 0 && !item.resend) continue;
    // Someone else wrote this item since it was read: json() of nothing valid fails
    // the whole batch, and it's worked out again from what's there now. (Each write
    // here gives the list a new rkey, so two in one second still differ.)
    const { list } = item;
    guards.push(
      env.DB.prepare(
        `SELECT json(CASE WHEN ${
          list
            ? `EXISTS (SELECT 1 FROM item_labels_cache
                        WHERE user_did = ? AND item_key = ? AND label = 'highlights'
                          AND props IS ? AND rkey IS ? AND updated_at IS ? AND client_updated_at IS ? AND deleted_at IS ?)`
            : `NOT EXISTS (SELECT 1 FROM item_labels_cache
                        WHERE user_did = ? AND item_key = ? AND label = 'highlights')`
        } THEN '1' ELSE 'moved' END)`
      ).bind(
        did,
        item.key,
        ...(list
          ? [list.props, list.rkey, list.updated_at, list.client_updated_at, list.deleted_at]
          : [])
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
        movedTo: row.movedTo,
      });
      if (size + json.length > ROWS_JSON_BUDGET) flush();
      chunk.push(json);
      size += json.length;
    }

    const highlights = live(item).map((row) => row.data);
    // Emptied, it keeps what it last held, as a deleted label does: that's where
    // the notes-app sync finds which page to update (export/collect.ts).
    const empty = highlights.length === 0;
    const updatedAt = Math.max(now, list?.updated_at ?? 0);
    writes.push(
      env.DB.prepare(
        `INSERT INTO item_labels_cache
           (user_did, item_key, item_type, label, props, rkey, created_at, updated_at, client_updated_at, deleted_at)
         VALUES (?, ?, ?, 'highlights', ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_did, item_key, label) DO UPDATE SET
           props = excluded.props, rkey = excluded.rkey, updated_at = excluded.updated_at,
           client_updated_at = MAX(excluded.client_updated_at,
                                   COALESCE(item_labels_cache.client_updated_at, 0)),
           deleted_at = excluded.deleted_at`
      ).bind(
        did,
        item.key,
        list?.item_type ?? [...item.rows.values()][0].itemType,
        empty && list?.props ? list.props : JSON.stringify({ highlights }),
        generateTid(),
        now,
        updatedAt,
        item.at,
        empty ? updatedAt : null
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
  change: (items: Map<string, Item>) => void,
  /** Written in the same transaction, first. */
  alongside: D1PreparedStatement[] = []
): Promise<D1Result[]> {
  for (let attempt = 1; ; attempt++) {
    const items = await loadItems(env, did, keys);
    for (const item of items.values()) foldList(item);
    change(items);
    const statements = [...alongside, ...writeItems(env, did, items.values())];
    if (statements.length === 0) return [];
    try {
      return await env.DB.batch(statements);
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
  /** Written with the last of them. */
  alongside: D1PreparedStatement[] = []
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
    await updateItems(
      env,
      did,
      keys,
      (items) => {
        for (const change of batch) {
          let item = items.get(change.itemKey)!;
          for (const alias of aliasesOf(change)) {
            moveRows(items.get(alias)!, item, changedAt(change));
          }
          // A device that hasn't heard the item settled on another key still means this one.
          for (let to; (to = item.rows.get(change.id)?.movedTo);) item = items.get(to)!;
          applyChange(item, change);
        }
      },
      i + ITEMS_PER_BATCH >= groups.length ? alongside : []
    );
  }
}

/**
 * File what's kept under an item's old keys under the one it goes by now, in one
 * transaction with the statements that rename it. Answers with those statements' results.
 */
export async function moveHighlights(
  env: Env,
  did: string,
  from: string[],
  to: string,
  renaming: D1PreparedStatement[]
): Promise<D1Result[]> {
  const old = from.filter((key) => key !== to);
  return updateItems(
    env,
    did,
    [to, ...old],
    (items) => {
      for (const key of old) {
        const item = items.get(key)!;
        // Not now: an older app's list sent late would look older than the move, and be let go.
        const { list } = item;
        if (list) moveRows(item, items.get(to)!, list.client_updated_at ?? list.updated_at * 1000);
      }
    },
    renaming
  );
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
  }
): Promise<void> {
  const { itemKey, itemType, highlights, mode = 'replace' } = list;
  // A merge always lands, however long ago it was made.
  const at = mode === 'merge' ? Date.now() : list.at;
  await updateItems(env, did, [itemKey], (items) => {
    const item = items.get(itemKey)!;
    for (const change of listChanges(item, itemType, highlights, at, mode)) {
      applyChange(item, change);
    }
    item.at = Math.min(item.at, list.at);
  });
}
