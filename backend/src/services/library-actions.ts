/**
 * What a reader did in an app that keeps a copy of the library (POST /api/library/actions):
 * the other half of library-sync.ts. An app queues each thing as it happens and sends the
 * queue when it can. An action names a save by its rkey and nothing else: which of the
 * save's names each label goes under is settled here, as the web app does it
 * (frontend/src/lib/utils/savedPile.ts, highlightAliases.ts).
 *
 * Every action has an id, a UUID the app makes, and a time. The id is stored in the same
 * transaction as what the action did (or, where it goes through a route, right after it),
 * so sending it again is harmless. Between two devices the later time wins for the archive,
 * the Shelf, the Desk, reminders, places and each field of a highlight; tags and readings add up.
 * Nothing keeps when a detail, one tag or an order was last changed, or a save was taken out
 * of a collection, so there the last to arrive wins, as between two web tabs.
 *
 * What each one does to a library is written down as cases in shared/library/cases, which
 * the apps run too.
 *
 * Left to the app: a highlight published to Margin has a public copy (`marginRkey`), which
 * this doesn't touch. It's removed there first, as the web app does.
 */
import type { Env, Session } from '../types';
import type { SaveBacking } from '../routes/settings';
import { clockShift, isHighlight } from '../routes/labels';
import { handleDeleteSavedMany, handleUpdateSaved } from '../routes/saved';
import { addItem, handleShelfCollections, linkedChanged } from '../routes/shelf';
import { clampClientUpdatedAt } from '../utils/delta-cursor';
import { isValidRkey } from '../utils/validation';
import { rowToView } from './backing/sync';
import { applyHighlightChanges, type HighlightChange } from './highlight-store';
import {
  isNumber,
  mergeStarts,
  namesOf,
  parseProps,
  READING_GAP_MS,
  SAVE_LABELS,
  selectSaves,
  SHELVED_KINDS,
  startsOf,
  type Props,
  type SaveRow,
} from './library-sync';
import { nudgeSearchIndex } from './search-index';
import { nudgeHighlightsSync } from './spaces/highlights-sync';

/** Most actions one request takes: each may take a dozen queries, of the 1,000 D1 allows. */
export const MAX_ACTIONS = 50;
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 64;
/** Characters of JSON. An item's highlights share one 2 MB value. */
const MAX_HIGHLIGHT = 100_000;
const MAX_ATTEMPTS = 5;

/** Refused: sending it again won't help, so the app drops it and takes the library as it is. */
export type ActionResult = { ok: true } | { ok: false; error: string };

const OK: ActionResult = { ok: true };
const refuse = (error: string): ActionResult => ({ ok: false, error });

type Action = Record<string, unknown>;

interface NamedSave {
  rkey: string;
  /** Every name it may be labelled under, and those one kind of label is found by. */
  names: ReturnType<typeof namesOf>;
  /** The names the web app looks for its archive, Shelf and reminder state under. */
  pile: string[];
  /** The one its tags and places go under, and the one its readings and highlights do. */
  display: string;
  canonical: string;
  itemType: string;
  shelvedByKind: boolean;
  savedAt: number;
}

function nameSave(row: SaveRow): NamedSave {
  const view = rowToView(row);
  const { itemGuid: guid, uri, url } = view;
  return {
    rkey: row.rkey,
    names: namesOf(row, view),
    pile: [...new Set([guid, uri, url, row.rkey].filter((n): n is string => !!n))],
    display: uri || guid || row.rkey,
    canonical: guid || uri || row.rkey,
    itemType:
      view.source === 'document' ? 'document' : view.source === 'feed' ? 'article' : 'saved',
    shelvedByKind: SHELVED_KINDS.has(view.contentType),
    savedAt: Date.parse(view.savedAt),
  };
}

/** A label as it is in the database. */
interface LabelRow {
  item_key: string;
  item_type: string;
  label: string;
  props: string | null;
  updated_at: number;
  client_updated_at: number | null;
  deleted_at: number | null;
}

interface Label {
  key: string;
  label: string;
  itemType: string;
  props: Props;
  at: number;
  live: boolean;
  dirty: boolean;
  /** As read; none if it's new. */
  was?: LabelRow;
}

