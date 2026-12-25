import type { Env } from '../types';
import { getSessionFromRequest } from '../services/oauth';
import {
  applyHighlightChanges,
  applyHighlightList,
  type HighlightChange,
  type HighlightData,
} from '../services/highlight-store';
import { generateTid } from '../utils/tid';
import {
  afterCursorParams,
  afterCursorSql,
  clampClientUpdatedAt,
  decodeDeltaCursor,
  encodeDeltaCursor,
  maxCursor,
  parseSince,
  reportIfCursorStuck,
  type DeltaCursor,
} from '../utils/delta-cursor';

interface LabelRow {
  item_key: string;
  item_type: string;
  label: string;
  props: string | null;
  rkey: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  client_updated_at: number | null;
}

const DEFAULT_LIMIT = 100;
// A first login pulls the whole snapshot one page after another, and each page
// costs a round trip far more than its rows: at 500, a reader with ~11k labels
// (read progress, archives, highlights) waited 16s on 22 pages before anything
// else could load. A page costs ~0.5s of round trip whatever it holds, while
// rows are small and repetitive (a page of 500 is 140-250 KB of JSON, 6-45 KB
// gzipped), so the row cap is high and bytes are what bound a page: a
// highlights row's props have no size cap, so a page also stops once its props
// pass PAGE_PROPS_BUDGET and hands back a cursor for the rest.
const MAX_LIMIT = 10000;
const PAGE_PROPS_BUDGET = 4 * 1024 * 1024;

/** How long a label's time can still be shared by another write to it. */
const UNSETTLED_SECONDS = 2;

