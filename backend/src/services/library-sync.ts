/**
 * A reader's library as one stream, for apps that keep a copy of it
 * (GET /api/library/sync).
 *
 * Each save arrives whole: its details, and what the reader did with it (archived,
 * shelved, tags, place, highlights, collections). An app replaces its copy and works
 * nothing out. In particular it never sees that one save can be labelled under several
 * names (a feed item's guid, a record uri, its address, its rkey); that's settled here,
 * by the rules the web app follows (frontend/src/lib/utils/savedPile.ts, shelf.svelte.ts).
 * Tags differ on purpose: the web's Saved list shows those under one name, this all of them.
 *
 * With no cursor it sends the whole library, page by page, and then what changed since
 * it began. What changed comes from `library_changes`, which triggers keep (migration
 * 0144). It says only that a save changed: what's sent is the save as it is now, so
 * being sent the same change twice does nothing.
 */
import type { Env } from '../types';
import type { SaveBacking } from '../routes/settings';
import { rowToView, type JoinedRow, type SavedArticleView } from './backing/sync';

/** The labels a save shows. Keep in step with the triggers in migration 0152. */
export const SAVE_LABELS = [
  'archived',
  'kept',
  'tagged',
  'desk',
  'resurface',
  'readings',
  'readProgress',
  'pdfPlace',
  'highlights',
];
/** Saves or changes one page covers, and how many are read at a time. */
const PAGE = 200;
const CHUNK = 50;
/** Characters of JSON after which a page ends early. */
const PAGE_BUDGET = 2 * 1024 * 1024;
/** Kinds of save that are on the Shelf unless taken off. */
export const SHELVED_KINDS = new Set(['pdf', 'epub', 'book']);
/** Two starts closer than this are one return to a piece (frontend utils/readings.ts). */
export const READING_GAP_MS = 14 * 24 * 60 * 60 * 1000;

export type Props = Record<string, unknown>;

export interface LibrarySave extends Omit<SavedArticleView, 'content' | 'rkey'> {
  rkey: string;
  originalUrl: string | null;
  /** Times are epoch ms. */
  archivedAt: number | null;
  /** On the Shelf: put there, there by its kind, or in a collection. */
  shelved: boolean;
  tags: string[];
  /** Where it stands on the Desk, if it's pinned there: the lower, the further left. */
  deskPlace: number | null;
  /** When the reader asked for it to come back. */
  resurfaceAt: number | null;
  progress: { paragraphIndex: number; totalParagraphs: number; lastReadAt: number } | null;
  /** The place in a PDF's original pages. */
  pdfPlace: Props | null;
  /** When each reading of it began. */
  readings: number[];
  highlights: Props[];
  /** Ids of the collections it's in. */
  collections: string[];
}

export interface LibraryCollection {
  id: string;
  name: string;
  description: string | null;
  position: number;
  pinned: boolean;
  /** rkeys, in order. */
  saves: string[];
}

export interface LibraryPage {
  /** The start of the whole library: drop any copy before taking this in. */
  full: boolean;
  saves: LibrarySave[];
  collections: LibraryCollection[];
  removedSaves: string[];
  removedCollections: string[];
  /** Send it back for what comes after. Store it only once this page is stored. */
  cursor: string;
  /** Ask again now. */
  more: boolean;
}

/** Part way through the whole library (which began at `seq`), or up to date with `seq`. */
type Cursor = { seq: number; afterId?: number };

const encode = ({ seq, afterId }: Cursor) =>
  afterId === undefined ? `1.${seq}` : `1.${seq}.${afterId}`;

/** Null for one that isn't ours, or is from another version of this: start again. */
function decode(raw: string | null): Cursor | null {
  const m = /^1\.(\d{1,15})(?:\.(\d{1,15}))?$/.exec(raw ?? '');
  if (!m) return null;
  return { seq: Number(m[1]), ...(m[2] ? { afterId: Number(m[2]) } : {}) };
}