/** The labels of the saves some actions name, changed here and written together. */
class Labels {
  private rows = new Map<string, Label>();
  /** Saves taken off the Shelf, so out of the collections they were put in by then. */
  leaving: { rkey: string; at: number }[] = [];

  static async load(env: Env, did: string, names: string[]): Promise<Labels> {
    const labels = new Labels();
    const { results } = await env.DB.prepare(
      `SELECT item_key, item_type, label, props, updated_at, client_updated_at, deleted_at
         FROM item_labels_cache
        WHERE user_did = ? AND item_key IN (SELECT value FROM json_each(?))
          AND label IN (SELECT value FROM json_each(?))`
    )
      .bind(
        did,
        JSON.stringify(names),
        JSON.stringify(SAVE_LABELS.filter((label) => label !== 'highlights'))
      )
      .all<LabelRow>();
    for (const row of results) {
      labels.rows.set(`${row.item_key}\0${row.label}`, {
        key: row.item_key,
        label: row.label,
        itemType: row.item_type,
        props: parseProps(row.props),
        at: row.client_updated_at ?? row.updated_at * 1000,
        live: row.deleted_at === null,
        dirty: false,
        was: row,
      });
    }
    return labels;
  }

  /** This label under each of the save's names that has it, removed ones too. */
  of(save: NamedSave, label: string): Label[] {
    return save.names.for(label).flatMap((name) => this.rows.get(`${name}\0${label}`) ?? []);
  }

  live(save: NamedSave, label: string): Label[] {
    return this.of(save, label).filter((row) => row.live);
  }

  /** Whether the reader has set or cleared it since `at`, on this device or another. */
  setSince(save: NamedSave, label: string, at: number): boolean {
    return this.of(save, label).some((row) => row.at > at);
  }

  put(save: NamedSave, key: string, label: string, props: Props, at: number, live = true): void {
    const id = `${key}\0${label}`;
    const row = this.rows.get(id);
    this.rows.set(id, {
      key,
      label,
      itemType: row?.itemType ?? save.itemType,
      props,
      at: Math.max(at, row?.at ?? 0),
      live,
      dirty: true,
      was: row?.was,
    });
  }

  /** Off under every name, and noted under `key` even if it wasn't on: an older "on" may be on its way. */
  clear(save: NamedSave, key: string, label: string, at: number): void {
    for (const name of new Set([key, ...this.live(save, label).map((row) => row.key)])) {
      this.put(save, name, label, this.rows.get(`${name}\0${label}`)?.props ?? {}, at, false);
    }
  }

