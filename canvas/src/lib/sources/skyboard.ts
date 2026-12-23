/**
 * Skyboard (skyboard.dev), kanban boards on atproto. Everything is public:
 *
 * - `dev.skyboard.board`: a board's name, columns and labels, in its owner's repo.
 * - `dev.skyboard.task`: a task as it was first written, in its author's repo.
 *   It's never rewritten.
 * - `dev.skyboard.op`: a change to a task (its title, description, column,
 *   place or labels), in the repo of whoever made it. Every edit is one of
 *   these, so where a task is now takes its ops too.
 * - `dev.skyboard.trust`: someone the board's owner lets change it.
 * - `dev.skyboard.approval`: a task from anyone else the owner let onto an open board.
 *
 * What a board shows is worked out as Skyboard does (its materialize.ts and
 * permissions.ts): tasks by the owner, people they trust, and approved ones;
 * changes by those people and each task's author; the latest change to each
 * field wins. So those repos are all there is to read. Your own tasks still
 * waiting for approval, which Skyboard shows only you, aren't shown here.
 */

import { getPublicRecord, listPublicRecords, resolveHandle, type PublicRecord } from '../atproto/identity';
import { atUri, parseAtUri } from '../atproto/uri';
import { SKYBOARD_APPROVAL, SKYBOARD_BOARD, SKYBOARD_OP, SKYBOARD_TASK, SKYBOARD_TRUST } from '../nsid';

export const SKYBOARD_WEB = 'https://skyboard.dev';

export interface SkyboardLabel {
  id: string;
  name: string;
  /** A hex colour, when the record has a proper one. */
  color?: string;
}

export interface SkyboardBoard {
  uri: string;
  cid: string;
  name: string;
  description?: string;
  /** In board order. */
  columns: { id: string; name: string }[];
  labels: SkyboardLabel[];
  /** Whether anyone can propose tasks. */
  open: boolean;
  createdAt?: string;
}

export interface SkyboardTask {
  uri: string;
  title: string;
  description?: string;
  /** The column it's in now; missing when the board couldn't be read, or doesn't show the task. */
  column?: string;
  labels: SkyboardLabel[];
  board?: { uri: string; name: string };
  createdAt?: string;
  /** Some changes on its board couldn't be read, so it may be out of date. */
  partial?: boolean;
}