/** One thing to send, and where the app is once it has it. */
interface Step {
  after: Cursor;
  saves: string[];
  /** The save itself changed, so one that isn't there was removed. */
  save?: string;
  collection?: string;
}

export async function libraryPage(
  env: Env,
  did: string,
  backing: SaveBacking,
  rawCursor: string | null
): Promise<LibraryPage> {
  const from = decode(rawCursor);
  const collectionUri = backing.provider === 'skyreader' ? null : backing.collectionUri;
  // Read before the saves are: whatever changes from here on is sent again.
  const start = from ?? { seq: await latestSeq(env, did), afterId: 0 };
  const whole = start.afterId !== undefined;
  const steps = whole
    ? await stepsThroughSaves(env, did, start)
    : await stepsSince(env, did, collectionUri, start.seq);

  const saves = new Map<string, LibrarySave>();
  const removedSaves = new Set<string>();
  const collections = new Set<string>();
  let size = 0;
  let done = 0;
  while (done < steps.length && size < PAGE_BUDGET) {
    const chunk = steps.slice(done, done + CHUNK);
    const wanted = new Set(chunk.flatMap((step) => step.saves));
    for (const rkey of [...saves.keys(), ...removedSaves]) wanted.delete(rkey);
    for (const save of await loadSaves(env, did, collectionUri, [...wanted])) {
      saves.set(save.rkey, save);
      size += JSON.stringify(save).length;
    }
    for (const step of chunk) {
      if (step.save !== undefined && !saves.has(step.save)) removedSaves.add(step.save);
      if (step.collection !== undefined) collections.add(step.collection);
    }
    done += chunk.length;
  }

  const unfinished = done < steps.length || steps.length === PAGE;
  // The whole library ends with its collections, and what changed since it began is next.
  const ended = whole && !unfinished;
  const last = steps[done - 1]?.after ?? start;
  const found = ended
    ? await loadCollections(env, did, null)
    : await loadCollections(env, did, [...collections]);
  const kept = new Set(found.map((c) => c.id));
  return {
    full: from === null,
    saves: [...saves.values()],
    collections: found,
    removedSaves: [...removedSaves],
    removedCollections: [...collections].filter((id) => !kept.has(id)),
    cursor: encode(ended ? { seq: start.seq } : last),
    more: unfinished || (ended && (await latestSeq(env, did)) > start.seq),
  };
}

async function latestSeq(env: Env, did: string): Promise<number> {
  const row = await env.DB.prepare('SELECT MAX(seq) AS seq FROM library_changes WHERE user_did = ?')
    .bind(did)
    .first<{ seq: number | null }>();
  return row?.seq ?? 0;
}

async function stepsThroughSaves(env: Env, did: string, from: Cursor): Promise<Step[]> {
  const { results } = await env.DB.prepare(
    'SELECT id, rkey FROM saved_articles WHERE user_did = ? AND id > ? ORDER BY id LIMIT ?'
  )
    .bind(did, from.afterId, PAGE)
    .all<{ id: number; rkey: string }>();
  return results.map(({ id, rkey }) => ({ after: { seq: from.seq, afterId: id }, saves: [rkey] }));
}

async function stepsSince(
  env: Env,
  did: string,
  collectionUri: string | null,
  seq: number
): Promise<Step[]> {
  const { results } = await env.DB.prepare(
    'SELECT seq, kind, key FROM library_changes WHERE user_did = ? AND seq > ? ORDER BY seq LIMIT ?'
  )
    .bind(did, seq, PAGE)
    .all<{ seq: number; kind: 'save' | 'label' | 'collection'; key: string }>();
  const labelled = await savesNamed(
    env,
    did,
    collectionUri,
    results.filter((c) => c.kind === 'label').map((c) => c.key)
  );
  return results.map(({ seq, kind, key }) => ({
    after: { seq },
    saves: kind === 'save' ? [key] : kind === 'label' ? [...(labelled.get(key) ?? [])] : [],
    ...(kind === 'save' ? { save: key } : {}),
    ...(kind === 'collection' ? { collection: key } : {}),
  }));
}

