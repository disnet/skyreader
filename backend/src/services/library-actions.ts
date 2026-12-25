/**
 * What a reader did in an app that keeps a copy of the library (POST /api/library/actions):
 * the other half of library-sync.ts. An app queues each thing as it happens and sends the
 * queue when it can. An action names a save by its rkey and nothing else: which of the
 * save's names each label goes under is settled here, as the web app does it
 * (frontend/src/lib/utils/savedPile.ts, highlightAliases.ts).
 *
 * Every action has an id and a time. The id makes sending it again harmless; the time
 * decides between two devices, the later winning. What each one does to a library is
 * written down as cases in shared/library/cases, which the apps run too.
 */
import type { Env, Session } from '../types';
import type { SaveBacking } from '../routes/settings';
import { clockShift, isHighlight, LABEL_UPSERT_CONFLICT } from '../routes/labels';
import { handleDeleteSavedMany, handleUpdateSaved } from '../routes/saved';
import { handleShelfCollections } from '../routes/shelf';
import { clampClientUpdatedAt } from '../utils/delta-cursor';
import { isValidRkey } from '../utils/validation';
import { rowToView } from './backing/sync';
import { applyHighlightChanges, type HighlightChange } from './highlight-store';
import {
  isNumber,
  namesOf,
  parseProps,
  READING_GAP_MS,
  SAVE_LABELS,
  selectSaves,
  SHELVED_KINDS,
  type Props,
  type SaveRow,
} from './library-sync';
import { nudgeSearchIndex } from './search-index';
import { nudgeHighlightsSync } from './spaces/highlights-sync';

/** Most actions one request takes: each may take a dozen queries, of the 1,000 D1 allows. */
export const MAX_ACTIONS = 50;
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 64;

/** Refused: sending it again won't help, so the app drops it and takes the library as it is. */
export type ActionResult = { ok: true } | { ok: false; error: string };

const OK: ActionResult = { ok: true };
const refuse = (error: string): ActionResult => ({ ok: false, error });

type Action = Record<string, unknown>;

interface NamedSave {
  rkey: string;
  /** Every name something of it may be filed under. */
  names: string[];
  /** The names the web app looks for its archive, Shelf and reminder state under. */
  pile: string[];
  /** The one its tags and places go under, and the one its readings and highlights do. */
  display: string;
  canonical: string;
  itemType: string;
  shelvedByKind: boolean;
}

function nameSave(row: SaveRow): NamedSave {
  const view = rowToView(row);
  const { itemGuid: guid, uri, url } = view;
  return {
    rkey: row.rkey,
    names: [...new Set(namesOf(row, view))],
    pile: [...new Set([guid, uri, url, row.rkey].filter((n): n is string => !!n))],
    display: uri || guid || row.rkey,
    canonical: guid || uri || row.rkey,
    itemType:
      view.source === 'document' ? 'document' : view.source === 'feed' ? 'article' : 'saved',
    shelvedByKind: SHELVED_KINDS.has(view.contentType),
  };
}

interface Label {
  key: string;
  label: string;
  itemType: string;
  props: Props;
  at: number;
  live: boolean;
  dirty: boolean;
}

/** The labels of the saves the actions name, changed here and written together at the end. */
class Labels {
  private rows = new Map<string, Label>();

  static async load(env: Env, did: string, names: string[]): Promise<Labels> {
    const labels = new Labels();
    if (names.length === 0) return labels;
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
      .all<{
        item_key: string;
        item_type: string;
        label: string;
        props: string | null;
        updated_at: number;
        client_updated_at: number | null;
        deleted_at: number | null;
      }>();
    for (const row of results) {
      labels.rows.set(`${row.item_key}\0${row.label}`, {
        key: row.item_key,
        label: row.label,
        itemType: row.item_type,
        props: parseProps(row.props),
        at: row.client_updated_at ?? row.updated_at * 1000,
        live: row.deleted_at === null,
        dirty: false,
      });
    }
    return labels;
  }

  /** This label under each of the save's names that has it, removed ones too. */
  of(save: NamedSave, label: string): Label[] {
    return save.names.flatMap((name) => this.rows.get(`${name}\0${label}`) ?? []);
  }

  live(save: NamedSave, label: string): Label[] {
    return this.of(save, label).filter((row) => row.live);
  }

  /** Whether the reader has set or cleared it since `at`, on this device or another. */
  setSince(save: NamedSave, label: string, at: number): boolean {
    return this.of(save, label).some((row) => row.at > at);
  }

  /** `at` never goes back: a write older than the row it lands on is refused by the server. */
  put(save: NamedSave, key: string, label: string, props: Props, at: number): void {
    const id = `${key}\0${label}`;
    const row = this.rows.get(id);
    this.rows.set(id, {
      key,
      label,
      itemType: row?.itemType ?? save.itemType,
      props,
      at: Math.max(at, row?.at ?? 0),
      live: true,
      dirty: true,
    });
  }

  clear(row: Label, at: number): void {
    row.live = false;
    row.at = Math.max(at, row.at);
    row.dirty = true;
  }

