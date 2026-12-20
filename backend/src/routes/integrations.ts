import type { Env, Session } from '../types';
import { getSessionFromRequest } from '../services/oauth';
import { createPDSClient, isRecordNotFound, type PDSClient } from '../services/pds-client';
import { generateTid } from '../utils/tid';
import { normalizeArticleUrl } from '../utils/url-normalize';
import { pageDoi, savedDoiFor } from '../services/paper-doi';
import {
  findMemberships,
  editMemberships,
  MembershipEditError,
  type IntegrationProvider,
} from '../services/integration-membership';
import { SEMBLE_SCOPES, MARGIN_SCOPES } from './auth';
import {
  BLUESKY_IMAGE_SCOPES,
  BLUESKY_POST_SCOPES,
  BOOKMARK_SCOPES,
  SEMBLE_CONNECTION_SCOPES,
  USERINPUT_IMAGE_SCOPES,
  USERINPUT_SCOPES,
  USERINPUT_VOTE_SCOPES,
  type ScopeFeature,
} from '../config/scopes';
import { grantsScopes } from '../services/scope-check';
import { listAllRecordsPublic } from '../services/backing/read';
import { marginSaveItem } from '../services/backing/write';
import { resolvePdsUrl } from '../utils/did-resolver';
import { isScopeDenial } from '../services/follow-links-store';
import { publicExcerpt } from '../utils/html-text';

/**
 * The scope sets a request can be gated on. `semble-connections` is a *separate*
 * capability from `semble`, not a superset: the connection scope is newer than
 * every live session, so folding it into the Semble set would break card saves
 * for everyone until they re-authed (see config/scopes.ts).
 */
export type ScopeGate =
  | 'semble'
  | 'margin'
  | 'bookmarks'
  | 'semble-connections'
  | 'userinput'
  | 'userinput-votes'
  | 'userinput-images'
  | 'blueskyPost';

const SCOPE_SETS: Record<ScopeGate, string[]> = {
  semble: SEMBLE_SCOPES,
  margin: MARGIN_SCOPES,
  // A Shelf collection linked to the reader's public bookmarks with one tag.
  bookmarks: BOOKMARK_SCOPES,
  'semble-connections': SEMBLE_CONNECTION_SCOPES,
  // Posting to the feedback board writes a record to the reader's own repo, the
  // same "external app lexicon on the user's PDS" shape as the two above.
  userinput: USERINPUT_SCOPES,
  'userinput-votes': USERINPUT_VOTE_SCOPES,
  'userinput-images': USERINPUT_IMAGE_SCOPES,
  // Also posting a share to Bluesky: the post record plus its images, together,
  // since a text shot that can't upload is a post that can't be written.
  blueskyPost: [...BLUESKY_POST_SCOPES, ...BLUESKY_IMAGE_SCOPES],
};

/**
 * Check if the session has the required scopes for a specific integration
 */
export function hasIntegrationScopes(session: Session, integration: ScopeGate): boolean {
  return grantsScopes(session.grantedScopes, SCOPE_SETS[integration]);
}

/** The feature a reader grants (POST /api/auth/upgrade) to pass a gate. */
export const GATE_FEATURE: Record<ScopeGate, ScopeFeature> = {
  semble: 'semble',
  margin: 'margin',
  bookmarks: 'bookmarks',
  'semble-connections': 'semble',
  userinput: 'feedback',
  'userinput-votes': 'feedback',
  'userinput-images': 'feedback',
  blueskyPost: 'blueskyPost',
};

/**
 * GET /api/integrations/status — return scope status for integrations
 */