/** Which saves (rkeys) go by each of these names. The reverse of `namesOf`. */
async function savesNamed(
  env: Env,
  did: string,
  collectionUri: string | null,
  names: string[]
): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  if (names.length === 0) return found;
  const list = JSON.stringify(names);
  // A query a column, each on its own index.
  const byColumn = ['item_guid', 'record_uri', 'url', 'url_normalized', 'rkey'].map((column) =>
    env.DB.prepare(
      `SELECT ${column} AS name, rkey FROM saved_articles
        WHERE user_did = ? AND ${column} IN (SELECT value FROM json_each(?))`
    ).bind(did, list)
  );
  const bySavedKey = env.DB.prepare(
    `SELECT 'saved:' || rkey AS name, rkey FROM saved_articles
      WHERE user_did = ? AND rkey IN (SELECT substr(value, 7) FROM json_each(?) WHERE value LIKE 'saved:%')`
  ).bind(did, list);
  const byMember = ['m.external_item_uri', `json_extract(m.metadata, '$.canonicalAtUri')`].map(
    (column) =>
      env.DB.prepare(
        `SELECT ${column} AS name, s.rkey FROM backed_collection_members m
           JOIN saved_articles s ON s.user_did = m.user_did AND s.url_normalized = m.url_normalized
          WHERE m.user_did = ? AND m.external_collection = ?
            AND ${column} IN (SELECT value FROM json_each(?))`
      ).bind(did, collectionUri, list)
  );
  for (const { results } of await env.DB.batch<{ name: string; rkey: string }>([
    ...byColumn,
    bySavedKey,
    ...(collectionUri ? byMember : []),
  ])) {
    for (const { name, rkey } of results) {
      const rkeys = found.get(name);
      if (rkeys) rkeys.add(rkey);
      else found.set(name, new Set([rkey]));
    }
  }
  return found;
}

export type SaveRow = JoinedRow & {
  rkey: string;
  url_normalized: string | null;
  original_url: string | null;
  imported_from: string | null;
};

/** Labels also found by the save's address, as the web app does (utils/savedPile.ts, readProgressKeys.ts). */
const BY_ADDRESS = new Set(['archived', 'kept', 'resurface', 'readProgress', 'pdfPlace']);

/**
 * Every name a save may be labelled under. Its address names less than the rest: that can
 * be another save's guid (a link post is known by its comments page), whose tags and
 * highlights aren't this one's.
 */
export function namesOf(row: SaveRow, view: SavedArticleView) {
  const real = (names: (string | null)[]) => [
    ...new Set(names.filter((name): name is string => !!name)),
  ];
  const own = real([
    row.item_guid,
    row.record_uri,
    row.rkey,
    `saved:${row.rkey}`,
    row.external_item_uri,
    view.itemGuid,
  ]);
  const all = real([...own, row.url, row.url_normalized]);
  return { all, for: (label: string) => (BY_ADDRESS.has(label) ? all : own) };
}

interface Label {
  item_key: string;
  label: string;
  props: Props;
  /** When the reader set it (ms). */
  at: number;
}

/** Saves without their text, each beside its card when the library is backed by a collection. */
export const selectSaves = (env: Env, did: string, collectionUri: string | null, rkeys: string[]) =>
  env.DB.prepare(
    `SELECT m.url AS m_url, m.metadata AS m_metadata, m.external_item_uri,
              s.rkey, s.record_uri, s.url, s.url_normalized, s.original_url, s.imported_from, s.title, s.author,
              s.description, NULL AS content, s.content_type, s.domain, s.image, s.word_count,
              s.published_at, s.saved_at, s.source, s.item_guid, s.updated_at, s.edited_fields,
              s.saved_from_url, s.saved_from_title, s.doi
         FROM saved_articles s
         LEFT JOIN backed_collection_members m
           ON m.user_did = s.user_did AND m.external_collection = ?
          AND m.url_normalized = s.url_normalized
        WHERE s.user_did = ? AND s.rkey IN (SELECT value FROM json_each(?))`
  ).bind(collectionUri, did, JSON.stringify(rkeys));