/** A board and what's on it. */
export interface SkyboardContents {
  board: SkyboardBoard;
  /** Every column, empty ones too; then any tasks whose column is gone. */
  columns: { name: string; uris: string[] }[];
  tasks: Map<string, SkyboardTask>;
  /** Some people's tasks or changes couldn't be read, so the board may be out of date. */
  partial: boolean;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const isText = (v: unknown): v is string => typeof v === 'string';
const isOptionalText = (v: unknown) => v === undefined || isText(v);
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
/** What Skyboard allows a board; past it, a record is only trying to be slow. */
const MAX_COLUMNS = 100;
const MAX_LABELS = 200;
/** One of each id: they key rows, and a task sits in one column. */
const uniqueIds = <T extends { id: string }>(items: T[]) => [...new Map(items.toReversed().map((i) => [i.id, i])).values()].reverse();
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether anyone can propose tasks. Boards from before `open` said so with a rule for anyone. */
function isOpen(v: Record<string, unknown>): boolean {
  if (typeof v.open === 'boolean') return v.open;
  const rules = isObject(v.permissions) ? v.permissions.rules : undefined;
  return Array.isArray(rules) && rules.some((r) => isObject(r) && r.scope === 'anyone');
}

/** A board's record. Anything malformed is left out rather than failing the board. */
export function summarizeBoard(rec: PublicRecord): SkyboardBoard {
  const v = rec.value;
  const columns = uniqueIds(
    (Array.isArray(v.columns) ? v.columns.slice(0, MAX_COLUMNS) : []).filter((c): c is { id: string; name: string; order?: unknown } => isObject(c) && isText(c.id) && isText(c.name)),
  )
    .map((c) => ({ id: c.id, name: c.name, order: typeof c.order === 'number' ? c.order : 0 }))
    .sort((a, b) => a.order - b.order)
    .map(({ id, name }) => ({ id, name }));
  const labels = uniqueIds(
    (Array.isArray(v.labels) ? v.labels.slice(0, MAX_LABELS) : []).filter((l): l is { id: string; name: string; color?: unknown } => isObject(l) && isText(l.id) && isText(l.name)),
  )
    // The colour goes into a style, so only a plain hex one.
    .map((l) => ({ id: l.id, name: l.name, color: isText(l.color) && /^#[0-9a-f]{3,8}$/i.test(l.color) ? l.color : undefined }));
  return {
    uri: rec.uri,
    cid: rec.cid,
    name: str(v.name) ?? 'Untitled board',
    description: str(v.description),
    columns,
    labels,
    open: isOpen(v),
    createdAt: str(v.createdAt),
  };
}

/** A board's page. A task has no page of its own. */
export function boardUrl(uri: string): string | undefined {
  const at = parseAtUri(uri);
  return at ? `${SKYBOARD_WEB}/board/${at.repo}/${at.rkey}` : undefined;
}

// --- working out a board --------------------------------------------------------

/** What an op can change. */
interface Fields {
  title: string;
  description?: string;
  columnId: string;
  position: string;
  labelIds?: string[];
}
const FIELDS = ['title', 'description', 'columnId', 'position', 'labelIds'] as const;

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Old tasks have a number for their place instead of a position; this is the position Skyboard gives it. */
export function orderToPosition(order: unknown): string {
  let n = typeof order === 'number' && Number.isFinite(order) ? Math.min(Math.max(0, Math.floor(order)), 10_000) : 0;
  // The nth whole key of fractional-indexing: a0…az, then b00…bzz, then c000….
  for (let width = 1; ; width++) {
    const size = DIGITS.length ** width;
    if (n >= size) {
      n -= size;
      continue;
    }
    let digits = '';
    for (let i = 0; i < width; i++, n = Math.floor(n / DIGITS.length)) digits = DIGITS[n % DIGITS.length] + digits;
    return String.fromCharCode(96 + width) + digits;
  }
}

const validTask = (v: Record<string, unknown>) =>
  isText(v.title) && isText(v.columnId) && isText(v.createdAt) && isOptionalText(v.description) && isOptionalText(v.position) && (v.labelIds === undefined || isTexts(v.labelIds));

const validOp = (v: Record<string, unknown>) =>
  isText(v.targetTaskUri) &&
  isText(v.createdAt) &&
  isObject(v.fields) &&
  [v.fields.title, v.fields.description, v.fields.columnId, v.fields.position].every(isOptionalText) &&
  (v.fields.labelIds === undefined || isTexts(v.fields.labelIds));

/** A task's fields after `ops`: for each field the latest change wins. */
function applyOps(task: Record<string, unknown>, ops: Record<string, unknown>[]): Fields {
  const now: Record<string, unknown> = {
    title: task.title,
    description: task.description,
    columnId: task.columnId,
    position: task.position || orderToPosition(task.order),
    labelIds: task.labelIds,
  };
  const at: Record<string, string> = {};
  for (const op of ops) {
    const when = op.createdAt as string;
    for (const f of FIELDS) {
      const value = (op.fields as Record<string, unknown>)[f];
      if (value === undefined || when <= (at[f] ?? (task.createdAt as string))) continue;
      now[f] = value;
      at[f] = when;
    }
  }
  return now as unknown as Fields;
}

function summarizeTask(uri: string, fields: Pick<Fields, 'title' | 'description' | 'labelIds'>, board: SkyboardBoard | undefined, column: string | undefined, createdAt: unknown): SkyboardTask {
  const ids = new Set(fields.labelIds ?? []);
  return {
    uri,
    title: str(fields.title) ?? 'Untitled task',
    description: str(fields.description),
    column,
    labels: board?.labels.filter((l) => ids.has(l.id)) ?? [],
    board: board && { uri: board.uri, name: board.name },
    createdAt: str(createdAt),
  };
}

/** The board, from its records and everyone's who can change it. `tasks` and `ops` are only of people the board listens to, or whose task it approved. */
export function assembleBoard(
  board: SkyboardBoard,
  { trusted, approved, tasks, ops }: { trusted: Set<string>; approved: Set<string>; tasks: PublicRecord[]; ops: PublicRecord[] },
): Omit<SkyboardContents, 'partial'> {
  const owner = parseAtUri(board.uri)?.repo;
  const heard = (did: string | undefined) => !!did && (did === owner || trusted.has(did));
  const opsOf = new Map<string, PublicRecord[]>();
  for (const op of ops) {
    if (op.value.boardUri !== board.uri || !validOp(op.value)) continue;
    const target = op.value.targetTaskUri as string;
    const list = opsOf.get(target);
    if (list) list.push(op);
    else opsOf.set(target, [op]);
  }
  const placed: { uri: string; fields: Fields; createdAt: unknown }[] = [];
  for (const t of new Map(tasks.map((x) => [x.uri, x])).values()) {
    if (t.value.boardUri !== board.uri || !validTask(t.value)) continue;
    const author = parseAtUri(t.uri)?.repo;
    if (!heard(author) && !(board.open && approved.has(t.uri))) continue;
    const changes = (opsOf.get(t.uri) ?? []).filter((op) => {
      const by = parseAtUri(op.uri)?.repo;
      return by === author || heard(by);
    });
    placed.push({ uri: t.uri, fields: applyOps(t.value, changes.map((c) => c.value)), createdAt: t.value.createdAt });
  }
  // Compared by character code, as fractional positions are made to be; ties by record key, as Skyboard breaks them.
  const key = (uri: string) => uri.split('/').pop() ?? '';
  placed.sort((a, b) => (a.fields.position < b.fields.position ? -1 : a.fields.position > b.fields.position ? 1 : key(a.uri).localeCompare(key(b.uri))));

  const names = new Map(board.columns.map((c) => [c.id, c.name]));
  const columns = board.columns.map((c) => ({ name: c.name, uris: placed.filter((p) => p.fields.columnId === c.id).map((p) => p.uri) }));
  const stray = placed.filter((p) => !names.has(p.fields.columnId)).map((p) => p.uri);
  if (stray.length) columns.push({ name: 'No column', uris: stray });
  return { board, columns, tasks: new Map(placed.map((p) => [p.uri, summarizeTask(p.uri, p.fields, board, names.get(p.fields.columnId), p.createdAt)])) };
}

// --- reading --------------------------------------------------------------------

/** Pages of 100 read of one person's tasks or changes, which are for all their boards together. */
const MAX_PAGES = 50;
/** People and approved tasks read for one board, so one that names thousands stays bounded. */
const MAX_PEOPLE = 50;
const MAX_APPROVED = 200;

/** Longest wait for one person's records: a server that never answers mustn't hold up the board. */
export const READ_MS = 20_000;
function timed<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Their server didn’t answer')), READ_MS)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Whose a record is decides whether it counts, so it's never taken from the
 * address a server puts on it: only records of the repo that was asked are kept.
 */
async function listOf(did: string, collection: string, maxPages?: number): Promise<PublicRecord[]> {
  const all = await timed(listPublicRecords(did, collection, maxPages));
  return all.filter((r) => isObject(r) && isText(r.uri) && r.uri.startsWith(`at://${did}/${collection}/`) && !!parseAtUri(r.uri) && isObject(r.value));
}

/** One record, under the address it was asked for by (which has a DID). */
async function recordAt(uri: string): Promise<PublicRecord> {
  const rec = await timed(getPublicRecord(uri));
  if (!isObject(rec.value)) throw new Error('Record not found');
  return { ...rec, uri };
}
const isGone = (err: unknown) => err instanceof Error && err.message === 'Record not found';

/** Someone's records, kept while the app is open: their boards share them. Read afresh with `readBoard(uri, true)`. */
const listings = new Map<string, Promise<PublicRecord[]>>();
function listing(did: string, collection: string): Promise<PublicRecord[]> {
  const key = `${did} ${collection}`;
  let hit = listings.get(key);
  if (!hit) {
    hit = listOf(did, collection, MAX_PAGES);
    hit.catch(() => listings.get(key) === hit && listings.delete(key));
    listings.set(key, hit);
  }
  return hit;
}

const boards = new Map<string, Promise<SkyboardContents>>();

/** A record's address with its owner's DID, as Skyboard's records name each other. */
async function canonical(uri: string): Promise<string> {
  const at = parseAtUri(uri);
  if (!at) throw new Error('Unrecognized address');
  return atUri(await resolveHandle(at.repo), at.collection, at.rkey);
}

/** A board with its tasks as they are now, read once unless `fresh`. */
export async function readBoard(uri: string, fresh = false): Promise<SkyboardContents> {
  const key = await canonical(uri);
  if (fresh) {
    boards.delete(key);
    listings.clear();
  }
  let hit = boards.get(key);
  if (!hit) {
    hit = fetchBoard(key);
    hit.catch(() => boards.get(key) === hit && boards.delete(key));
    boards.set(key, hit);
  }
  return hit;
}

async function fetchBoard(uri: string): Promise<SkyboardContents> {
  const owner = parseAtUri(uri)!.repo;
  const onBoard = (r: PublicRecord) => r.value.boardUri === uri;
  // Without the owner's own records there's no telling what the board shows, so those failing fails it.
  const [record, trusts, approvals] = await Promise.all([recordAt(uri), listing(owner, SKYBOARD_TRUST), listing(owner, SKYBOARD_APPROVAL)]);
  const board = summarizeBoard(record);
  const isDid = (v: unknown): v is string => isText(v) && v.startsWith('did:');
  const trusted = new Set(trusts.filter(onBoard).map((t) => t.value.trustedDid).filter(isDid));
  const approved = new Set(
    board.open ? approvals.filter(onBoard).map((a) => a.value.targetUri).filter((u): u is string => isText(u) && isDid(parseAtUri(u)?.repo) && parseAtUri(u)?.collection === SKYBOARD_TASK) : [],
  );

  const members = [...new Set([owner, ...trusted])];
  // Authors of approved tasks: only the task itself is read of theirs, and their changes to it.
  const guests = [...approved].filter((u) => !members.includes(parseAtUri(u)!.repo));
  const guestAuthors = [...new Set(guests.slice(0, MAX_APPROVED).map((u) => parseAtUri(u)!.repo))];
  let partial = members.length > MAX_PEOPLE || guests.length > MAX_APPROVED || guestAuthors.length > MAX_PEOPLE;
  const read = async (did: string, collection: string) => {
    try {
      const all = await listing(did, collection);
      if (all.length >= MAX_PAGES * 100) partial = true;
      return all;
    } catch (err) {
      if (did === owner) throw err;
      partial = true;
      return [];
    }
  };
  const readGuest = async (task: string) => {
    try {
      return [await recordAt(task)];
    } catch (err) {
      // Deleted since it was approved: it's not on the board any more.
      if (!isGone(err)) partial = true;
      return [];
    }
  };
  const people = members.slice(0, MAX_PEOPLE);
  const [tasks, guestTasks, ops] = await Promise.all([
    Promise.all(people.map((did) => read(did, SKYBOARD_TASK))),
    Promise.all(guests.slice(0, MAX_APPROVED).map(readGuest)),
    Promise.all([...people, ...guestAuthors.slice(0, MAX_PEOPLE)].map((did) => read(did, SKYBOARD_OP))),
  ]);
  const contents = assembleBoard(board, { trusted, approved, tasks: [...tasks, ...guestTasks].flat(), ops: ops.flat() });
  if (partial) for (const t of contents.tasks.values()) t.partial = true;
  return { ...contents, partial };
}

/**
 * One task as its board shows it. When the board is gone, or doesn't show the
 * task (it's waiting for approval), it's shown as first written, with no
 * column. A board that couldn't be read this time is an error, to try again:
 * the first wording may be long out of date.
 */
export async function readTask(uri: string): Promise<SkyboardTask> {
  const rec = await recordAt(await canonical(uri));
  const boardUri = rec.value.boardUri;
  const contents =
    isText(boardUri) && parseAtUri(boardUri)?.collection === SKYBOARD_BOARD
      ? await readBoard(boardUri).catch((err) => {
          if (isGone(err)) return null;
          throw err;
        })
      : null;
  return (
    contents?.tasks.get(rec.uri) ??
    summarizeTask(
      rec.uri,
      { title: rec.value.title as string, description: rec.value.description as string | undefined, labelIds: isTexts(rec.value.labelIds) ? rec.value.labelIds : undefined },
      contents?.board,
      undefined,
      rec.value.createdAt,
    )
  );
}

/** Your boards, and the ones you joined (joining writes a trust record that names the board), newest first. */
export async function loadSkyboardLibrary(did: string): Promise<SkyboardBoard[]> {
  const [own, trusts] = await Promise.all([listOf(did, SKYBOARD_BOARD), listOf(did, SKYBOARD_TRUST)]);
  const have = new Set(own.map((b) => b.uri));
  const joined = [...new Set(trusts.map((t) => t.value.boardUri))].filter((u): u is string => isText(u) && !have.has(u) && u.startsWith('did:', 5) && parseAtUri(u)?.collection === SKYBOARD_BOARD);
  // A joined board that's gone, or whose server is down, is left out.
  const others = await Promise.all(joined.slice(0, 100).map((u) => recordAt(u).catch(() => null)));
  return [...own, ...others.filter((r) => r !== null)].map(summarizeBoard).sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}
