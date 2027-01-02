import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../src/index';
import type { LibraryCollection, LibraryPage, LibrarySave } from '../src/services/library-sync';

export interface Library {
  saves: (Partial<LibrarySave> & { rkey: string })[];
  collections: (Partial<LibraryCollection> & { id: string })[];
}

let n = 0;

const run = (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .run();

/** A signed-in reader, and an app of theirs. */
export async function setUp() {
  const did = `did:plc:libraryactions${++n}`;
  const session = `session-library-${n}`;
  await run(
    'INSERT INTO users (did, handle, pds_url) VALUES (?, ?, ?)',
    did,
    did,
    'https://pds.test'
  );
  await run(
    `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at, granted_scopes)
     VALUES (?, ?, ?, 'https://pds.test', 'a', 'r', '{}', ?, 'atproto')`,
    session,
    did,
    did,
    Date.now() + 86_400_000
  );
  const call = async (method: string, path: string, body?: unknown, as = session) => {
    const ctx = createExecutionContext();
    const request = new Request<unknown, IncomingRequestCfProperties>(`https://api.test${path}`, {
      method,
      headers: { Authorization: `Bearer ${as}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);
    return { status: response.status, body: (await response.json()) as any };
  };
  return {
    did,
    call,
    send: (actions: unknown[], now?: number) =>
      call('POST', '/api/library/actions', { actions, ...(now === undefined ? {} : { now }) }),
    library: async () => (await call('GET', '/api/library/sync')).body as LibraryPage,
  };
}

export async function label(did: string, key: string, name: string, props: unknown, at = 1000) {
  await run(
    `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, props, created_at, updated_at, client_updated_at)
     VALUES (?, ?, 'saved', ?, ?, 1, 1, ?)`,
    did,
    key,
    name,
    JSON.stringify(props),
    at
  );
}

export async function save(did: string, rkey: string, more: Record<string, unknown> = {}) {
  const row = {
    user_did: did,
    rkey,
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

/** Put this library in the database, each save's state under its rkey. */
export async function seedLibrary(did: string, { saves, collections }: Library) {
  for (const s of saves) {
    await save(did, s.rkey, {
      ...(s.title === undefined ? {} : { title: s.title }),
      ...(s.author === undefined ? {} : { author: s.author }),
      ...(s.contentType === undefined ? {} : { content_type: s.contentType }),
    });
    const set = (name: string, props: unknown, at?: number) => label(did, s.rkey, name, props, at);
    if (s.archivedAt) await set('archived', { archivedAt: s.archivedAt }, s.archivedAt);
    if (s.shelved !== undefined) await set('kept', { kept: s.shelved });
    if (s.tags?.length) await set('tagged', { tags: s.tags });
    // One in the Archive too was pinned from there.
    if (s.deskPlace != null) await set('desk', { place: s.deskPlace }, s.archivedAt || undefined);
    if (s.resurfaceAt) await set('resurface', { at: s.resurfaceAt, setAt: 1000 });
    if (s.progress) await set('readProgress', s.progress, s.progress.lastReadAt);
    if (s.pdfPlace) await set('pdfPlace', s.pdfPlace);
    if (s.readings?.length) {
      await set('readings', { readings: s.readings.map((startedAt) => ({ startedAt })) });
    }
    if (s.highlights?.length) await set('highlights', { highlights: s.highlights });
  }
  for (const [i, c] of collections.entries()) {
    await run(
      `INSERT INTO shelf_collections (user_did, id, name, description, position, pinned, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1)`,
      did,
      c.id,
      c.name ?? c.id,
      c.description ?? null,
      c.position ?? i,
      c.pinned ? 1 : 0
    );
    for (const [position, rkey] of (c.saves ?? []).entries()) {
      await run(
        `INSERT INTO shelf_collection_items (user_did, collection_id, saved_rkey, position, added_at) VALUES (?, ?, ?, ?, 1)`,
        did,
        c.id,
        rkey,
        position
      );
    }
  }
}