async function loadSaves(
  env: Env,
  did: string,
  collectionUri: string | null,
  rkeys: string[]
): Promise<LibrarySave[]> {
  if (rkeys.length === 0) return [];
  const list = JSON.stringify(rkeys);
  const [saveRows, memberRows] = await env.DB.batch([
    selectSaves(env, did, collectionUri, rkeys),
    env.DB.prepare(
      `SELECT i.saved_rkey, i.collection_id
         FROM shelf_collection_items i INDEXED BY idx_shelf_collection_items_rkey
         JOIN shelf_collections c ON c.user_did = i.user_did AND c.id = i.collection_id
        WHERE i.user_did = ? AND i.saved_rkey IN (SELECT value FROM json_each(?))
        ORDER BY c.position, c.created_at`
    ).bind(did, list),
  ]);
  const saves = (saveRows.results as SaveRow[]).map((row) => {
    const view = rowToView(row);
    return { row, view, names: namesOf(row, view) };
  });

  const labels = new Map<string, Label[]>();
  const { results } = await env.DB.prepare(
    `SELECT item_key, label, props, updated_at, client_updated_at FROM item_labels_cache
      WHERE user_did = ? AND item_key IN (SELECT value FROM json_each(?))
        AND label IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`
  )
    .bind(
      did,
      JSON.stringify([...new Set(saves.flatMap((s) => s.names.all))]),
      JSON.stringify(SAVE_LABELS)
    )
    .all<{
      item_key: string;
      label: string;
      props: string | null;
      updated_at: number;
      client_updated_at: number | null;
    }>();
  for (const row of results) {
    const label = {
      item_key: row.item_key,
      label: row.label,
      props: parseProps(row.props),
      at: row.client_updated_at ?? row.updated_at * 1000,
    };
    labels.set(row.item_key, [...(labels.get(row.item_key) ?? []), label]);
  }

  const collections = new Map<string, string[]>();
  for (const { saved_rkey, collection_id } of memberRows.results as {
    saved_rkey: string;
    collection_id: string;
  }[]) {
    collections.set(saved_rkey, [...(collections.get(saved_rkey) ?? []), collection_id]);
  }

  return saves.map(({ row, view: { content: _content, ...details }, names }) => {
    const mine = names.all.flatMap((name) =>
      (labels.get(name) ?? []).filter((l) => names.for(l.label).includes(name))
    );
    const inCollections = collections.get(row.rkey) ?? [];
    const state = readState(mine);
    return {
      ...details,
      rkey: row.rkey,
      originalUrl: row.original_url,
      archivedAt: state.archivedAt,
      shelved: inCollections.length > 0 || (state.kept ?? SHELVED_KINDS.has(details.contentType)),
      tags: state.tags,
      deskPlace: state.deskPlace,
      resurfaceAt: state.resurfaceAt,
      progress: state.progress,
      pdfPlace: state.pdfPlace,
      readings: state.readings,
      highlights: state.highlights,
      collections: inCollections,
    };
  });
}

export function parseProps(raw: string | null): Props {
  try {
    const props: unknown = raw ? JSON.parse(raw) : null;
    return props && typeof props === 'object' && !Array.isArray(props) ? (props as Props) : {};
  } catch {
    return {};
  }
}

export const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** When the readings a `readings` label holds began. */
export const startsOf = ({ props }: { props: Props }): number[] =>
  (Array.isArray(props.readings) ? props.readings : [])
    .map((r) => (r as { startedAt?: unknown } | null)?.startedAt)
    .filter(isNumber);

/** Starts close together as the one reading they are, from the first of them. */
export function mergeStarts(starts: number[]): number[] {
  const readings: number[] = [];
  for (const at of [...starts].sort((a, b) => a - b)) {
    if (readings.length === 0 || at - readings[readings.length - 1] >= READING_GAP_MS) {
      readings.push(at);
    }
  }
  return readings;
}