  /**
   * All of it, with `done`, or nothing: false if something else changed one of these
   * labels since they were read. Answers with the collections that lost a save.
   */
  async write(env: Env, did: string, done: D1PreparedStatement): Promise<string[] | false> {
    const dirty = [...this.rows.values()].filter((row) => row.dirty);
    const now = Math.floor(Date.now() / 1000);
    const read = dirty.map(({ key, label, was }) => ({
      key,
      label,
      props: was?.props ?? null,
      updated: was?.updated_at ?? null,
      client: was?.client_updated_at ?? null,
      deleted: was?.deleted_at ?? null,
    }));
    const statements = [
      // json() of nothing valid fails the whole batch (as in highlight-store.ts).
      env.DB.prepare(
        `SELECT json(CASE WHEN EXISTS (
           SELECT 1 FROM json_each(?) j LEFT JOIN item_labels_cache l
             ON l.user_did = ? AND l.item_key = j.value ->> '$.key' AND l.label = j.value ->> '$.label'
            WHERE l.props IS NOT j.value ->> '$.props'
               OR l.updated_at IS NOT j.value ->> '$.updated'
               OR l.client_updated_at IS NOT j.value ->> '$.client'
               OR l.deleted_at IS NOT j.value ->> '$.deleted'
         ) THEN 'moved' ELSE '1' END)`
      ).bind(JSON.stringify(read), did),
      env.DB.prepare(
        `INSERT INTO item_labels_cache
           (user_did, item_key, item_type, label, props, created_at, updated_at, client_updated_at, deleted_at)
         SELECT ?1, value ->> '$.key', value ->> '$.type', value ->> '$.label', value ->> '$.props',
                ?2, ?2, value ->> '$.at', CASE WHEN value ->> '$.live' THEN NULL ELSE ?2 END
           FROM json_each(?3) WHERE true
         ON CONFLICT(user_did, item_key, label) DO UPDATE SET
           props = excluded.props, updated_at = excluded.updated_at,
           client_updated_at = excluded.client_updated_at, deleted_at = excluded.deleted_at`
      ).bind(
        did,
        now,
        JSON.stringify(
          dirty.map((row) => ({
            key: row.key,
            type: row.itemType,
            label: row.label,
            props: JSON.stringify(row.props),
            at: row.at,
            live: row.live,
          }))
        )
      ),
      env.DB.prepare(
        `DELETE FROM shelf_collection_items
          WHERE user_did = ?1 AND saved_rkey IN (SELECT value ->> '$.rkey' FROM json_each(?2))
            AND added_at <= (SELECT MAX(value ->> '$.at') / 1000 FROM json_each(?2)
                              WHERE value ->> '$.rkey' = saved_rkey)
         RETURNING collection_id`
      ).bind(did, JSON.stringify(this.leaving)),
      done,
    ];
    try {
      const [, , left] = await env.DB.batch<{ collection_id: string }>(statements);
      return [...new Set(left.results.map((row) => row.collection_id))];
    } catch (error) {
      if (error instanceof Error && error.message.includes('malformed JSON')) return false;
      throw error;
    }
  }
}

const isWhole = (n: unknown, min: number) => Number.isInteger(n) && (n as number) >= min;

const tagsOf = (row: Label): string[] =>
  Array.isArray(row.props.tags)
    ? row.props.tags.filter((t): t is string => typeof t === 'string')
    : [];

/** On under `name` and wherever it's on already, or off (null), unless changed since. */
function setState(
  labels: Labels,
  save: NamedSave,
  label: 'kept' | 'desk' | 'resurface',
  props: Props | null,
  at: number,
  name = save.pile[0]
): boolean {
  if (labels.setSince(save, label, at)) return false;
  if (props === null) labels.clear(save, name, label, at);
  else {
    for (const key of new Set([name, ...labels.live(save, label).map((row) => row.key)])) {
      labels.put(save, key, label, props, at);
    }
  }
  return true;
}

/** Actions that only set labels. */
const LABEL_ACTIONS: Record<
  string,
  (
    labels: Labels,
    save: NamedSave,
    action: Action,
    at: number,
    /** One of the device's times, by our clock. */
    byOurs: (time: number) => number
  ) => ActionResult