  async write(env: Env, did: string): Promise<void> {
    const dirty = [...this.rows.values()].filter((row) => row.dirty);
    if (dirty.length === 0) return;
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch(
      dirty.map((row) =>
        row.live
          ? env.DB.prepare(
              `INSERT INTO item_labels_cache
                 (user_did, item_key, item_type, label, props, created_at, updated_at, client_updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ${LABEL_UPSERT_CONFLICT}`
            ).bind(
              did,
              row.key,
              row.itemType,
              row.label,
              JSON.stringify(row.props),
              now,
              now,
              row.at
            )
          : env.DB.prepare(
              `UPDATE item_labels_cache SET deleted_at = ?1, updated_at = ?1, client_updated_at = ?2
                WHERE user_did = ?3 AND item_key = ?4 AND label = ?5
                  AND ?2 >= COALESCE(client_updated_at, 0)`
            ).bind(now, row.at, did, row.key, row.label)
      )
    );
  }
}

const tagsOf = (row: Label): string[] =>
  Array.isArray(row.props.tags)
    ? row.props.tags.filter((t): t is string => typeof t === 'string')
    : [];

const startsOf = (row: Label): number[] =>
  (Array.isArray(row.props.readings) ? row.props.readings : [])
    .map((r) => (r as { startedAt?: unknown } | null)?.startedAt)
    .filter(isNumber);

/** On or off under every name the web looks at, unless changed since. */
function setState(
  labels: Labels,
  save: NamedSave,
  label: 'kept' | 'resurface',
  props: Props | null,
  at: number
): boolean {
  if (labels.setSince(save, label, at)) return false;
  const live = labels.live(save, label);
  if (props === null) for (const row of live) labels.clear(row, at);
  else {
    for (const key of new Set([save.pile[0], ...live.map((row) => row.key)])) {
      labels.put(save, key, label, props, at);
    }
  }
  return true;
}

/** Actions that only set labels. */
const LABEL_ACTIONS: Record<
  string,
  (labels: Labels, save: NamedSave, action: Action, at: number) => ActionResult