/** One answer from the labels under all of a save's names. */
function readState(labels: Label[]) {
  // Oldest first, so the newest is the last of its kind.
  const sorted = [...labels].sort((a, b) => a.at - b.at);
  const all = (label: string) => sorted.filter((l) => l.label === label);
  const lastRead = (l: Label) => (isNumber(l.props.lastReadAt) ? l.props.lastReadAt : l.at);
  const byLastRead = (label: string) => all(label).sort((a, b) => lastRead(a) - lastRead(b));

  const archived = all('archived').at(-1);
  const kept = all('kept').at(-1);
  const resurface = all('resurface').at(-1);
  // Done since it was pinned, by an app that didn't take the label off: it's off all the same.
  const desk = all('desk')
    .filter((l) => isNumber(l.props.place) && !(archived && archived.at > l.at))
    .at(-1);
  // Opened but not begun is kept as -1, which isn't a place.
  const progress = byLastRead('readProgress')
    .filter((l) => isNumber(l.props.paragraphIndex) && l.props.paragraphIndex >= 0)
    .at(-1);
  const pdfPlace = byLastRead('pdfPlace')
    .filter((l) => isNumber(l.props.page))
    .at(-1);

  const tags = new Set<string>();
  for (const { props } of all('tagged')) {
    for (const tag of Array.isArray(props.tags) ? props.tags : []) {
      if (typeof tag === 'string') tags.add(tag);
    }
  }
  const readings = mergeStarts(all('readings').flatMap(startsOf));
  const highlights = new Map<string, Props>();
  for (const { props } of all('highlights')) {
    for (const h of Array.isArray(props.highlights) ? (props.highlights as unknown[]) : []) {
      const id = (h as { id?: unknown } | null)?.id;
      if (typeof id === 'string') highlights.set(id, h as Props);
    }
  }

  return {
    archivedAt: archived
      ? isNumber(archived.props.archivedAt)
        ? archived.props.archivedAt
        : archived.at
      : null,
    kept: kept ? kept.props.kept !== false : null,
    tags: [...tags],
    deskPlace: desk ? (desk.props.place as number) : null,
    resurfaceAt: isNumber(resurface?.props.at) ? resurface.props.at : null,
    progress: progress
      ? {
          paragraphIndex: progress.props.paragraphIndex as number,
          totalParagraphs: isNumber(progress.props.totalParagraphs)
            ? progress.props.totalParagraphs
            : 0,
          lastReadAt: lastRead(progress),
        }
      : null,
    pdfPlace: pdfPlace?.props ?? null,
    readings,
    highlights: [...highlights.values()],
  };
}

/** These collections, or all of them, each with its saves in order. */
async function loadCollections(
  env: Env,
  did: string,
  ids: string[] | null
): Promise<LibraryCollection[]> {
  if (ids?.length === 0) return [];
  const only = (column: string) => (ids ? `AND ${column} IN (SELECT value FROM json_each(?))` : '');
  const binds = ids ? [did, JSON.stringify(ids)] : [did];
  const [rows, items] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, name, description, position, pinned FROM shelf_collections
        WHERE user_did = ? ${only('id')} ORDER BY position, created_at`
    ).bind(...binds),
    env.DB.prepare(
      `SELECT collection_id, saved_rkey FROM shelf_collection_items
        WHERE user_did = ? ${only('collection_id')} ORDER BY position, added_at`
    ).bind(...binds),
  ]);
  const members = Map.groupBy(
    items.results as { collection_id: string; saved_rkey: string }[],
    (item) => item.collection_id
  );
  return (
    rows.results as {
      id: string;
      name: string;
      description: string | null;
      position: number;
      pinned: number;
    }[]
  ).map((c) => ({
    ...c,
    pinned: c.pinned === 1,
    saves: (members.get(c.id) ?? []).map((item) => item.saved_rkey),
  }));
}