> = {
  // { archived }: takes it off the Desk too
  archive(labels, save, { archived }, at) {
    if (typeof archived !== 'boolean') return refuse('archived must be true or false');
    if (labels.setSince(save, 'archived', at)) return OK;
    if (archived) {
      for (const key of save.pile) labels.put(save, key, 'archived', { archivedAt: at }, at);
      // Noted even if it wasn't on: an older pin, arriving late, mustn't put it there.
      setState(labels, save, 'desk', null, at, save.canonical);
    } else {
      labels.clear(save, save.pile[0], 'archived', at);
    }
    return OK;
  },

  // { shelved }: off takes it out of its collections too
  shelve(labels, save, { shelved }, at) {
    if (typeof shelved !== 'boolean') return refuse('shelved must be true or false');
    // Off by its kind needs no saying.
    const props = shelved || save.shelvedByKind ? { kept: shelved, keptAt: at } : null;
    if (setState(labels, save, 'kept', props, at) && !shelved) {
      labels.leaving.push({ rkey: save.rkey, at });
    }
    return OK;
  },

  // { tag, on }: one tag at a time, so two devices' tags add up
  tag(labels, save, { tag: raw, on }, at) {
    const tag = typeof raw === 'string' ? raw.trim() : '';
    if (!tag || typeof on !== 'boolean') return refuse('tag and on are required');
    if (tag.length > MAX_TAG_LENGTH) return refuse('The tag is too long');
    const rows = labels.live(save, 'tagged');
    const tagged = rows.filter((row) => tagsOf(row).includes(tag));
    if (on) {
      if (tagged.length > 0) return OK;
      if (new Set(rows.flatMap(tagsOf)).size >= MAX_TAGS) {
        return refuse(`A save can have at most ${MAX_TAGS} tags`);
      }
      const here = rows.find((row) => row.key === save.display);
      const tags = [...(here ? tagsOf(here) : []), tag];
      labels.put(save, save.display, 'tagged', { tags }, at);
      return OK;
    }
    for (const row of tagged) {
      const tags = tagsOf(row).filter((t) => t !== tag);
      labels.put(save, row.key, 'tagged', { tags }, at, tags.length > 0);
    }
    return OK;
  },

  // { place }: pinned to the Desk there, or off it (null). Any number: one between two others
  // puts it between them, so moving a piece changes that one alone.
  desk(labels, save, { place }, at) {
    if (place !== null && !isNumber(place)) return refuse('place must be a number or null');
    // Done since, which takes it off.
    if (labels.live(save, 'archived').some((row) => row.at > at)) return OK;
    // Never under its address, which can be another save's guid.
    const props = place === null ? null : { place };
    setState(labels, save, 'desk', props, at, save.canonical);
    return OK;
  },

  // { resurfaceAt }: when it should come back, or null
  resurface(labels, save, { resurfaceAt }, at, byOurs) {
    if (resurfaceAt !== null && !isNumber(resurfaceAt)) {
      return refuse('resurfaceAt must be a time or null');
    }
    const props = resurfaceAt === null ? null : { at: byOurs(resurfaceAt), setAt: at };
    setState(labels, save, 'resurface', props, at);
    return OK;
  },

  // { paragraphIndex, totalParagraphs }
  progress(labels, save, { paragraphIndex, totalParagraphs }, at) {
    if (!isWhole(paragraphIndex, 0) || !isWhole(totalParagraphs, 0)) {
      return refuse('paragraphIndex and totalParagraphs are required');
    }
    // The web notes "opened, not begun" as -1, which isn't a place.
    const later = labels
      .of(save, 'readProgress')
      .some((row) => row.at > at && row.props.paragraphIndex !== -1);
    if (!later) {
      const props = { paragraphIndex, totalParagraphs, lastReadAt: at };
      labels.put(save, save.display, 'readProgress', props, at);
    }
    return OK;
  },

  // { place: { page, at, pages? } }: `at` is how far down the page, 0 to 1
  pdfPlace(labels, save, { place }, at) {
    const { page, at: down, pages } = (place ?? {}) as Record<string, unknown>;
    if (
      !isWhole(page, 1) ||
      !isNumber(down) ||
      down < 0 ||
      down > 1 ||
      (pages !== undefined && !isWhole(pages, page as number))
    ) {
      return refuse('Invalid place');
    }
    if (!labels.setSince(save, 'pdfPlace', at)) {
      const props = { page, at: down, ...(pages ? { pages } : {}), lastReadAt: at };
      labels.put(save, save.display, 'pdfPlace', props, at);
    }
    return OK;
  },

  // { startedAt }: a reading of it began then
  reading(labels, save, { startedAt: sent }, at, byOurs) {
    if (!isNumber(sent)) return refuse('startedAt must be a time');
    const startedAt = Math.min(byOurs(sent), at);
    const rows = labels.live(save, 'readings');
    // Part of one that began before. (One that began after becomes part of this.)
    const known = mergeStarts(rows.flatMap(startsOf)).some(
      (t) => t <= startedAt && startedAt - t < READING_GAP_MS
    );
    if (known) return OK;
    const here = rows.find((row) => row.key === save.canonical);
    const starts = [...(here ? startsOf(here) : []), startedAt].sort((a, b) => a - b);
    const readings = starts.map((t) => ({ startedAt: t }));
    labels.put(save, save.canonical, 'readings', { readings }, at);
    return OK;
  },
};