export async function handleIntegrationStatus(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(
    JSON.stringify({
      scopeStatus: {
        semble: hasIntegrationScopes(session, 'semble'),
        margin: hasIntegrationScopes(session, 'margin'),
        bookmarks: hasIntegrationScopes(session, 'bookmarks'),
        // Reported separately so a surface can tell "offer the control" from
        // "the control will trip the re-login banner" and say so up front.
        sembleConnections: hasIntegrationScopes(session, 'semble-connections'),
        // Same reason: /feedback asks before it renders a composer, so nobody
        // writes a post only to be told their session can't send it.
        userinput: hasIntegrationScopes(session, 'userinput'),
        // Attaching a screenshot needs a blob scope the post itself doesn't, so
        // the composer can offer the attach control only when it will work.
        userinputImages: hasIntegrationScopes(session, 'userinput-images'),
        // The share composer offers "Also post to Bluesky" either way, and asks
        // for access up front rather than after the linkblog post has gone out.
        blueskyPost: hasIntegrationScopes(session, 'blueskyPost'),
      },
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}

/**
 * Check session has required scopes for an integration
 */
export function checkIntegrationScopes(session: Session, integration: ScopeGate): Response | null {
  return hasIntegrationScopes(session, integration) ? null : scopeUpgradeResponse(integration);
}

function scopeUpgradeResponse(integration: ScopeGate): Response {
  // The body still names the *integration* the reader recognizes, not the
  // internal gate — the frontend keys its re-login banner off this shape.
  const name = integration === 'semble-connections' ? 'semble' : integration;
  return new Response(
    JSON.stringify({
      error: 'scope_upgrade_required',
      message: `Additional permissions are needed for ${name}.`,
      integration: name,
      feature: GATE_FEATURE[integration],
    }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }
  );
}

/**
 * The response for a PDS write that failed. The session's recorded scopes can
 * pass checkIntegrationScopes while the PDS still refuses the write (a grant it
 * no longer honours, a permission set that resolved narrower than we assumed),
 * so a scope denial from the PDS gets the same permission ask as a missing
 * scope. A retryable failure answers 503 so the client knows queueing it can
 * help; anything else is 502, which retrying won't fix.
 */
function pdsWriteFailure(
  result: { error: string; retryable: boolean; status?: number; code?: string },
  integration: ScopeGate,
  pds: PDSClient
): Response {
  if (isScopeDenial(result)) return scopeUpgradeResponse(integration);
  if (result.status === 429) {
    // The reader's PDS refused the write for its rate limit: say so, and until
    // when, so the client's queue waits for the reset rather than spending its
    // retries against a limit that may hold for the rest of the hour.
    const resetAt = pds.rateLimit?.resetAt ?? Date.now() + 60_000;
    const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
    return new Response(JSON.stringify({ error: result.error, code: 'pds_rate_limited' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': String(retryAfter) },
    });
  }
  return new Response(JSON.stringify({ error: result.error }), {
    status: result.retryable ? 503 : 502,
    headers: { 'Content-Type': 'application/json' },
  });
}

// rkeys come from utils/tid's generateTid — the real spec TID (monotonic within a
// session, decodes back to a timestamp), shared with the backing write path.

/**
 * POST /api/integrations/semble/cards — create a network.cosmik.card on PDS
 */
export async function handleCreateSembleCard(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'semble');
  if (checkResult) return checkResult;

  let body: {
    url: string;
    title?: string;
    description?: string;
    author?: string;
    publishedAt?: string;
    collections?: { uri: string; cid: string }[];
    // Legacy single-collection fields — still accepted from in-flight queued entries
    collectionUri?: string;
    collectionCid?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.url) {
    return new Response(JSON.stringify({ error: 'url is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const collections: { uri: string; cid: string }[] =
    body.collections && body.collections.length > 0
      ? body.collections
      : body.collectionUri && body.collectionCid
        ? [{ uri: body.collectionUri, cid: body.collectionCid }]
        : [];

  const rkey = generateTid();
  const metadata: Record<string, string> = {};
  if (body.title) metadata.title = body.title;
  const description = body.description ? publicExcerpt(body.description) : '';
  if (description) metadata.description = description;
  if (body.author) metadata.author = body.author;
  if (body.publishedAt) metadata.publishedDate = body.publishedAt;
  // Semble's card has a field for the paper a page is (urlMetadata.doi):
  // other apps can find its versions by it.
  const doi = pageDoi(body.url, await savedDoiFor(env, session.did, body.url));
  if (doi) metadata.doi = doi;
  const record = {
    $type: 'network.cosmik.card',
    type: 'URL',
    content: {
      url: body.url,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    },
    url: body.url,
    createdAt: new Date().toISOString(),
  };

  const pdsClient = createPDSClient(session);
  const result = await pdsClient.putRecord('network.cosmik.card', rkey, record);

  if (!result.success) return pdsWriteFailure(result, 'semble', pdsClient);

  // For each selected collection, create a collectionLink record.
  const collectionResults: { uri: string; error?: string }[] = [];
  for (const col of collections) {
    const linkRkey = generateTid();
    const collectionLink = {
      $type: 'network.cosmik.collectionLink',
      collection: { uri: col.uri, cid: col.cid },
      card: { uri: result.data.uri, cid: result.data.cid },
      addedBy: session.did,
      addedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    const linkResult = await pdsClient.putRecord(
      'network.cosmik.collectionLink',
      linkRkey,
      collectionLink
    );
    collectionResults.push(
      linkResult.success ? { uri: col.uri } : { uri: col.uri, error: linkResult.error }
    );
  }

  return new Response(
    JSON.stringify({
      uri: result.data.uri,
      cid: result.data.cid,
      ...(collectionResults.length > 0 ? { collectionResults } : {}),
    }),
    { status: 201, headers: { 'Content-Type': 'application/json' } }
  );
}

/**
 * GET /api/integrations/semble/cards — list all URL cards in the user's PDS.
 *
 * This is intentionally read live rather than cached: cards may have been made
 * in Semble itself, and the connection picker must search that whole library,
 * not only articles the reader also saved in Skyreader.
 */
export async function handleListSembleCards(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'semble');
  if (checkResult) return checkResult;

  const pdsClient = createPDSClient(session);
  const result = await pdsClient.listAllRecords<{
    type?: string;
    url?: string;
    content?: { url?: string; metadata?: { title?: string; author?: string } };
    createdAt?: string;
  }>('network.cosmik.card');

  if (!result.success) {
    return new Response(JSON.stringify({ error: result.error }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const cards = result.data.flatMap((record) => {
    if (record.value.type && record.value.type !== 'URL') return [];
    const url = record.value.content?.url ?? record.value.url;
    if (!url || !isHttpUrl(url)) return [];
    return [
      {
        uri: record.uri,
        cid: record.cid,
        url,
        title: record.value.content?.metadata?.title,
        author: record.value.content?.metadata?.author,
        createdAt: record.value.createdAt,
      },
    ];
  });

  return new Response(JSON.stringify({ cards, truncated: result.truncated ?? false }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

// The picker lists every collection a reader has, and a heavy Semble/Margin user
// can have hundreds. 20 pages x 100 is well past any real catalog; `truncated`
// lets the picker say so instead of silently hiding the tail.
const COLLECTION_LIST_PAGES = 20;

/**
 * GET /api/integrations/semble/collections — list user's network.cosmik.collection records
 */
export async function handleListSembleCollections(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'semble');
  if (checkResult) return checkResult;

  const pdsClient = createPDSClient(session);
  const result = await pdsClient.listAllRecords<{
    name?: string;
    description?: string;
    createdAt?: string;
  }>('network.cosmik.collection', { maxPages: COLLECTION_LIST_PAGES });

  if (!result.success) {
    return new Response(JSON.stringify({ error: result.error }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const collections = result.data.map((r) => ({
    uri: r.uri,
    cid: r.cid,
    name: r.value.name,
    description: r.value.description,
    createdAt: r.value.createdAt,
  }));

  return new Response(JSON.stringify({ collections, truncated: result.truncated ?? false }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Semble's connection types, exact casing. `RELATED` and `HELPFUL` are
 * non-directional; the rest read source → target.
 */
export const SEMBLE_CONNECTION_TYPES = [
  'SUPPORTS',
  'OPPOSES',
  'ADDRESSES',
  'HELPFUL',
  'LEADS_TO',
  'RELATED',
  'SUPPLEMENT',
  'EXPLAINER',
] as const;

/** Semble's lexicon caps the note at 1000 (atproto string maxLength = UTF-8 bytes). */
const MAX_NOTE_BYTES = 1000;

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Build a `network.cosmik.connection` record. Kept as one function with the
 * foreign lexicon quoted below, because `network.cosmik.*` is Semble's namespace
 * — nothing here is validated by a schema we own, so the shape lives in one
 * place that can be diffed against theirs.
 *
 * From cosmik-network/semble, `.../lexicons/connection.json` (key: tid):
 *   source        required string  — URL or AT URI
 *   target        required string  — URL or AT URI
 *   connectionType         string  — one of SEMBLE_CONNECTION_TYPES
 *   note                   string  — maxLength 1000
 *   createdAt / updatedAt  datetime
 */
export function buildSembleConnectionRecord(
  input: { source: string; target: string; connectionType?: string; note?: string },
  now: string
) {
  return {
    $type: 'network.cosmik.connection',
    source: input.source,
    target: input.target,
    ...(input.connectionType ? { connectionType: input.connectionType } : {}),
    ...(input.note ? { note: input.note } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * POST /api/integrations/semble/connections — create a network.cosmik.connection
 * on the user's PDS: a typed, directional edge from one URL to another.
 *
 * Online-only by design (no offline queue): a connection is a deliberate act on
 * live context, and unlike a card save there is nothing to reconcile later.
 */
export async function handleCreateSembleConnection(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'semble-connections');
  if (checkResult) return checkResult;

  let body: {
    source?: string;
    target?: string;
    connectionType?: string;
    note?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const bad = (error: string) =>
    new Response(JSON.stringify({ error }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });

  const source = typeof body.source === 'string' ? body.source.trim() : '';
  const target = typeof body.target === 'string' ? body.target.trim() : '';
  if (!source || !target) return bad('source and target are required');
  if (!isHttpUrl(source) || !isHttpUrl(target))
    return bad('source and target must be http(s) URLs');
  if (source === target) return bad('source and target must differ');

  const connectionType = body.connectionType?.trim();
  if (connectionType && !(SEMBLE_CONNECTION_TYPES as readonly string[]).includes(connectionType)) {
    return bad('Unknown connectionType');
  }

  const note = body.note?.trim();
  if (note && new TextEncoder().encode(note).length > MAX_NOTE_BYTES) {
    return bad(`note must be ${MAX_NOTE_BYTES} bytes or fewer`);
  }

  const rkey = generateTid();
  const record = buildSembleConnectionRecord(
    { source, target, connectionType, note },
    new Date().toISOString()
  );

  const pdsClient = createPDSClient(session);
  const result = await pdsClient.putRecord('network.cosmik.connection', rkey, record);

  if (!result.success) {
    return new Response(JSON.stringify({ error: result.error }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ uri: result.data.uri, cid: result.data.cid, rkey }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** `/api/integrations/<provider>/memberships` — the provider segment of the path. */
function providerFromPath(request: Request): IntegrationProvider | null {
  const parts = new URL(request.url).pathname.split('/');
  const provider = parts[3];
  return provider === 'semble' || provider === 'margin' ? provider : null;
}

/**
 * GET /api/integrations/:provider/memberships?url=… — which collections this URL is
 * already saved to. Read straight from the PDS: the picker opens on live state, not
 * on a Skyreader-side memory of what it once wrote.
 */
export async function handleGetIntegrationMemberships(
  request: Request,
  env: Env
): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const provider = providerFromPath(request);
  if (!provider) {
    return new Response(JSON.stringify({ error: 'Unknown integration' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, provider);
  if (checkResult) return checkResult;

  const url = new URL(request.url).searchParams.get('url');
  if (!url) {
    return new Response(JSON.stringify({ error: 'url is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const pdsClient = createPDSClient(session);
  const result = await findMemberships(pdsClient, provider, url, { did: session.did });
  if (!result.success) {
    return new Response(JSON.stringify({ error: result.error }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify(result.data), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * POST /api/integrations/:provider/memberships — apply a membership diff for one URL.
 *
 * Body: `{ url, add: [{ uri, cid? }], remove: [linkUri], title?, description?, … }`.
 * Removals only ever delete membership records (validated to this provider's lexicon
 * and the caller's own repo); the card/note itself is never deleted. The metadata
 * fields are used only when the URL has no item yet and one has to be created.
 */
export async function handleEditIntegrationMemberships(
  request: Request,
  env: Env
): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const provider = providerFromPath(request);
  if (!provider) {
    return new Response(JSON.stringify({ error: 'Unknown integration' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, provider);
  if (checkResult) return checkResult;

  let body: {
    url?: string;
    add?: { uri: string; cid?: string }[];
    remove?: string[];
    title?: string;
    description?: string;
    author?: string;
    publishedAt?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.url) {
    return new Response(JSON.stringify({ error: 'url is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const add = (body.add ?? []).filter((c) => c && typeof c.uri === 'string');
  const remove = (body.remove ?? []).filter((uri) => typeof uri === 'string');

  const pdsClient = createPDSClient(session);
  try {
    const result = await editMemberships(pdsClient, session.did, provider, {
      url: body.url,
      add,
      remove,
      title: body.title,
      description: body.description,
      author: body.author,
      publishedAt: body.publishedAt,
      doi: await savedDoiFor(env, session.did, body.url),
    });
    return new Response(JSON.stringify(result), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MembershipEditError) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: err.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw err;
  }
}

/**
 * POST /api/integrations/margin/bookmarks — save a page to Margin.
 *
 * Written as a community bookmark when the session may, else as an
 * at.margin.note with `motivation: 'bookmarking'` (`marginSaveItem`). No `body`:
 * that's the reader's own words on Margin, and a save carries none, so a
 * `description` in the request is ignored.
 */
export async function handleCreateMarginBookmark(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'margin');
  if (checkResult) return checkResult;

  let body: {
    url: string;
    title?: string;
    description?: string;
    collectionUris?: string[];
    // Legacy single-collection field — still accepted from in-flight queued entries
    collectionUri?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.url) {
    return new Response(JSON.stringify({ error: 'url is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const collectionUris: string[] =
    body.collectionUris && body.collectionUris.length > 0
      ? body.collectionUris
      : body.collectionUri
        ? [body.collectionUri]
        : [];

  const rkey = generateTid();
  const pdsClient = createPDSClient(session);
  const item = marginSaveItem(pdsClient, body.url, body.title);
  const result = await pdsClient.putRecord(item.collection, rkey, item.record);

  if (!result.success) return pdsWriteFailure(result, 'margin', pdsClient);

  // For each selected collection, create a collectionItem record.
  const collectionResults: { uri: string; error?: string }[] = [];
  for (const uri of collectionUris) {
    const itemRkey = generateTid();
    const collectionItem = {
      $type: 'at.margin.collectionItem',
      collection: uri,
      annotation: result.data.uri,
      createdAt: new Date().toISOString(),
    };
    const itemResult = await pdsClient.putRecord(
      'at.margin.collectionItem',
      itemRkey,
      collectionItem
    );
    collectionResults.push(itemResult.success ? { uri } : { uri, error: itemResult.error });
  }

  return new Response(
    JSON.stringify({
      uri: result.data.uri,
      cid: result.data.cid,
      ...(collectionResults.length > 0 ? { collectionResults } : {}),
    }),
    { status: 201, headers: { 'Content-Type': 'application/json' } }
  );
}

interface MarginNoteBody {
  source: string;
  title?: string;
  exact: string;
  prefix?: string;
  suffix?: string;
  note?: string;
}

/**
 * The two W3C motivations a passage-anchored note moves between. Margin writes
 * a bare highlight as `highlighting` and one carrying a comment as
 * `commenting`, and flips it when the comment is added or removed — so a note
 * Skyreader writes has to follow the same rule, or Margin shows the reader's
 * annotation as a plain highlight.
 */
const PASSAGE_MOTIVATIONS = new Set(['highlighting', 'commenting']);

export function isPassageMotivation(motivation: unknown): boolean {
  return typeof motivation === 'string' && PASSAGE_MOTIVATIONS.has(motivation);
}

function passageMotivation(note: string | undefined): 'highlighting' | 'commenting' {
  return note ? 'commenting' : 'highlighting';
}

/**
 * Build an at.margin.note record. When a `note` is present it's carried as the
 * annotation's comment body — Margin expects a `{ value, format }` shape — so
 * the note stays portable across the Atmosphere, and the motivation says so.
 */
export function buildMarginNoteRecord(body: MarginNoteBody, createdAt: string) {
  const note = body.note?.trim();
  const source = normalizeArticleUrl(body.source) ?? body.source.trim();
  return {
    $type: 'at.margin.note',
    motivation: passageMotivation(note),
    target: {
      source,
      ...(body.title ? { title: body.title } : {}),
      selector: {
        type: 'TextQuoteSelector',
        exact: body.exact,
        ...(body.prefix ? { prefix: body.prefix } : {}),
        ...(body.suffix ? { suffix: body.suffix } : {}),
      },
    },
    ...(note ? { body: { value: note, format: 'text/plain' } } : {}),
    generator: { name: 'Skyreader', homepage: 'https://skyreader.app' },
    createdAt,
  };
}

/**
 * Did the read establish what the record is, or only that we couldn't tell?
 *
 * `mergeMarginNoteUpdate` falls back to rebuilding when there is nothing to
 * merge onto, and `putRecord` replaces — so answering "absent" for a read that
 * merely failed is destructive: a 502 or a rate-limit on a record *Margin*
 * wrote would stamp Skyreader's shape over the reader's own note. Only a
 * definitive answer may reach the fallback, and `retryable` is what separates
 * "it isn't there" from "ask again".
 */
export function readProvesAbsence(result: { success: boolean; retryable?: boolean }): boolean {
  return result.success || !result.retryable;
}

/**
 * Apply a note edit to the record that is already on the PDS.
 *
 * A note edit only ever changes the comment body, but `putRecord` replaces the
 * whole record — so rebuilding it from the handful of fields Skyreader happens
 * to know strips everything else. That was harmless while every updatable note
 * was one Skyreader had written. Margin ingest ends that: the reader can now
 * annotate a highlight *Margin* made, and a rebuild would stamp Skyreader's
 * `generator` onto their record, swap `target.source` for our normalized URL,
 * and drop any field of this third-party lexicon we don't model.
 *
 * So the edit is a merge, and the rebuild is only the fallback for a record
 * that isn't there to merge onto (in which case `putRecord` is creating it, and
 * Skyreader's own shape is the right one).
 */
export function mergeMarginNoteUpdate(
  existing: unknown,
  body: MarginNoteBody,
  createdAt: string
): Record<string, unknown> {
  if (!existing || typeof existing !== 'object') return buildMarginNoteRecord(body, createdAt);
  const record = existing as Record<string, unknown>;
  if (record.$type !== 'at.margin.note') return buildMarginNoteRecord(body, createdAt);

  const note = body.note?.trim();
  const next = { ...record };
  // Adding or clearing the comment moves the note between highlighting and
  // commenting. Any other motivation is Margin's own call and stays as it is.
  if (isPassageMotivation(record.motivation)) next.motivation = passageMotivation(note);
  if (!note) {
    // Clearing the note drops the body; everything else the record carries stays.
    delete next.body;
    return next;
  }

  // Keep whatever format the record already declared — Margin owns that choice
  // for its own notes, and only a body we're introducing gets our default. A
  // legacy bare-string body has no format to keep, and reads as undefined here.
  const previous = next.body as Record<string, unknown> | undefined;
  const format = typeof previous?.format === 'string' ? previous.format : 'text/plain';
  next.body = { value: note, format };
  return next;
}

/**
 * POST /api/integrations/margin/notes — create an at.margin.note (highlight) on PDS
 */
export async function handleCreateMarginNote(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'margin');
  if (checkResult) return checkResult;

  let body: MarginNoteBody;
  try {
    body = (await request.json()) as MarginNoteBody;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.source || !body.exact) {
    return new Response(JSON.stringify({ error: 'source and exact are required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const rkey = generateTid();
  const record = buildMarginNoteRecord(body, new Date().toISOString());

  const pdsClient = createPDSClient(session);
  const result = await pdsClient.putRecord('at.margin.note', rkey, record);

  if (!result.success) return pdsWriteFailure(result, 'margin', pdsClient);

  return new Response(JSON.stringify({ uri: result.data.uri, cid: result.data.cid, rkey }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * PUT /api/integrations/margin/notes/:rkey — update an existing at.margin.note
 * (e.g. to add/edit/clear its note body), reusing the same rkey.
 */
export async function handleUpdateMarginNote(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'margin');
  if (checkResult) return checkResult;

  const rkey = new URL(request.url).pathname.split('/').pop();
  if (!rkey) {
    return new Response(JSON.stringify({ error: 'rkey is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: MarginNoteBody;
  try {
    body = (await request.json()) as MarginNoteBody;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.source || !body.exact) {
    return new Response(JSON.stringify({ error: 'source and exact are required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const pdsClient = createPDSClient(session);

  // Read the record before writing it: `putRecord` replaces, so the edit is a
  // merge onto what's already there (see mergeMarginNoteUpdate). That also
  // preserves the original creation time — a note edit reuses the rkey and must
  // not rewrite when the highlight was first made.
  const existing = await pdsClient.getRecord<Record<string, unknown>>('at.margin.note', rkey);

  if (!readProvesAbsence(existing)) {
    if (!existing.success && existing.status === 429) {
      return pdsWriteFailure(existing, 'margin', pdsClient);
    }
    return new Response(JSON.stringify({ error: 'Could not read the note to update' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // The PDS says it isn't there: it was deleted on Margin. Recreating it would
  // undo that, and the reader's next Margin sync would import the revived note
  // as a second highlight. The client unpublishes its highlight on this 404.
  // Any other definitive failure (an auth refusal, say) is not a deletion, and
  // goes on to the write as before, where it surfaces as what it is.
  if (!existing.success && isRecordNotFound(existing)) {
    return new Response(JSON.stringify({ error: 'Note not found', code: 'note_gone' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const existingValue = existing.success ? existing.data.value : null;
  const record = mergeMarginNoteUpdate(existingValue, body, new Date().toISOString());

  const result = await pdsClient.putRecord('at.margin.note', rkey, record);

  if (!result.success) return pdsWriteFailure(result, 'margin', pdsClient);

  return new Response(JSON.stringify({ uri: result.data.uri, cid: result.data.cid, rkey }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * DELETE /api/integrations/margin/notes/:rkey — delete an at.margin.note from PDS
 */
export async function handleDeleteMarginNote(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'margin');
  if (checkResult) return checkResult;

  const rkey = new URL(request.url).pathname.split('/').pop();
  if (!rkey) {
    return new Response(JSON.stringify({ error: 'rkey is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const pdsClient = createPDSClient(session);
  const result = await pdsClient.deleteRecord('at.margin.note', rkey);

  if (!result.success) return pdsWriteFailure(result, 'margin', pdsClient);

  return new Response(JSON.stringify({ success: true }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * GET /api/integrations/margin/collections — list user's at.margin.collection records
 */
export async function handleListMarginCollections(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const checkResult = checkIntegrationScopes(session, 'margin');
  if (checkResult) return checkResult;

  const pdsClient = createPDSClient(session);
  const result = await pdsClient.listAllRecords<{
    name?: string;
    description?: string;
    createdAt?: string;
  }>('at.margin.collection', { maxPages: COLLECTION_LIST_PAGES });

  if (!result.success) {
    return new Response(JSON.stringify({ error: result.error }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const collections = result.data.map((r) => ({
    uri: r.uri,
    cid: r.cid,
    name: r.value.name,
    description: r.value.description,
    createdAt: r.value.createdAt,
  }));

  return new Response(JSON.stringify({ collections, truncated: result.truncated ?? false }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

// --- Margin highlight import (the READ direction) -------------------------
//
// Skyreader has always pushed highlights out as at.margin.note records; this is
// the only path that reads the user's own notes back, so the review deck can
// cover everything they've highlighted across the Atmosphere. The notes are
// public, and the read is public XRPC against their own repo (same auth-free
// primitive the backed-saves snapshot uses), so it needs no Margin scope and runs
// for every reader. Writing back (a note edited or a highlight deleted here) does
// need the scopes; the response says whether the session holds them, and the
// client holds those writes until the reader allows Margin access.
//
// at.margin.note is a third-party lexicon that has already changed shape once,
// so every field is parsed defensively — one malformed record is skipped, never
// thrown, so a single bad note can't lose the whole poll.

// How many URLs (or host prefixes) one save-matching statement carries. Keep
// comfortably below D1's 100 bound-parameter cap.
export const MATCH_CHUNK = 40;

export interface MarginHighlightNote {
  uri: string;
  rkey: string;
  url: string;
  urlNormalized: string;
  title?: string;
  selector: { type: 'TextQuoteSelector'; exact: string; prefix?: string; suffix?: string };
  note?: string;
  createdAt?: string;
  /** The app that wrote the note (`generator.name`), when it says. */
  generator?: string;
  /**
   * The user's save this note's URL landed on, when there is one. A save backed
   * by a Semble or Margin collection has no record_uri (and a link save no
   * guid), so the rkey, which every save has, is the key that always resolves.
   */
  match: { itemGuid: string | null; uri: string | null; rkey: string } | null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * Parse one at.margin.note into a highlight, or null when it isn't one we can
 * use: a bookmarking note (that's a save, not a highlight), a missing or
 * non-TextQuote selector, an empty quote, or a source that isn't an http(s) URL.
 */
export function parseMarginHighlightNote(
  uri: string,
  value: unknown
): Omit<MarginHighlightNote, 'match'> | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (!isPassageMotivation(record.motivation)) return null;

  const target = record.target;
  if (!target || typeof target !== 'object') return null;
  const targetRecord = target as Record<string, unknown>;

  const source = optionalString(targetRecord.source);
  if (!source) return null;
  const urlNormalized = normalizeArticleUrl(source);
  if (!urlNormalized) return null;

  const selector = targetRecord.selector;
  if (!selector || typeof selector !== 'object') return null;
  const selectorRecord = selector as Record<string, unknown>;
  if (selectorRecord.type !== 'TextQuoteSelector') return null;
  const exact = optionalString(selectorRecord.exact);
  if (!exact) return null;

  const rkey = uri.split('/').pop();
  if (!rkey) return null;

  // The note body is a W3C comment body ({ value, format }); older records may
  // carry a bare string.
  let note: string | undefined;
  const body = record.body;
  if (typeof body === 'string') note = optionalString(body);
  else if (body && typeof body === 'object') {
    note = optionalString((body as Record<string, unknown>).value);
  }

  return {
    uri,
    rkey,
    url: source,
    urlNormalized,
    title: optionalString(targetRecord.title),
    selector: {
      type: 'TextQuoteSelector',
      exact,
      prefix: optionalString(selectorRecord.prefix),
      suffix: optionalString(selectorRecord.suffix),
    },
    note,
    createdAt: optionalString(record.createdAt),
    generator:
      record.generator && typeof record.generator === 'object'
        ? optionalString((record.generator as Record<string, unknown>).name)
        : undefined,
  };
}

/**
 * A LIKE prefix that every raw save URL keying to `normalized` must start with:
 * scheme + host, the two parts normalization preserves (it lowercases the host —
 * LIKE is ASCII-case-insensitive, so that still matches — and only ever edits the
 * port, query, fragment and trailing slash after it). Narrowing the un-keyed read
 * by host is what keeps it from being "every save this user has ever made".
 */
function hostLikePrefix(normalized: string): string | null {
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return null;
  }
  // `\` escapes LIKE's own wildcards so a host containing `_` or `%` (legal in a
  // stored URL, rare in practice) stays a literal.
  const literal = `${url.protocol}//${url.hostname}`.replace(/[\\%_]/g, '\\$&');
  return `${literal}%`;
}

/**
 * Join parsed notes onto the user's saves by normalized URL. Returns a lookup
 * keyed by normalized URL.
 *
 * Two passes, because `url_normalized` is only written on the backed-save path
 * (`saved.ts` — the native inserts omit it, and `backfillUrlNormalized` runs only
 * when a user turns Semble/Margin backing on). So for a default-backing account
 * every save has a NULL key and the second pass is the one that matches; for a
 * backed account the first, indexed pass is. Neither is the "legacy tail".
 */
async function matchNotesToSaves(
  env: Env,
  did: string,
  urls: string[]
): Promise<Map<string, { itemGuid: string | null; uri: string | null; rkey: string }>> {
  const matches = new Map<string, { itemGuid: string | null; uri: string | null; rkey: string }>();
  if (urls.length === 0) return matches;

  // Current rows have an indexed normalized key, so keep that lookup bounded.
  for (let i = 0; i < urls.length; i += MATCH_CHUNK) {
    const chunk = urls.slice(i, i + MATCH_CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const result = await env.DB.prepare(
      `SELECT rkey, url, url_normalized, item_guid, record_uri FROM saved_articles
       WHERE user_did = ? AND url_normalized IN (${placeholders})`
    )
      .bind(did, ...chunk)
      .all<{
        rkey: string;
        url: string | null;
        url_normalized: string | null;
        item_guid: string | null;
        record_uri: string | null;
      }>();

    for (const row of result.results || []) {
      const key = row.url_normalized;
      if (!key || matches.has(key)) continue;
      matches.set(key, { itemGuid: row.item_guid, uri: row.record_uri, rkey: row.rkey });
    }
  }

  // Only what the indexed pass couldn't answer. A Semble/Margin-backed account
  // has a normalized key on every save and matched everything above, so running
  // this anyway would be one statement per 40 hosts, every poll, over rows that
  // by definition hold none of them.
  const unmatched = urls.filter((url) => !matches.has(url));
  if (unmatched.length === 0) return matches;

  // Un-keyed rows: the raw URL may carry tracking parameters or a fragment, so it
  // can't be compared to an already-normalized note URL in SQL. Filter by host in
  // SQL — the one part both forms share — and normalize the survivors in-process.
  // ORDER BY id so two rows normalizing to the same URL (the same article saved
  // twice with different tracking params) always resolve to the same save, the
  // oldest, exactly as `backfillUrlNormalized` picks it.
  const requested = new Set(unmatched);
  const prefixes = [
    ...new Set(unmatched.map(hostLikePrefix).filter((p): p is string => p !== null)),
  ];

  for (let i = 0; i < prefixes.length; i += MATCH_CHUNK) {
    const chunk = prefixes.slice(i, i + MATCH_CHUNK);
    const clauses = chunk.map(() => `url LIKE ? ESCAPE '\\'`).join(' OR ');
    const unkeyed = await env.DB.prepare(
      `SELECT rkey, url, item_guid, record_uri FROM saved_articles
       WHERE user_did = ? AND url_normalized IS NULL AND (${clauses})
       ORDER BY id`
    )
      .bind(did, ...chunk)
      .all<{
        rkey: string;
        url: string | null;
        item_guid: string | null;
        record_uri: string | null;
      }>();

    for (const row of unkeyed.results || []) {
      const key = row.url ? normalizeArticleUrl(row.url) : null;
      if (!key || !requested.has(key) || matches.has(key)) continue;
      matches.set(key, { itemGuid: row.item_guid, uri: row.record_uri, rkey: row.rkey });
    }
  }
  return matches;
}

/**
 * GET /api/integrations/margin/highlights — the user's own at.margin.note
 * highlights, matched against their saves, plus the rkey of every note record
 * listed. Needs no Margin scope: the notes are public. The client turns the highlights into normal Skyreader highlights and
 * uses the rkeys to notice ones deleted on Margin (see
 * services/marginHighlightImport.ts).
 */
export async function handleListMarginHighlights(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const pds = (await resolvePdsUrl(session.did)) || session.pdsUrl;
  if (!pds) {
    return new Response(JSON.stringify({ error: 'Could not resolve your PDS' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let records: { uri: string; value: unknown }[];
  let truncated = false;
  // Stamped before the read, by this clock: the client dates note rkeys against
  // it, and its own clock may be far off.
  const listedAt = Date.now();
  try {
    const listed = await listAllRecordsPublic(pds, session.did, 'at.margin.note');
    records = listed.records;
    truncated = listed.truncated;
  } catch (error) {
    console.error('Failed to list at.margin.note records:', error);
    return new Response(JSON.stringify({ error: 'Could not read your Margin highlights' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const parsed: Omit<MarginHighlightNote, 'match'>[] = [];
  for (const record of records) {
    const note = parseMarginHighlightNote(record.uri, record.value);
    if (note) parsed.push(note);
  }

  const matches = await matchNotesToSaves(env, session.did, [
    ...new Set(parsed.map((note) => note.urlNormalized)),
  ]);

  const notes: MarginHighlightNote[] = parsed.map((note) => ({
    ...note,
    match: matches.get(note.urlNormalized) ?? null,
  }));

  // Every record the listing named, highlight or not, so the client can tell a
  // note deleted on Margin from one it merely can't parse any more (a reshaped
  // record must never read as a deletion). See planMarginHighlightSync.
  const rkeys = records
    .map((record) => record.uri.split('/').pop())
    .filter((rkey): rkey is string => Boolean(rkey));

  // Whether edits and deletes made here can reach Margin yet.
  const writable = hasIntegrationScopes(session, 'margin');

  return new Response(
    JSON.stringify({ notes, truncated, rkeys, did: session.did, listedAt, writable }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}