> = {
  // { archived }
  archive(labels, save, { archived }, at) {
    if (typeof archived !== 'boolean') return refuse('archived must be true or false');
    if (labels.setSince(save, 'archived', at)) return OK;
    if (archived) {
      for (const key of save.pile) labels.put(save, key, 'archived', { archivedAt: at }, at);
    } else {
      for (const row of labels.live(save, 'archived')) labels.clear(row, at);
    }
    return OK;
  },

  // { tag, on }: one tag at a time, so two devices' tags add up
  tag(labels, save, { tag: raw, on }, at) {
    const tag = typeof raw === 'string' ? raw.trim().slice(0, MAX_TAG_LENGTH) : '';
    if (!tag || typeof on !== 'boolean') return refuse('tag and on are required');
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
      if (tags.length > 0) labels.put(save, row.key, 'tagged', { tags }, at);
      else labels.clear(row, at);
    }
    return OK;
  },

  // { resurfaceAt }: when it should come back, or null
  resurface(labels, save, { resurfaceAt }, at) {
    if (resurfaceAt !== null && !isNumber(resurfaceAt)) {
      return refuse('resurfaceAt must be a time or null');
    }
    const props = resurfaceAt === null ? null : { at: resurfaceAt, setAt: at };
    setState(labels, save, 'resurface', props, at);
    return OK;
  },

  // { paragraphIndex, totalParagraphs }
  progress(labels, save, { paragraphIndex, totalParagraphs }, at) {
    if (!Number.isInteger(paragraphIndex) || !Number.isInteger(totalParagraphs)) {
      return refuse('paragraphIndex and totalParagraphs are required');
    }
    if (!labels.setSince(save, 'readProgress', at)) {
      const props = { paragraphIndex, totalParagraphs, lastReadAt: at };
      labels.put(save, save.display, 'readProgress', props, at);
    }
    return OK;
  },

  // { place: { page, at, pages? } }: `at` is how far down the page, 0 to 1
  pdfPlace(labels, save, { place }, at) {
    const { page, at: down, pages } = (place ?? {}) as Record<string, unknown>;
    const whole = (n: unknown, min: number) => Number.isInteger(n) && (n as number) >= min;
    if (
      !whole(page, 1) ||
      !isNumber(down) ||
      down < 0 ||
      down > 1 ||
      (pages !== undefined && !whole(pages, page as number))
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
  reading(labels, save, { startedAt }, at) {
    if (!isNumber(startedAt)) return refuse('startedAt must be a time');
    const rows = labels.live(save, 'readings');
    const known = rows.flatMap(startsOf).some((t) => Math.abs(t - startedAt) < READING_GAP_MS);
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
  if (highlight !== null && !(isHighlight(highlight) && highlight.id === id)) return null;
  const change = {
    id,
    itemKey: save.canonical,
    itemType: save.itemType,
    aliases: save.names,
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
  const actions = sent.map((a) =>
    a && typeof a === 'object' && !Array.isArray(a) ? (a as Action) : {}
  );
  const idOf = (action: Action) =>
    typeof action.id === 'string' && action.id.length <= 64 ? action.id : '';

  const collectionUri = backing.provider === 'skyreader' ? null : backing.collectionUri;
  const rkeys = [...new Set(actions.map((a) => a.save).filter((s) => typeof s === 'string'))];
  const [doneRows, saveRows] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id FROM library_actions
        WHERE user_did = ? AND id IN (SELECT value FROM json_each(?))`
    ).bind(did, JSON.stringify(actions.map(idOf))),
    selectSaves(env, did, collectionUri, rkeys as string[]),
  ]);
  const done = new Set((doneRows.results as { id: string }[]).map((row) => row.id));
  const saves = new Map((saveRows.results as SaveRow[]).map((row) => [row.rkey, nameSave(row)]));
  const names = [...saves.values()].flatMap((save) => save.names);
  const labels = await Labels.load(env, did, names);
  const highlights: HighlightChange[] = [];
  const deleted: string[] = [];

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

  const apply = async (action: Action): Promise<ActionResult> => {
    const { type } = action;
    const at = clampClientUpdatedAt(isNumber(action.at) ? action.at + shift : undefined, nowMs);

    const id = typeof action.collection === 'string' ? action.collection : '';
    const collection = `/api/shelf/collections/${encodeURIComponent(id)}`;
    const { name, description, pinned } = action;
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
      case 'orderCollection':
        return shelf('PUT', `${collection}/items`, { rkeys: action.saves });
    }

    if (typeof action.save !== 'string' || !isValidRkey(action.save)) {
      return refuse('Unknown action');
    }
    const save = deleted.includes(action.save) ? undefined : saves.get(action.save);
    if (!save) {
      // Gone already, which is what these ask for.
      const gone = type === 'delete' || (type === 'collect' && action.on === false);
      return gone ? OK : refuse('No such save');
    }

    const label = typeof type === 'string' && Object.hasOwn(LABEL_ACTIONS, type);
    if (label) return LABEL_ACTIONS[type](labels, save, action, at);
    switch (type) {
      case 'shelve': {
        // { shelved }: off takes it out of its collections too
        const { shelved } = action;
        if (typeof shelved !== 'boolean') return refuse('shelved must be true or false');
        // Off by its kind needs no saying.
        const props = shelved || save.shelvedByKind ? { kept: shelved, keptAt: at } : null;
        if (!setState(labels, save, 'kept', props, at) || shelved) return OK;
        const { results } = await env.DB.prepare(
          'SELECT collection_id FROM shelf_collection_items WHERE user_did = ? AND saved_rkey = ?'
        )
          .bind(did, save.rkey)
          .all<{ collection_id: string }>();
        for (const { collection_id } of results) {
          await shelf('DELETE', `/api/shelf/collections/${collection_id}/items/${save.rkey}`);
        }
        return OK;
      }
      case 'collect':
        if (typeof action.on !== 'boolean') return refuse('on must be true or false');
        return action.on
          ? shelf('POST', `${collection}/items`, { rkey: save.rkey })
          : shelf('DELETE', `${collection}/items/${save.rkey}`);
      case 'highlight': {
        const change = highlightChange(save, action, at);
        if (!change) return refuse('Invalid highlight');
        highlights.push(change);
        return OK;
      }
      case 'edit': {
        // { title?, author?, description?, publishedAt? }
        const { title, author, description, publishedAt } = action;
        return through((r) => handleUpdateSaved(r, env), 'PATCH', `/api/saved/${save.rkey}`, {
          ...(title === undefined ? {} : { title }),
          ...(author === undefined ? {} : { author }),
          ...(description === undefined ? {} : { description }),
          ...(publishedAt === undefined ? {} : { publishedAt }),
        });
      }
      case 'delete':
        deleted.push(save.rkey);
        return OK;
    }
    return refuse('Unknown action');
  };

  const results: ActionResult[] = [];
  const finished: string[] = [];
  for (const action of actions) {
    const id = idOf(action);
    if (!id) {
      results.push(refuse('id is required'));
      continue;
    }
    if (done.has(id)) {
      results.push(OK);
      continue;
    }
    const result = await apply(action);
    results.push(result);
    if (result.ok) {
      done.add(id);
      finished.push(id);
    }
  }

  await labels.write(env, did);
  if (highlights.length > 0) {
    await applyHighlightChanges(env, did, highlights);
    ctx.waitUntil(nudgeHighlightsSync(env, session));
  }
  if (deleted.length > 0) {
    const route = (r: Request) => handleDeleteSavedMany(r, env, ctx);
    await through(route, 'POST', '/api/saved/delete', { rkeys: deleted });
  }
  if (finished.length > 0) {
    // Last, so whatever failed above is done again in full.
    await env.DB.prepare(
      `INSERT INTO library_actions (user_did, id, done_at)
       SELECT ?, value, ? FROM json_each(?) WHERE true
       ON CONFLICT DO NOTHING`
    )
      .bind(did, Math.floor(Date.now() / 1000), JSON.stringify(finished))
      .run();
    ctx.waitUntil(nudgeSearchIndex(env, did, { reconcileSaved: deleted.length > 0 }));
  }
  return results;
}