/** { highlightId, highlight, fields? }: added or removed (null) then, or edited in those fields. */
function highlightChange(
  save: NamedSave,
  { highlightId: id, highlight, fields }: Action,
  at: number
): HighlightChange | null {
  if (typeof id !== 'string' || !id) return null;
  if (highlight !== null) {
    if (!isHighlight(highlight) || highlight.id !== id) return null;
    if (JSON.stringify(highlight).length > MAX_HIGHLIGHT) return null;
  }
  const change = {
    id,
    itemKey: save.canonical,
    itemType: save.itemType,
    aliases: save.names.for('highlights'),
    highlight,
  };
  if (fields === undefined) return { ...change, at };
  if (
    highlight === null ||
    !Array.isArray(fields) ||
    fields.length === 0 ||
    !fields.every((f) => typeof f === 'string')
  ) {
    return null;
  }
  return { ...change, fields: Object.fromEntries(fields.map((field) => [field, at])) };
}

export async function applyLibraryActions(
  request: Request,
  env: Env,
  session: Session,
  ctx: ExecutionContext,
  backing: SaveBacking,
  sent: unknown[],
  deviceNow: unknown
): Promise<ActionResult[]> {
  const { did } = session;
  const nowMs = Date.now();
  const shift = clockShift(deviceNow, nowMs);
  const byOurs = (time: number) => time + shift;
  const actions = sent.map((a) =>
    a && typeof a === 'object' && !Array.isArray(a) ? (a as Action) : {}
  );
  const idOf = (action: Action) =>
    typeof action.id === 'string' && action.id.length <= 64 ? action.id : '';

  const { done, now: nameNow, saves } = await look(env, did, backing, actions, idOf);
  const results: ActionResult[] = [];
  /** Where each id was first sent: the same one again has the same answer. */
  const firstAt = new Map<string, number>();
  const linked = new Set<string>();

  /** Says these are done, in whatever transaction it's part of. */
  const record = (indexes: number[]) =>
    env.DB.prepare(
      `INSERT INTO library_actions (user_did, id, done_at)
       SELECT ?, value, ? FROM json_each(?) WHERE true
       ON CONFLICT DO NOTHING`
    ).bind(
      did,
      Math.floor(Date.now() / 1000),
      JSON.stringify(indexes.map((i) => idOf(actions[i])))
    );

  /** Through the route the web app uses, so its rules hold here too. */
  const through = async (
    route: (request: Request) => Promise<Response>,
    method: string,
    path: string,
    body?: unknown
  ): Promise<ActionResult> => {
    const headers = new Headers(request.headers);
    headers.delete('Content-Length');
    const response = await route(
      new Request(new URL(path, request.url), {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    );
    if (response.ok) return OK;
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    if (response.status >= 500 || response.status === 401) {
      throw new Error(`${method} ${path}: ${response.status} ${error ?? ''}`);
    }
    return refuse(error ?? 'Refused');
  };
  const shelf = (method: string, path: string, body?: unknown) =>
    through((r) => handleShelfCollections(r, env, session, ctx), method, path, body);

  // Label actions one after another are worked out and written together.
  let waiting: { index: number; save: NamedSave; at: number }[] = [];
  const flushLabels = async () => {
    const run = waiting;
    waiting = [];
    if (run.length === 0) return;
    const names = [...new Set(run.flatMap(({ save }) => save.names.all))];
    for (let attempt = 1; ; attempt++) {
      const labels = await Labels.load(env, did, names);
      for (const { index, save, at } of run) {
        const action = actions[index];
        results[index] = LABEL_ACTIONS[action.type as string](labels, save, action, at, byOurs);
      }
      const ok = run.map(({ index }) => index).filter((index) => results[index].ok);
      const left = await labels.write(env, did, record(ok));
      if (left) {
        for (const id of left) linked.add(id);
        return;
      }
      if (attempt >= MAX_ATTEMPTS) throw new Error('Labels kept changing');
    }
  };

  // Highlights and deletions wait for the end.
  const highlights = new Map<string, { index: number; change: HighlightChange }[]>();
  const deleted = new Map<string, number>();

  /** What isn't a label. Undefined: answered at the end. */
  const apply = async (
    index: number,
    action: Action,
    save: NamedSave | undefined,
    at: number
  ): Promise<ActionResult | undefined> => {
    const { type, name, description, pinned } = action;
    const id = typeof action.collection === 'string' ? action.collection : '';
    const collection = `/api/shelf/collections/${id}`;
    switch (type) {
      case 'createCollection': // { collection, name, description? }: the app makes the id, a TID
        return shelf('POST', '/api/shelf/collections', { id, name, description });
      case 'orderCollections': // { collections }
        return shelf('PUT', '/api/shelf/collections', { ids: action.collections });
      case 'editCollection': // { collection, name?, description?, pinned? }
      case 'deleteCollection':
      case 'orderCollection': // { collection, saves }
      case 'collect': // { collection, save, on }
        if (!isValidRkey(id)) return refuse('Invalid collection');
    }
    switch (type) {
      case 'editCollection':
        return shelf('PATCH', collection, { name, description, pinned });
      case 'deleteCollection':
        return shelf('DELETE', collection);
      case 'orderCollection': {
        const { saves } = action;
        const rkeys = Array.isArray(saves) ? saves.map((r) => nameNow.get(r) ?? r) : saves;
        return shelf('PUT', `${collection}/items`, { rkeys });
      }
    }

    if (!save) {
      // Gone already, which is what these ask for.
      const gone = type === 'delete' || (type === 'collect' && action.on === false);
      return gone ? OK : refuse('No such save');
    }
    switch (type) {
      case 'collect': {
        if (typeof action.on !== 'boolean') return refuse('on must be true or false');
        if (action.on) {
          // Taken off the Shelf since, so out of its collections.
          const off = await env.DB.prepare(
            `SELECT 1 FROM item_labels_cache
              WHERE user_did = ? AND item_key IN (SELECT value FROM json_each(?))
                AND label = 'kept' AND client_updated_at > ?
                AND (deleted_at IS NOT NULL OR props ->> '$.kept' = 0)`
          )
            .bind(did, JSON.stringify(save.names.for('kept')), at)
            .first();
          if (off) return OK;
          const add = (r: Request) => addItem(r, env, session, null, id);
          const body = { rkey: save.rkey, addedAt: at };
          const result = await through(add, 'POST', `${collection}/items`, body);
          if (result.ok) linked.add(id);
          return result;
        }
        // Unless it was put back since.
        await env.DB.prepare(
          `DELETE FROM shelf_collection_items
            WHERE user_did = ? AND collection_id = ? AND saved_rkey = ? AND added_at <= ? / 1000`
        )
          .bind(did, id, save.rkey, at)
          .run();
        linked.add(id);
        return OK;
      }
      case 'highlight': {
        const change = highlightChange(save, action, at);
        if (!change) return refuse('Invalid highlight');
        highlights.set(save.rkey, [...(highlights.get(save.rkey) ?? []), { index, change }]);
        return undefined;
      }
      case 'edit': {
        // { title?, author?, description?, publishedAt? }
        const { title, author, description, publishedAt } = action;
        const edit = { title, author, description, publishedAt };
        const path = `/api/saved/${save.rkey}`;
        return through((r) => handleUpdateSaved(r, env), 'PATCH', path, edit);
      }
      case 'delete':
        deleted.set(save.rkey, index);
        return undefined;
    }
    return refuse('Unknown action');
  };

  try {
    for (const [index, action] of actions.entries()) {
      const id = idOf(action);
      if (!id) {
        results[index] = refuse('id is required');
        continue;
      }
      if (firstAt.has(id)) continue;
      firstAt.set(id, index);
      if (done.has(id)) {
        results[index] = OK;
        continue;
      }
      const at = clampClientUpdatedAt(isNumber(action.at) ? byOurs(action.at) : undefined, nowMs);
      const rkey = typeof action.save === 'string' ? action.save : '';
      const known = saves.get(rkey) ?? saves.get(nameNow.get(rkey) ?? '');
      const { type } = action;
      if (known && known.rkey !== rkey && at < known.savedAt) {
        // Put away, then saved again elsewhere: saving it again was the last word.
        if (type === 'delete' || type === 'archive') {
          results[index] = OK;
          continue;
        }
      }
      const save = known && !deleted.has(known.rkey) ? known : undefined;
      if (save && typeof action.type === 'string' && Object.hasOwn(LABEL_ACTIONS, action.type)) {
        waiting.push({ index, save, at });
        continue;
      }
      await flushLabels();
      const result = await apply(index, action, save, at);
      if (!result) continue;
      results[index] = result;
      if (result.ok) await record([index]).run();
    }
    await flushLabels();

    for (const group of highlights.values()) {
      const indexes = group.map(({ index }) => index);
      const changes = group.map(({ change }) => change);
      let result = OK;
      try {
        await applyHighlightChanges(env, did, changes, [record(indexes)]);
      } catch (error) {
        // One save with more highlights than fit mustn't hold up everything after it.
        if (!/too ?big/i.test(String(error))) throw error;
        result = refuse('This save has too many highlights');
      }
      for (const index of indexes) results[index] = result;
    }

    if (deleted.size > 0) {
      // Saved again some day, under the same guid, it isn't back on the Desk.
      const names = [...deleted.keys()].flatMap((rkey) => saves.get(rkey)?.names.for('desk') ?? []);
      await env.DB.prepare(
        `UPDATE item_labels_cache
            SET deleted_at = ?1, updated_at = ?1, client_updated_at = MAX(COALESCE(client_updated_at, 0), ?2)
          WHERE user_did = ?3 AND label = 'desk' AND deleted_at IS NULL
            AND item_key IN (SELECT value FROM json_each(?4))`
      )
        .bind(Math.floor(nowMs / 1000), nowMs, did, JSON.stringify(names))
        .run();
      const route = (r: Request) => handleDeleteSavedMany(r, env, ctx);
      const body = { rkeys: [...deleted.keys()] };
      const result = await through(route, 'POST', '/api/saved/delete', body);
      for (const index of deleted.values()) results[index] = result;
      if (result.ok) await record([...deleted.values()]).run();
    }
  } finally {
    // What did go in has its effects, also when the rest has to be sent again.
    if (highlights.size > 0) ctx.waitUntil(nudgeHighlightsSync(env, session));
    ctx.waitUntil(nudgeSearchIndex(env, did, { reconcileSaved: deleted.size > 0 }));
    if (linked.size > 0) await linkedChanged(env, session, ctx, [...linked]);
  }
  return actions.map((action, index) => results[index] ?? results[firstAt.get(idOf(action))!]);
}

/** The saves these actions name, whichever are done already, and what re-keyed saves go by now. */
async function look(
  env: Env,
  did: string,
  backing: SaveBacking,
  actions: Action[],
  idOf: (action: Action) => string
) {
  const strings = (list: unknown[]) => [...new Set(list.filter((v) => typeof v === 'string'))];
  const sent = strings(actions.map((action) => action.save)) as string[];
  const ordered = strings(
    actions.flatMap((action) => (Array.isArray(action.saves) ? action.saves : []))
  );
  const [doneRows, rekeyed] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id FROM library_actions
        WHERE user_did = ? AND id IN (SELECT value FROM json_each(?))`
    ).bind(did, JSON.stringify(actions.map(idOf))),
    env.DB.prepare(
      `SELECT old_rkey, rkey FROM saved_rekeys
        WHERE user_did = ? AND old_rkey IN (SELECT value FROM json_each(?))`
    ).bind(did, JSON.stringify([...sent, ...ordered])),
  ]);
  const now = new Map(
    (rekeyed.results as { old_rkey: string; rkey: string }[]).map((r) => [r.old_rkey, r.rkey])
  );
  const collectionUri = backing.provider === 'skyreader' ? null : backing.collectionUri;
  const rkeys = [...new Set(sent.flatMap((rkey) => [rkey, now.get(rkey) ?? rkey]))];
  const { results } = await selectSaves(env, did, collectionUri, rkeys).all<SaveRow>();
  return {
    done: new Set((doneRows.results as { id: string }[]).map((row) => row.id)),
    now,
    saves: new Map(results.map((row) => [row.rkey, nameSave(row)])),
  };
}