// GET /api/labels - Get all labels for the current user
export async function handleGetLabels(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const url = new URL(request.url);
  const labelFilter = url.searchParams.get('label');
  // `?labels=a,b,c` restricts to a set of label types — used by the managed
  // sync so its delta isn't bloated with unrelated `read` rows that share this
  // table. Combinable with `label` (single), though callers use one or neither.
  const labelsFilter = (url.searchParams.get('labels') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const itemTypeFilter = url.searchParams.get('itemType');
  const cursor = url.searchParams.get('cursor');
  const limitParam = url.searchParams.get('limit');
  const limit = Math.min(Math.max(1, Number(limitParam) || DEFAULT_LIMIT), MAX_LIMIT);
  // Delta sync: `?since=` returns only rows changed since the client's cursor.
  // The cursor is compound — base64 `updatedAt:id` — so strictly-greater is
  // lossless across same-second rows; a bare unix-seconds value from the
  // previous release is still accepted (see parseSince). Omit for a full fetch.
  const since = parseSince(url.searchParams.get('since'));
  const isDelta = since !== null;

  try {
    let query = `SELECT id, item_key, item_type, label, props, rkey, created_at, updated_at, deleted_at, client_updated_at
      FROM item_labels_cache
      WHERE user_did = ?`;
    const params: (string | number)[] = [session.did];

    if (labelFilter) {
      query += ' AND label = ?';
      params.push(labelFilter);
    }
    if (labelsFilter.length > 0) {
      query += ` AND label IN (${labelsFilter.map(() => '?').join(', ')})`;
      params.push(...labelsFilter);
    }
    if (itemTypeFilter) {
      query += ' AND item_type = ?';
      params.push(itemTypeFilter);
    }
    let parsedCursor: DeltaCursor | null = null;
    if (cursor) {
      parsedCursor = decodeDeltaCursor(cursor);
      if (!parsedCursor) {
        return new Response(JSON.stringify({ error: 'Invalid cursor' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    if (isDelta) {
      // Delta: include tombstones (deleted_at set) so the client can replay
      // deletions made on other devices. The row stays until GC purges it.
      //
      // Ordered ASCENDING, unlike the full snapshot: a delta is drained forward
      // from the client's cursor, so pages must be contiguous and the last row
      // of the last page is the new cursor. Pagination therefore uses the SAME
      // compound bound as `since` — whichever is larger — rather than a second,
      // opposite-direction predicate.
      const lower = maxCursor(since, parsedCursor)!;
      query += ` AND ${afterCursorSql()}`;
      params.push(...afterCursorParams(lower));
      query += ' ORDER BY updated_at ASC, id ASC';
    } else {
      // Full snapshot: live rows only — a fresh client has nothing to remove.
      query += ' AND deleted_at IS NULL';
      if (parsedCursor) {
        query += ' AND (updated_at < ? OR (updated_at = ? AND id < ?))';
        params.push(parsedCursor.updatedAt, parsedCursor.updatedAt, parsedCursor.id);
      }
      query += ' ORDER BY updated_at DESC, id DESC';
    }
    query += ' LIMIT ?';
    params.push(limit + 1);

    const settledAt = Math.floor(Date.now() / 1000) - UNSETTLED_SECONDS;
    const result = await env.DB.prepare(query)
      .bind(...params)
      .all<LabelRow & { id: number }>();

    let hasMore = result.results.length > limit;
    let rows = hasMore ? result.results.slice(0, limit) : result.results;
    // Keep the response (and the parse below) bounded whatever the rows hold.
    // At least one row always goes out, so a page can't come back empty.
    let propsBytes = 0;
    for (let i = 0; i < rows.length; i++) {
      propsBytes += rows[i].props?.length ?? 0;
      if (propsBytes > PAGE_PROPS_BUDGET && i > 0) {
        rows = rows.slice(0, i);
        hasMore = true;
        break;
      }
    }

    const labels = rows.map((row) => ({
      itemKey: row.item_key,
      itemType: row.item_type,
      label: row.label,
      props: row.props ? JSON.parse(row.props) : {},
      rkey: row.rkey,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
      // The user's own action time (unix ms). The client compares it against
      // its local label before applying a remote row, so a late-arriving old
      // write can't overwrite a newer local one.
      clientUpdatedAt: row.client_updated_at,
    }));

    const last = rows[rows.length - 1];
    const nextCursor = hasMore && last ? encodeDeltaCursor(last.updated_at, last.id) : undefined;
    // Checked as the client will send it back: the encoded cursor, not the row.
    if (isDelta && nextCursor) {
      const sent = decodeDeltaCursor(nextCursor);
      if (sent) reportIfCursorStuck('labels', maxCursor(since, parsedCursor)!, sent);
    }

    // The delta cursor to persist: the last row DELIVERED, or the caller's own
    // cursor when the page was empty. Never a clock reading — a cursor that
    // moved past rows the client didn't receive is exactly the silent loss this
    // endpoint is meant to be free of. Only meaningful in delta mode.
    //
    // Times are whole seconds, so a row just delivered can change again without its
    // time moving. The last page's cursor stays short of those, to deliver them again.
    let nextSince: string | undefined;
    if (since) {
      let next = last ? { updatedAt: last.updated_at, id: last.id } : since;
      if (!hasMore && next.updatedAt > settledAt) {
        next = maxCursor(since, { updatedAt: settledAt, id: 0 })!;
      }
      nextSince = encodeDeltaCursor(next.updatedAt, next.id);
    }

    return new Response(JSON.stringify({ labels, cursor: nextCursor, nextSince, hasMore }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to get labels:', error);
    return new Response(JSON.stringify({ error: 'Failed to get labels' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

interface AddLabelRequest {
  itemKey: string;
  itemType: string;
  label: string;
  props?: Record<string, unknown>;
  // When the USER made this change, unix ms. Optional: an older client omits it
  // and gets server-now, i.e. today's arrival-ordered behaviour.
  updatedAt?: number;
  // 'replace' (default) writes props as the authoritative set for this item.
  // 'merge' unions the incoming highlights into whatever is already stored.
  // See MERGE_HIGHLIGHTS_CONFLICT for when a client should ask for it.
  mode?: 'replace' | 'merge';
}

/**
 * The conflict clause every label write shares.
 *
 * `WHERE excluded.client_updated_at >= client_updated_at` is what makes the
 * winner the later USER action rather than the later HTTP request: a queue
 * draining an hour after the fact no longer overwrites what the user did on
 * another device in the meantime. `>=` (not `>`) so an idempotent retry of the
 * same write still lands.
 *
 * COALESCE covers a row an older Worker inserted mid-deploy with no value.
 */
export const LABEL_UPSERT_CONFLICT = `ON CONFLICT(user_did, item_key, label) DO UPDATE SET
         props = excluded.props,
         updated_at = excluded.updated_at,
         client_updated_at = excluded.client_updated_at,
         deleted_at = NULL
       WHERE excluded.client_updated_at >= COALESCE(item_labels_cache.client_updated_at, 0)`;

/**
 * Union-by-id upsert for the `highlights` list, for code that adds highlights to
 * it directly: the read-later import and the private space's sync. (What a device
 * sends goes through services/highlight-store.ts, which takes these additions up
 * the next time a highlight on the item changes.)
 *
 * A merge write is additive, so it carries neither hazard and needs neither
 * guard:
 *   - it always lands (refusing it on staleness IS the bug, and it can destroy
 *     nothing), while `client_updated_at` keeps the greater of the two so a
 *     later replace still wins normally;
 *   - on an id present in both sides the incoming one wins, matching the
 *     client's own inbound union;
 *   - a tombstoned row contributes nothing (`deleted_at IS NULL`), so merging
 *     never resurrects highlights the reader deleted.
 *
 * The anti-join is `NOT EXISTS` with `IS` rather than `NOT IN`, because `NOT IN`
 * over a subquery containing a NULL is NULL for every row: one incoming
 * highlight without an `id` would drop the reader's ENTIRE stored array. The
 * handler also rejects id-less elements outright, so this is the second of two
 * locks on the one path written to prevent silent data loss.
 *
 * `updated_at` still advances, so the forward delta re-delivers the merged row
 * to every other device.
 */
export const MERGE_HIGHLIGHTS_CONFLICT = `ON CONFLICT(user_did, item_key, label) DO UPDATE SET
         props = json_object('highlights', (
           SELECT json_group_array(json(value)) FROM (
             SELECT value FROM json_each(json_extract(excluded.props, '$.highlights'))
             UNION ALL
             SELECT value FROM json_each(json_extract(item_labels_cache.props, '$.highlights')) AS kept
              WHERE item_labels_cache.deleted_at IS NULL
                AND NOT EXISTS (
                  SELECT 1
                    FROM json_each(json_extract(excluded.props, '$.highlights')) AS incoming
                   WHERE json_extract(incoming.value, '$.id') IS
                         json_extract(kept.value, '$.id'))
           )
         )),
         updated_at = excluded.updated_at,
         client_updated_at = MAX(
           excluded.client_updated_at,
           COALESCE(item_labels_cache.client_updated_at, 0)
         ),
         deleted_at = NULL`;

/** The highlights in a `highlights` label's props that can be told apart: those with an id. */
function listOf(props: Record<string, unknown> | undefined): HighlightData[] {
  const list = props?.highlights;
  return Array.isArray(list) ? list.filter(isHighlight) : [];
}

export function isHighlight(value: unknown): value is HighlightData {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { id } = value as { id?: unknown };
  return typeof id === 'string' && id !== '';
}

const MAX_HIGHLIGHT_CHANGES = 200;
/** A device's clock this far from ours is wrong, not a request that took its time. */
const CLOCK_OFF_MS = 60_000;
const MAX_ALIASES = 10;

/** What to add to a device's times, read by its own clock, so a wrong one doesn't lose its changes. */
export function clockShift(deviceNow: unknown, nowMs: number): number {
  const off = typeof deviceNow === 'number' ? nowMs - deviceNow : 0;
  return Math.abs(off) > CLOCK_OFF_MS ? off : 0;
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'string');

const isTimes = (value: unknown): value is Record<string, number> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((v) => typeof v === 'number');

/** One change as a device sent it, or null if it isn't one. No time is later than ours. */
function parseHighlightChange(
  value: unknown,
  nowMs: number,
  shift: number
): HighlightChange | null {
  const time = (at: number) => clampClientUpdatedAt(at + shift, nowMs);
  if (typeof value !== 'object' || value === null) return null;
  const { id, itemKey, itemType, highlight, aliases, at, fields } = value as Record<
    string,
    unknown
  >;
  if (typeof id !== 'string' || !id) return null;
  if (typeof itemKey !== 'string' || !itemKey) return null;
  if (typeof itemType !== 'string' || !itemType) return null;
  if (highlight !== null && !(isHighlight(highlight) && highlight.id === id)) return null;
  if (aliases !== undefined && !(isStrings(aliases) && aliases.length <= MAX_ALIASES)) return null;
  if (at !== undefined && typeof at !== 'number') return null;
  if (fields !== undefined && !isTimes(fields)) return null;
  // Added or removed at some time, or edited in some field.
  if (at === undefined && (highlight === null || !fields || Object.keys(fields).length === 0)) {
    return null;
  }
  return {
    id,
    itemKey,
    itemType,
    highlight,
    ...(aliases ? { aliases } : {}),
    ...(at !== undefined ? { at: time(at) } : {}),
    ...(fields
      ? {
          fields: Object.fromEntries(
            Object.entries(fields).map(([field, when]) => [field, time(when)])
          ),
        }
      : {}),
  };
}

// POST /api/highlights - Add, edit or remove highlights one by one. Every change can
// be sent again safely, and they reach other devices in the label delta.
export async function handleHighlightChanges(request: Request, env: Env): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const session = await getSessionFromRequest(request, env);
  if (!session) return json({ error: 'Unauthorized' }, 401);

  let body: { changes?: unknown; now?: unknown } | null;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  const sent = body?.changes;
  if (!Array.isArray(sent) || sent.length === 0) {
    return json({ error: 'changes array is required' }, 400);
  }
  if (sent.length > MAX_HIGHLIGHT_CHANGES) {
    return json({ error: `Too many changes (max ${MAX_HIGHLIGHT_CHANGES})` }, 400);
  }
  const nowMs = Date.now();
  const shift = clockShift(body?.now, nowMs);
  const changes = sent.map((change) => parseHighlightChange(change, nowMs, shift));
  if (changes.includes(null)) return json({ error: 'Invalid highlight change' }, 400);

  try {
    await applyHighlightChanges(env, session.did, changes as HighlightChange[]);
    return json({ success: true });
  } catch (error) {
    console.error('Failed to change highlights:', error);
    return json({ error: 'Failed to change highlights' }, 500);
  }
}

// POST /api/labels - Add or update a label
export async function handleAddLabel(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: AddLabelRequest;
  try {
    body = (await request.json()) as AddLabelRequest;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { itemKey, itemType, label, props } = body;

  if (!itemKey || !itemType || !label) {
    return new Response(JSON.stringify({ error: 'itemKey, itemType, and label are required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Merge is defined only for `highlights`, whose props are an array of
  // id-bearing objects. Refuse rather than quietly replacing: a client asking
  // to merge something else has a bug, and silently doing the destructive
  // thing instead is how it would stay hidden.
  const merge = body.mode === 'merge';
  if (merge && label !== 'highlights') {
    return new Response(JSON.stringify({ error: "mode 'merge' is only valid for 'highlights'" }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const mergeHighlights = (props as { highlights?: unknown } | undefined)?.highlights;
  if (merge && !Array.isArray(mergeHighlights)) {
    return new Response(
      JSON.stringify({ error: "mode 'merge' requires props.highlights to be an array" }),
      { status: 400, headers: { 'Content-Type': 'application/json' } }
    );
  }
  // The union is BY ID, so an element without one has no defined behaviour on
  // either side of the merge. Refuse the write instead.
  if (merge && !(mergeHighlights as unknown[]).every(isHighlight)) {
    return new Response(
      JSON.stringify({ error: "mode 'merge' requires every highlight to carry a string id" }),
      { status: 400, headers: { 'Content-Type': 'application/json' } }
    );
  }

  const rkey = generateTid();
  const nowMs = Date.now();
  const now = Math.floor(nowMs / 1000);
  const clientUpdatedAt = clampClientUpdatedAt(body.updatedAt, nowMs);

  try {
    if (label === 'highlights') {
      await applyHighlightList(env, session.did, {
        itemKey,
        itemType,
        highlights: listOf(props),
        at: clientUpdatedAt,
        mode: body.mode,
      });
      return new Response(JSON.stringify({ success: true, rkey }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    await env.DB.prepare(
      `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, props, rkey, created_at, updated_at, client_updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ${LABEL_UPSERT_CONFLICT}`
    )
      .bind(
        session.did,
        itemKey,
        itemType,
        label,
        props ? JSON.stringify(props) : null,
        rkey,
        now,
        now,
        clientUpdatedAt
      )
      .run();

    return new Response(JSON.stringify({ success: true, rkey }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to add label:', error);
    return new Response(JSON.stringify({ error: 'Failed to add label' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

interface DeleteLabelRequest {
  itemKey: string;
  label: string;
  updatedAt?: number;
}

// DELETE /api/labels - Remove a label
export async function handleDeleteLabel(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: DeleteLabelRequest;
  try {
    body = (await request.json()) as DeleteLabelRequest;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { itemKey, label } = body;

  if (!itemKey || !label) {
    return new Response(JSON.stringify({ error: 'itemKey and label are required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    // Soft-delete (tombstone): bump updated_at and set deleted_at so the row
    // surfaces in other devices' `?since=` deltas as a removal. A later re-add
    // resurrects it (ON CONFLICT clears deleted_at); the hourly cron GCs old
    // tombstones. `read` positions are owned by the reading route and are still
    // hard-deleted there — they never reach this handler.
    //
    // Guarded by the same user-time comparison as the upsert, so a late-draining
    // queue can't resurrect stale intent in EITHER direction: removing a label
    // is as much a user action as adding one.
    const nowMs = Date.now();
    const now = Math.floor(nowMs / 1000);
    const clientUpdatedAt = clampClientUpdatedAt(body.updatedAt, nowMs);
    if (label === 'highlights') {
      await applyHighlightList(env, session.did, {
        itemKey,
        itemType: 'article',
        highlights: [],
        at: clientUpdatedAt,
      });
      return new Response(JSON.stringify({ success: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    await env.DB.prepare(
      `UPDATE item_labels_cache SET deleted_at = ?, updated_at = ?, client_updated_at = ?
        WHERE user_did = ? AND item_key = ? AND label = ?
          AND ? >= COALESCE(client_updated_at, 0)`
    )
      .bind(now, now, clientUpdatedAt, session.did, itemKey, label, clientUpdatedAt)
      .run();

    return new Response(JSON.stringify({ success: true }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to delete label:', error);
    return new Response(JSON.stringify({ error: 'Failed to delete label' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

interface BulkAddLabelsRequest {
  labels: Array<{
    itemKey: string;
    itemType: string;
    label: string;
    props?: Record<string, unknown>;
    updatedAt?: number;
  }>;
  // Per-request fallback for callers whose items share one intent time.
  updatedAt?: number;
}

// POST /api/labels/bulk - Bulk add labels
export async function handleBulkAddLabels(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: BulkAddLabelsRequest;
  try {
    body = (await request.json()) as BulkAddLabelsRequest;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { labels } = body;

  if (!labels || !Array.isArray(labels) || labels.length === 0) {
    return new Response(JSON.stringify({ error: 'labels array is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (labels.length > 500) {
    return new Response(JSON.stringify({ error: 'Too many labels (max 500)' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const nowMs = Date.now();
  const now = Math.floor(nowMs / 1000);

  try {
    for (const item of labels.filter((l) => l.label === 'highlights')) {
      await applyHighlightList(env, session.did, {
        itemKey: item.itemKey,
        itemType: item.itemType,
        highlights: listOf(item.props),
        at: clampClientUpdatedAt(item.updatedAt ?? body.updatedAt, nowMs),
      });
    }
    const others = labels.filter((l) => l.label !== 'highlights');
    const statements = others.map((item) => {
      const rkey = generateTid();
      const clientUpdatedAt = clampClientUpdatedAt(item.updatedAt ?? body.updatedAt, nowMs);
      return env.DB.prepare(
        `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, props, rkey, created_at, updated_at, client_updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ${LABEL_UPSERT_CONFLICT}`
      ).bind(
        session.did,
        item.itemKey,
        item.itemType,
        item.label,
        item.props ? JSON.stringify(item.props) : null,
        rkey,
        now,
        now,
        clientUpdatedAt
      );
    });

    if (statements.length > 0) await env.DB.batch(statements);

    return new Response(JSON.stringify({ success: true, count: labels.length }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to bulk add labels:', error);
    return new Response(JSON.stringify({ error: 'Failed to bulk add labels' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
