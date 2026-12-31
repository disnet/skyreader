import type { Env, Session } from '../types';
import { getSessionFromRequest } from '../services/oauth';
import { hasRequiredScopes, insufficientScopesResponse } from './auth';
import { createPDSClient } from '../services/pds-client';
import { savedUrlKey } from '../services/semble-connections';
import { isValidRkey, invalidRkeyResponse } from '../utils/validation';
import { linkedChanged, linkedCollectionsHolding, removeSavedFromCollections } from './shelf';
import { getUserTierLimits } from '../services/user-tier';
import { getUserSettings, type SaveBacking } from './settings';
import {
  pollBackedMembership,
  listBackedSaved,
  backedUnsave,
  extractMissingBackedContent,
} from '../services/backing/sync';
import { createMember } from '../services/backing/write';
import {
  enableBacking,
  disableBacking,
  exportNativeSaves,
  type ExportBatchResult,
  countExportableSaves,
} from '../services/backing/enable';
import { hasIntegrationScopes } from './integrations';
import {
  backingCopyStatus,
  pauseBackingCopy,
  queueBackingCopy,
  resumeBackingCopy,
  resumeStalledBackingCopy,
  uncopiedSaves,
} from '../services/backing/copy-queue';
import { normalizeArticleUrl } from '../utils/url-normalize';
import {
  domainOf,
  isClickTrackingUrl,
  saveDescription,
  saveDomain,
  unwrapLink,
} from '../utils/saved-cleanup';
import { resolvedSaveUrl } from '../services/saved-content';
import { chunkArray } from './reading';
import { deleteSavedFile, storeLinkedOriginalForUrl } from './saved-pdf';
import { trashSaves } from '../services/saved-trash';
import {
  captureSnapshot,
  deleteSnapshots,
  listSnapshots,
  type SnapshotMethod,
} from '../services/archive/snapshots';
import { exactDoi } from '../services/export/identifiers';
import { findSnapshotImage, snapshotImageUrl } from '../services/archive/snapshot-images';
import {
  storeFor,
  storedFileRef,
  STORED_FILE_COLUMNS,
  type StoredFileColumns,
} from '../services/saved-file-store';
import {
  parseMetadataEdit,
  unlessEdited,
  addEditedFields,
  type EditableColumn,
} from '../services/saved-metadata';
import { extractImportedSaves, OPEN_EXTRACT_RATE_KEY } from './saved-import';
import { LABEL_UPSERT_CONFLICT } from './labels';
import { moveHighlights } from '../services/highlight-store';
import { checkRateLimit } from '../services/rate-limit';
import {
  enqueueJobs,
  tombstoneStamp,
  JOB_CHUNK,
  JOB_DELAY_SECONDS,
  type Job,
} from '../services/jobs';
import { log, serializeError } from '../utils/logger';
import { reportError } from '../observability/sentry';
import { reportIfCursorStuck, type DeltaCursor } from '../utils/delta-cursor';
import { mirrorDeleteFromSpace, mirrorSaveToSpace } from '../services/spaces/mirror';
import { startSpacesBackfill } from '../services/spaces/backfill';
import { grantsScopes } from '../services/scope-check';
import { SAVED_SPACE_SCOPE } from '../config/scopes';

const COLLECTION = 'app.skyreader.feed.saved';

// How far GET /api/saved/updates' returned mark trails the clock (see there).
const UPDATES_SAFETY_MARGIN_MS = 60_000;

// Conservative cap on bound parameters per D1 statement (see reading.ts).
const BODIES_SQL_PARAMS = 90;

interface SavedRow {
  id: number;
  user_did: string;
  rkey: string;
  record_uri: string | null;
  url: string;
  title: string | null;
  author: string | null;
  description: string | null;
  content: string | null;
  content_type: string | null;
  domain: string | null;
  image: string | null;
  word_count: number | null;
  published_at: number | null;
  saved_at: number;
  created_at: number;
  source: string;
  item_guid: string | null;
  updated_at: number | null;
  saved_from_url: string | null;
  saved_from_title: string | null;
  original_url?: string | null;
  imported_from?: string | null;
  doi?: string | null;
}

interface CreateSavedBody {
  url: string;
  rkey: string;
  fromFeed?: boolean;
  source?: 'url' | 'feed' | 'share' | 'document';
  itemGuid?: string;
  title?: string;
  author?: string;
  description?: string;
  content?: string;
  image?: string;
  publishedAt?: string;
  domain?: string;
  wordCount?: number;
  // 'pdf' or 'epub' when the extraction came from one (the ExtractedArticle says
  // so). Any other value is ignored: a URL save is otherwise a 'webpage'.
  contentType?: 'pdf' | 'epub';
  // The DOI the page named in its <head> (ExtractedArticle.doi). Stored only
  // when it reads as one (savedDoi).
  doi?: string;
  // When the URL is already saved, upgrade the existing item's content/metadata
  // with this request's fields instead of returning 409. Used by the browser
  // extension, whose live-DOM extraction can see paywalled/JS-rendered content
  // the server-side extractor can't.
  updateContent?: boolean;
  // How the client captured `content`: 'live-dom' (the extension, from the open
  // tab) or 'server' (via /api/extract). Recorded on the save's snapshot; any
  // other value is ignored.
  captureMethod?: 'live-dom' | 'server';
  // The article the reader was in when they saved this link out of it (the
  // reader's link menu). Kept only when it reads as a web page (savedFrom).
  savedFromUrl?: string;
  savedFromTitle?: string;
  // Where the extraction's redirects ended (ExtractedArticle.finalUrl). A URL
  // save of a newsletter's tracking link or a shortener is stored under it
  // (resolvedSaveUrl), the link as clicked kept as `original_url`.
  finalUrl?: string;
}

const SAVED_FROM_URL_MAX = 2048;
const SAVED_FROM_TITLE_MAX = 300;

/**
 * Where a save came from, as stored: an http(s) link that isn't the save's own,
 * with its title trimmed and capped. Anything else is no provenance, never an
 * error: the save itself matters more than the note about it.
 */
export function savedFrom(body: {
  url?: string;
  savedFromUrl?: unknown;
  savedFromTitle?: unknown;
}): { url: string; title: string | null } | null {
  const raw = body.savedFromUrl;
  if (typeof raw !== 'string' || !raw || raw.length > SAVED_FROM_URL_MAX) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  // A page saved from itself says nothing about where it came from.
  const own = body.url ? normalizeArticleUrl(body.url) : null;
  if (raw === body.url || (own && own === normalizeArticleUrl(raw))) return null;
  const title =
    typeof body.savedFromTitle === 'string'
      ? body.savedFromTitle.replace(/\s+/g, ' ').trim().slice(0, SAVED_FROM_TITLE_MAX) || null
      : null;
  return { url: raw, title };
}

// How a save's body was captured, for its snapshot: the client's word for a URL
// save, else what the source implies. Unknown is null, never a guess.
function snapshotMethod(body: CreateSavedBody, source: string): SnapshotMethod | null {
  if (body.captureMethod === 'live-dom' || body.captureMethod === 'server') {
    return body.captureMethod;
  }
  if (source === 'feed') return 'feed';
  if (source === 'document') return 'record';
  return null;
}

// POST /api/saved — save an item from a URL or feed article
export async function handleCreateSaved(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!hasRequiredScopes(session.grantedScopes)) {
    return insufficientScopesResponse();
  }

  let body: CreateSavedBody;
  try {
    body = (await request.json()) as CreateSavedBody;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Determine source
  const source: string = body.source || (body.fromFeed ? 'feed' : 'url');

  // A PDF or EPUB saved by link keeps its original, as an upload does, fetched
  // after the response so the save itself waits on nothing (routes/saved-pdf.ts).
  const keepPdfOriginal = (response: Response): Response => {
    if (response.ok && fileContentType(body) && body.url) {
      ctx.waitUntil(storeLinkedOriginalForUrl(env, session.did, body.url));
    }
    return response;
  };

  // Feed/share/document saves are deduped by item guid, not URL (below).
  const keyedByGuid =
    (body.fromFeed || source === 'feed' || source === 'share' || source === 'document') &&
    !!body.itemGuid;
  // Share/document saves may have no URL, and so may a feed save keyed by its
  // item guid: an emailed newsletter is its own article, with no web copy. A
  // URL save always needs its URL, whatever else rides along.
  const urlOptional =
    source === 'share' || source === 'document' || (source === 'feed' && keyedByGuid);
  if (urlOptional) {
    if (typeof body.url !== 'string') body.url = '';
  } else {
    if (!body.url || typeof body.url !== 'string') {
      return new Response(JSON.stringify({ error: 'Missing url field' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  if (!body.rkey || !isValidRkey(body.rkey)) {
    return invalidRkeyResponse();
  }

  // Validate URL only for url/feed sources that carry one
  if (source !== 'share' && source !== 'document' && body.url) {
    try {
      new URL(body.url);
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid url' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  // A URL save is the article's own address, not the newsletter's tracking link
  // or the mail client's wrapper it was clicked through. A content upgrade
  // posting the address a save is stored under still finds it: the duplicate
  // check matches the link as posted too.
  let originalUrl: string | null = null;
  if (source === 'url' && body.url) {
    const resolved = resolvedSaveUrl(
      body.url,
      typeof body.finalUrl === 'string' ? body.finalUrl : null
    );
    if (resolved && resolved !== body.url) {
      // A tracker inside a mail client's wrapper is kept bare: that's the link
      // the newsletter shows, and what a later save of it will carry.
      const unwrapped = unwrapLink(body.url);
      originalUrl = isClickTrackingUrl(unwrapped) ? unwrapped : body.url;
      // A domain the client took from the link as posted (a failed extraction
      // labels the save with its host) is the wrapper's or tracker's, not the
      // article's.
      const claimed = typeof body.domain === 'string' ? body.domain.toLowerCase() : null;
      if (claimed && (claimed === domainOf(body.url) || claimed === domainOf(originalUrl))) {
        body.domain = undefined;
      }
      body.url = resolved;
    }
  }

  // A save is labelled with its own host when the extractor had none, or took
  // a paper's from its DOI link (dx.doi.org), and a description standing beside
  // a body is a summary: plain text, a few lines long.
  body.domain = saveDomain(body.url, body.domain) ?? undefined;
  if (typeof body.description === 'string') {
    body.description = saveDescription(body.description, !!body.content) ?? undefined;
  }

  // Check for duplicate — by item_guid for feed/share/document saves, by URL
  // otherwise. A save with no URL has nothing to match on: '' would collide with
  // every other URL-less save (newsletters, link-less shares).
  if (keyedByGuid) {
    const existing = await env.DB.prepare(
      'SELECT id FROM saved_articles WHERE user_did = ? AND item_guid = ?'
    )
      .bind(session.did, body.itemGuid)
      .first();

    if (existing) {
      return new Response(JSON.stringify({ error: 'Article already saved' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  } else if (body.url) {
    // A link saved before under its tracking address, or resolved before from
    // this same one, is the same save.
    // A resolved link also matches the article saved under another spelling
    // (url_key), as the import's resolution does.
    const existing = await env.DB.prepare(
      `SELECT id, rkey, record_uri FROM saved_articles
       WHERE user_did = ?1 AND (url = ?2 OR url = ?3 OR original_url = ?3
         OR (?4 IS NOT NULL AND url_key = ?4))`
    )
      .bind(
        session.did,
        body.url,
        originalUrl ?? unwrapLink(body.url),
        originalUrl ? savedUrlKey(body.url) || null : null
      )
      .first<Pick<SavedRow, 'id' | 'rkey' | 'record_uri'>>();

    if (existing) {
      // Content upgrade: a re-save carrying fresh content replaces what we have
      // (live-DOM extraction beats a paywall stub or truncated feed body).
      // This is an update of an existing save, so it deliberately runs before —
      // and doesn't count against — the monthly URL-save limit.
      if (body.updateContent && body.content) {
        return keepPdfOriginal(await handleContentUpdate(env, ctx, session, body, existing));
      }
      // Which save it is: a link that resolved to an article saved another way
      // has no other way of finding it.
      return new Response(
        JSON.stringify({
          error: 'Article already saved',
          code: 'already_saved',
          rkey: existing.rkey,
        }),
        {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
  }

  // Check monthly URL save limit for URL saves
  if (source === 'url') {
    const limits = await getUserTierLimits(env, session.did);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime();
    const countResult = await env.DB.prepare(
      `SELECT COUNT(*) as count FROM saved_articles
       WHERE user_did = ? AND source = 'url' AND imported_from IS NULL AND saved_at >= ?`
    )
      .bind(session.did, monthStart)
      .first<{ count: number }>();

    const current = countResult?.count ?? 0;
    if (current >= limits.maxUrlSavesPerMonth) {
      const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      return new Response(
        JSON.stringify({
          error: 'url_save_limit_reached',
          message: `You have reached your monthly URL save limit of ${limits.maxUrlSavesPerMonth}.`,
          limit: limits.maxUrlSavesPerMonth,
          current,
          resetsAt: nextMonth.toISOString(),
        }),
        {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
  }

  try {
    // When backing is on, EVERY save becomes a membership in the foreign
    // (Semble/Margin) collection. A URL that won't normalize (no web URL to key
    // on) falls through to the native, D1-only path below.
    const settings = await getUserSettings(env, session.did);
    if (settings.backing.provider !== 'skyreader' && normalizeArticleUrl(body.url)) {
      return keepPdfOriginal(
        await handleBackedSave(env, ctx, session, body, source, settings.backing, originalUrl)
      );
    }

    if (source === 'feed' || source === 'share' || source === 'document') {
      // Metadata save: use provided metadata, skip extraction
      return await handleMetadataSave(request, env, ctx, session, body, source);
    } else {
      // URL save: the client has already extracted the article (via /api/extract)
      // and posts the content, so nothing here fetches the page.
      return keepPdfOriginal(await handleUrlSave(request, env, ctx, session, body, originalUrl));
    }
  } catch (error) {
    console.error('Failed to save item:', error);
    // No `blocked` flag here: this route never fetches the target site, so a
    // refusal by the site surfaces on /api/extract, before the save is attempted.
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : 'Failed to save item',
      }),
      {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}

async function handleMetadataSave(
  _request: Request,
  env: Env,
  ctx: ExecutionContext,
  session: Session,
  body: CreateSavedBody,
  source: string
): Promise<Response> {
  const now = Date.now();
  const savedAt = new Date().toISOString();
  const publishedAt = body.publishedAt || null;

  // Determine content type from source
  const contentType = source === 'feed' ? 'article' : source;

  // Saves live only in D1 (canonical) and, when backing is on, in the user's
  // Semble/Margin collection (the backed path handles that earlier). We do not
  // publish an app.skyreader.feed.saved record to the PDS; record_uri is a stable
  // local identifier for this save.
  const recordUri = `at://${session.did}/${COLLECTION}/${body.rkey}`;

  // Cache in D1. The full article body (when the client supplies it for a feed
  // save) is stored here, not in the PDS record — same split as URL saves — so
  // the saved item stays readable after the source article ages out of the feed.
  await env.DB.prepare(
    `INSERT INTO saved_articles (user_did, rkey, record_uri, url, url_key, title, author, description, content, content_type, domain, image, word_count, published_at, saved_at, created_at, source, item_guid, doi)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      session.did,
      body.rkey,
      recordUri,
      body.url,
      savedUrlKey(body.url),
      body.title || null,
      body.author || null,
      body.description || null,
      body.content || null,
      contentType,
      body.domain || null,
      body.image || null,
      body.wordCount || null,
      publishedAt ? new Date(publishedAt).getTime() : null,
      now,
      now,
      source,
      body.itemGuid || null,
      savedDoi(body)
    )
    .run();
  ctx.waitUntil(
    captureSnapshot(env, {
      did: session.did,
      saveRkey: body.rkey,
      url: body.url,
      body: body.content,
      method: snapshotMethod(body, source),
    })
  );

  // Project the save into the reader's private atproto space, when their session
  // granted it. Best-effort, never awaited — D1 above is the save.
  ctx.waitUntil(mirrorSaveToSpace(env, session, body.rkey));

  return new Response(
    JSON.stringify({
      rkey: body.rkey,
      uri: recordUri,
      url: body.url,
      title: body.title || null,
      author: body.author || null,
      description: body.description || null,
      content: body.content || null,
      contentType,
      domain: body.domain || null,
      image: body.image || null,
      wordCount: body.wordCount || null,
      publishedAt,
      savedAt,
      source,
      itemGuid: body.itemGuid || null,
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}

// Upgrade an already-saved item's content in place (updateContent flag). Each
// field only overwrites when the request provides a value — same new-wins
// COALESCE shape as the backed-save upsert — so a sparse extraction never
// blanks existing metadata, and a field the reader edited by hand keeps their
// value (services/saved-metadata.ts). The rkey and record_uri are unchanged:
// this is the same save, with better content.
//
// No space mirror here (nor in handleUpdateSaved): the space record is metadata
// only, and what a content upgrade actually changes is the body plus a word
// count. The drift it leaves is a stale wordCount/title, which the dev
// saved-diff route reports as `mismatched` — see the spike memo's list of what a
// real ship would need (a reconciliation pass, not more write hooks).
async function handleContentUpdate(
  env: Env,
  ctx: ExecutionContext,
  session: Session,
  body: CreateSavedBody,
  existing: Pick<SavedRow, 'id' | 'rkey' | 'record_uri'>
): Promise<Response> {
  const publishedAt = body.publishedAt ? new Date(body.publishedAt).getTime() : null;

  const kept = await env.DB.prepare(
    `UPDATE saved_articles SET
       title = ${unlessEdited('title', 'COALESCE(?, title)')},
       author = ${unlessEdited('author', 'COALESCE(?, author)')},
       description = ${unlessEdited('description', 'COALESCE(?, description)')},
       content = COALESCE(?, content),
       domain = COALESCE(?, domain),
       image = COALESCE(?, image),
       word_count = COALESCE(?, word_count),
       published_at = ${unlessEdited('published_at', 'COALESCE(?, published_at)')},
       doi = COALESCE(?, doi),
       content_type = CASE
         WHEN ? IS NOT NULL THEN ?
         WHEN ? IS NOT NULL AND content_type IN ('pdf', 'epub') THEN 'webpage'
         ELSE content_type
       END,
       updated_at = ?
     WHERE id = ? AND user_did = ?
     RETURNING title, author, description, published_at`
  )
    .bind(
      body.title || null,
      body.author || null,
      body.description || null,
      body.content || null,
      body.domain || null,
      body.image || null,
      body.wordCount || null,
      publishedAt,
      savedDoi(body),
      // A PDF or EPUB body re-types the save as one. A web page's body replacing
      // a file's is a web page again; any other upgrade keeps the type it had.
      fileContentType(body),
      fileContentType(body),
      body.content || null,
      Date.now(),
      existing.id,
      session.did
    )
    .first<KeptMetadata>();
  // A new capture of the same save: kept beside the earlier one, not over it.
  ctx.waitUntil(
    captureSnapshot(env, {
      did: session.did,
      saveRkey: existing.rkey,
      url: body.url,
      body: body.content,
      method: snapshotMethod(body, 'url'),
    })
  );

  return new Response(
    JSON.stringify({
      rkey: existing.rkey,
      uri: existing.record_uri,
      updated: true,
      // What the save now carries: a field the reader edited kept theirs.
      ...keptMetadata(kept),
      domain: body.domain || null,
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}

type KeptMetadata = Pick<SavedRow, 'title' | 'author' | 'description' | 'published_at'>;

// A save's stored metadata in response shape, after a write that may have kept
// the reader's own edits over the request's values. Nothing when no row came back.
function keptMetadata(row: KeptMetadata | null) {
  if (!row) return {};
  return {
    title: row.title,
    author: row.author,
    description: row.description,
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
  };
}

// The file type a save's body came from, when it came from one. Only 'pdf' and
// 'epub' are accepted from the client; the field is otherwise untrusted input.
function fileContentType(body: CreateSavedBody): 'pdf' | 'epub' | null {
  return body.contentType === 'pdf' || body.contentType === 'epub' ? body.contentType : null;
}

// The DOI a save stores, from the page's own <head> (read by the extractor).
// The field is untrusted input like every other, so it's kept only when it's
// a DOI and nothing more.
function savedDoi(body: CreateSavedBody): string | null {
  return exactDoi(body.doi) ?? null;
}

// The stored type of a URL save: a file's type, else a web page.
function urlSaveContentType(body: CreateSavedBody): 'pdf' | 'epub' | 'webpage' {
  return fileContentType(body) ?? 'webpage';
}

async function handleUrlSave(
  _request: Request,
  env: Env,
  ctx: ExecutionContext,
  session: Session,
  body: CreateSavedBody,
  originalUrl: string | null
): Promise<Response> {
  const now = Date.now();
  const savedAt = new Date().toISOString();
  const publishedAt = body.publishedAt || null;

  // Saves are stored in D1 only (and in the user's Semble/Margin collection when
  // backing is on, handled earlier). No app.skyreader.feed.saved record is written
  // to the PDS; record_uri is a stable local identifier for this save.
  const recordUri = `at://${session.did}/${COLLECTION}/${body.rkey}`;
  const from = savedFrom(body);

  // Cache in D1 (content is stored here, not in PDS)
  await env.DB.prepare(
    `INSERT INTO saved_articles (user_did, rkey, record_uri, url, url_key, title, author, description, content, content_type, domain, image, word_count, published_at, saved_at, created_at, source, doi, saved_from_url, saved_from_title, original_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      session.did,
      body.rkey,
      recordUri,
      body.url,
      savedUrlKey(body.url),
      body.title || null,
      body.author || null,
      body.description || null,
      body.content || null,
      urlSaveContentType(body),
      body.domain || null,
      body.image || null,
      body.wordCount || null,
      publishedAt ? new Date(publishedAt).getTime() : null,
      now,
      now,
      'url',
      savedDoi(body),
      from?.url ?? null,
      from?.title ?? null,
      originalUrl
    )
    .run();
  ctx.waitUntil(
    captureSnapshot(env, {
      did: session.did,
      saveRkey: body.rkey,
      url: body.url,
      body: body.content,
      method: snapshotMethod(body, 'url'),
    })
  );

  // The same best-effort space mirror as the metadata path. See mirror.ts.
  ctx.waitUntil(mirrorSaveToSpace(env, session, body.rkey));

  return new Response(
    JSON.stringify({
      uri: recordUri,
      // As stored: the article's own address when the link was a tracking one.
      url: body.url,
      originalUrl,
      savedAt,
      // As stored, after cleanup, so the saving device shows what others will.
      description: body.description || null,
      domain: body.domain || null,
      savedFromUrl: from?.url ?? null,
      savedFromTitle: from?.title ?? null,
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}

/**
 * A backed save lands on the row its URL already has and gives it the new save's
 * rkey. Statements to run first, taking along what's kept by the old one: its
 * snapshots and their pictures, kept file, watch, and places in Shelf collections.
 */
function moveToRkey(
  env: Env,
  did: string,
  urlNormalized: string,
  rkey: string
): D1PreparedStatement[] {
  const old = `(SELECT rkey FROM saved_articles
                 WHERE user_did = ?1 AND url_normalized = ?2 AND rkey <> ?3)`;
  return [
    `UPDATE saved_snapshots SET save_rkey = ?3 WHERE user_did = ?1 AND save_rkey = ${old}`,
    `UPDATE saved_snapshot_images SET save_rkey = ?3 WHERE user_did = ?1 AND save_rkey = ${old}`,
    `UPDATE OR IGNORE saved_files SET rkey = ?3 WHERE user_did = ?1 AND rkey = ${old}`,
    `UPDATE OR IGNORE save_watches SET rkey = ?3 WHERE user_did = ?1 AND rkey = ${old}`,
    // Added and removed rather than updated, which library_changes' triggers see.
    `INSERT OR IGNORE INTO shelf_collection_items
       (user_did, collection_id, saved_rkey, position, added_at)
     SELECT user_did, collection_id, ?3, position, added_at FROM shelf_collection_items
      WHERE user_did = ?1 AND saved_rkey = ${old}`,
    `DELETE FROM shelf_collection_items WHERE user_did = ?1 AND saved_rkey = ${old}`,
  ].map((sql) => env.DB.prepare(sql).bind(did, urlNormalized, rkey));
}

/**
 * Tags, places and the rest, from the names a save stops going by (`gone`) to the one
 * the app looks for: its card's uri, or for its readings its guid first. The newest of
 * each wins, a removal included, but readings add up. Highlights go separately
 * (moveHighlights), being merged one by one. Not `archived`: saving a page again puts
 * it back in the Queue.
 */
function moveLabels(
  env: Env,
  did: string,
  gone: string[],
  to: { uri: string; itemGuid: string | null }
): D1PreparedStatement[] {
  if (gone.length === 0) return [];
  const names = JSON.stringify(gone);
  const now = Math.floor(Date.now() / 1000);
  const setAt = (row: string) => `COALESCE(${row}.client_updated_at, ${row}.updated_at * 1000)`;
  const columns = `(user_did, item_key, item_type, label, props, rkey, created_at, updated_at, client_updated_at)`;
  return [
    env.DB.prepare(
      `INSERT INTO item_labels_cache ${columns}
       SELECT user_did, ?3, item_type, label, props, rkey, created_at, ?4, ${setAt('l')}
         FROM item_labels_cache l
        WHERE user_did = ?1 AND item_key IN (SELECT value FROM json_each(?2))
          AND label NOT IN ('read', 'archived', 'highlights', 'readings') AND deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM item_labels_cache newer
             WHERE newer.user_did = ?1 AND newer.item_key IN (SELECT value FROM json_each(?2))
               AND newer.label = l.label AND ${setAt('newer')} > ${setAt('l')})
       ${LABEL_UPSERT_CONFLICT}`
    ).bind(did, names, to.uri, now),
    env.DB.prepare(
      `INSERT INTO item_labels_cache ${columns}
       SELECT user_did, ?3, item_type, label,
              (SELECT json_object('readings', json_group_array(json(r.value)))
                 FROM item_labels_cache o, json_each(o.props, '$.readings') r
                WHERE o.user_did = ?1 AND o.label = 'readings' AND o.deleted_at IS NULL
                  AND (o.item_key = ?3 OR o.item_key IN (SELECT value FROM json_each(?2)))),
              rkey, created_at, ?4, ${setAt('l')}
         FROM item_labels_cache l
        WHERE user_did = ?1 AND item_key IN (SELECT value FROM json_each(?2))
          AND label = 'readings' AND deleted_at IS NULL
        LIMIT 1
       ON CONFLICT(user_did, item_key, label) DO UPDATE SET
         props = excluded.props, updated_at = excluded.updated_at, deleted_at = NULL,
         client_updated_at = MAX(excluded.client_updated_at, COALESCE(client_updated_at, 0))`
    ).bind(did, names, to.itemGuid ?? to.uri, now),
    env.DB.prepare(
      `UPDATE item_labels_cache SET deleted_at = ?3, updated_at = ?3
        WHERE user_did = ?1 AND item_key IN (SELECT value FROM json_each(?2))
          AND label NOT IN ('read', 'archived', 'highlights') AND deleted_at IS NULL`
    ).bind(did, names, now),
  ];
}

/**
 * Backed save (Phase 3, "adopt"): project the save into the user's foreign
 * collection and record it in the two stores. No app.skyreader.feed.saved export —
 * membership in the collection IS the save. The enrichment row stays canonical for
 * reading work (content, word count); the membership row holds the foreign handles.
 *
 * Deliberately OUT of the atproto Spaces spike: backing already makes the save
 * portable (publicly, as a Semble/Margin collection member), so layering a private
 * space mirror on top is a product question — "which store is the save?" — not a
 * protocol one. A tester with backing on will therefore see an empty space; start
 * from an account with backing off. See docs/plans/SPACES_SAVES_SPIKE.md.
 */
async function handleBackedSave(
  env: Env,
  ctx: ExecutionContext,
  session: Session,
  body: CreateSavedBody,
  source: string,
  backing: Extract<SaveBacking, { provider: 'semble' | 'margin' }>,
  originalUrl: string | null
): Promise<Response> {
  const now = Date.now();
  const savedAt = new Date().toISOString();
  const url = body.url;
  const urlNormalized = normalizeArticleUrl(url)!; // guaranteed by the caller's guard
  const publishedAt = body.publishedAt || null;
  const contentType =
    source === 'feed' ? 'article' : source === 'url' ? urlSaveContentType(body) : source;
  // For a document save the member URL is the resolved blogs URL (already in body.url)
  // and the doc's recordUri (itemGuid) is the canonical atproto peer reference.
  const canonicalAtUri = source === 'document' ? body.itemGuid || undefined : undefined;
  const from = source === 'url' ? savedFrom(body) : null;

  // Idempotency: if this URL is already a member of the backing collection, the save
  // is a no-op on the foreign side. Reuse the existing handles instead of writing a
  // SECOND card/link — otherwise the conflict-update below would overwrite the row's
  // handles and orphan the first foreign record (untracked, undeletable on unsave).
  // The pre-save gate only catches a raw-url duplicate; a URL that differs raw but
  // normalizes the same reaches here, which is exactly the case this guards.
  const existingMember = await env.DB.prepare(
    `SELECT external_item_uri, external_link_uri FROM backed_collection_members
     WHERE user_did = ? AND external_collection = ? AND url_normalized = ?`
  )
    .bind(session.did, backing.collectionUri, urlNormalized)
    .first<{ external_item_uri: string; external_link_uri: string }>();

  // Create the foreign item + membership records (errors bubble to the 502 handler).
  const pds = createPDSClient(session);
  const handles = existingMember
    ? { itemUri: existingMember.external_item_uri, linkUri: existingMember.external_link_uri }
    : await createMember(pds, session.did, backing.provider, backing.collectionUri, {
        url,
        title: body.title,
        description: body.description,
        author: body.author,
        publishedAt: publishedAt || undefined,
        canonicalAtUri,
        doi: savedDoi(body),
      });

  const metadata = JSON.stringify({
    title: body.title,
    author: body.author,
    description: body.description,
    image: body.image,
    domain: body.domain,
    canonicalAtUri,
  });

  // A native save of this URL (record_uri set) may already be mirrored into the
  // space under its own rkey. The upsert below turns the row into a backed save,
  // which is never mirrored, and may re-key it — so retract that record now or it
  // would be stranded in the space with no row left to delete it.
  const prior = await env.DB.prepare(
    `SELECT rkey, record_uri, item_guid FROM saved_articles
     WHERE user_did = ? AND url_normalized = ?`
  )
    .bind(session.did, urlNormalized)
    .first<{ rkey: string; record_uri: string | null; item_guid: string | null }>();
  if (prior?.record_uri) {
    ctx.waitUntil(mirrorDeleteFromSpace(env, session, prior.rkey));
  }
  const itemGuid = body.itemGuid || canonicalAtUri || prior?.item_guid || null;
  // The names the row stops going by, which what the reader made of it may be filed under.
  // (Not a guid it's saved over from another feed: that's still the first feed's item.)
  const gone = prior
    ? [
        ...(prior.rkey === body.rkey ? [] : [prior.rkey, `saved:${prior.rkey}`]),
        ...(prior.record_uri ? [prior.record_uri] : []),
      ]
    : [];

  // Upsert enrichment (merge onto any stub a poll left) + membership, and clear any
  // tombstone for this URL (a re-save of something just unsaved). record_uri is NULL:
  // a backed save has no app.skyreader.feed.saved export — including a native row
  // this re-save converts, whose old URI would name an rkey the row no longer has.
  const moves = moveToRkey(env, session.did, urlNormalized, body.rkey);
  const statements = [
    ...moves,
    env.DB.prepare(
      `INSERT INTO saved_articles
         (user_did, rkey, record_uri, url, url_normalized, url_key, title, author, description, content,
          content_type, domain, image, word_count, published_at, saved_at, created_at, source, item_guid, doi,
          saved_from_url, saved_from_title, original_url)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_did, url_normalized) DO UPDATE SET
         rkey = excluded.rkey,
         record_uri = NULL,
         title = ${unlessEdited('title', 'COALESCE(excluded.title, title)')},
         author = ${unlessEdited('author', 'COALESCE(excluded.author, author)')},
         description = ${unlessEdited('description', 'COALESCE(excluded.description, description)')},
         content = COALESCE(excluded.content, content),
         -- The type describes the body: when the body above is the one already
         -- stored (this save brought no text, e.g. a failed PDF extraction), so
         -- is the type. A stub with no body yet takes this save's type.
         content_type = CASE WHEN excluded.content IS NULL AND content IS NOT NULL
           THEN content_type ELSE excluded.content_type END,
         domain = COALESCE(excluded.domain, domain),
         image = COALESCE(excluded.image, image),
         word_count = COALESCE(excluded.word_count, word_count),
         published_at = ${unlessEdited('published_at', 'COALESCE(excluded.published_at, published_at)')},
         source = excluded.source,
         item_guid = COALESCE(excluded.item_guid, item_guid),
         doi = COALESCE(excluded.doi, doi),
         -- Where it came from is where it was first saved from, as on the
         -- unbacked path (whose repeat save is a 409): a later save from another
         -- article doesn't move it out of the first one's trail. A row with no
         -- source yet (a poll's stub, an extension save) takes this save's.
         saved_from_title = CASE WHEN saved_from_url IS NULL
           THEN excluded.saved_from_title ELSE saved_from_title END,
         saved_from_url = COALESCE(saved_from_url, excluded.saved_from_url),
         original_url = COALESCE(original_url, excluded.original_url),
         -- A body landing on an existing row is an in-place edit the client's
         -- cached copy doesn't have (excluded.saved_at is this request's now).
         updated_at = CASE WHEN excluded.content IS NOT NULL THEN excluded.saved_at ELSE updated_at END,
         saved_at = excluded.saved_at
       RETURNING title, author, description, published_at, saved_from_url, saved_from_title`
    ).bind(
      session.did,
      body.rkey,
      url,
      urlNormalized,
      urlNormalized,
      body.title || null,
      body.author || null,
      body.description || null,
      body.content || null,
      contentType,
      body.domain || null,
      body.image || null,
      body.wordCount || null,
      publishedAt ? new Date(publishedAt).getTime() : null,
      now,
      now,
      source,
      itemGuid,
      savedDoi(body),
      from?.url ?? null,
      from?.title ?? null,
      originalUrl
    ),
    env.DB.prepare(
      `INSERT INTO backed_collection_members
         (user_did, external_collection, url_normalized, url, external_provider, external_item_uri, external_link_uri, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_did, external_collection, url_normalized) DO UPDATE SET
         url = excluded.url,
         external_item_uri = excluded.external_item_uri,
         external_link_uri = excluded.external_link_uri,
         metadata = excluded.metadata`
    ).bind(
      session.did,
      backing.collectionUri,
      urlNormalized,
      url,
      backing.provider,
      handles.itemUri,
      handles.linkUri,
      metadata
    ),
    env.DB.prepare(
      `DELETE FROM backed_unsave_tombstones
       WHERE user_did = ? AND external_collection = ? AND url_normalized = ?`
    ).bind(session.did, backing.collectionUri, urlNormalized),
    ...moveLabels(env, session.did, gone, { uri: handles.itemUri, itemGuid }),
  ];
  const batchResults = await moveHighlights(
    env,
    session.did,
    gone,
    itemGuid ?? handles.itemUri,
    statements
  );
  // A re-save onto a row the reader edited keeps their fields; answer with those.
  const kept =
    (batchResults[moves.length]?.results?.[0] as
      | (KeptMetadata & { saved_from_url: string | null; saved_from_title: string | null })
      | undefined) ?? null;
  // The upsert above sets the row's rkey to this save's, so the snapshot keys on it.
  ctx.waitUntil(
    captureSnapshot(env, {
      did: session.did,
      saveRkey: body.rkey,
      url,
      body: body.content,
      method: snapshotMethod(body, source),
    })
  );

  return new Response(
    JSON.stringify({
      rkey: body.rkey,
      uri: handles.itemUri,
      url,
      title: body.title || null,
      author: body.author || null,
      description: body.description || null,
      content: body.content || null,
      contentType,
      domain: body.domain || null,
      image: body.image || null,
      wordCount: body.wordCount || null,
      publishedAt,
      savedAt,
      source,
      itemGuid,
      originalUrl,
      // As stored: an earlier save's source wins over this one's.
      savedFromUrl: kept ? kept.saved_from_url : (from?.url ?? null),
      savedFromTitle: kept ? kept.saved_from_title : (from?.title ?? null),
      ...keptMetadata(kept),
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}

/** What an exportBatch call reports back (not the rkeys it handled: the client knows them). */
function batchReply({ exported, scanned, lastId, retryAfter }: ExportBatchResult) {
  return { exported, scanned, lastId, ...(retryAfter !== undefined ? { retryAfter } : {}) };
}

/**
 * POST /api/saved/backing — turn external-backed saves on or off (Phase 5).
 *
 * Body: { action: 'enable', provider: 'semble'|'margin', collectionUri?, exportExisting? }
 *     | { action: 'exportBatch', offset?, limit? }
 *     | { action: 'copyLibrary' | 'copyStatus' | 'pauseCopy' | 'resumeCopy' }
 *     | { action: 'disable' }
 *
 * Enable requires the provider's repo scopes (returns scope_upgrade_required so the
 * frontend can re-auth). Without `collectionUri` a default "Skyreader Queue"
 * collection is created. `exportExisting` projects the user's current native saves
 * into the collection (idempotent, all in one request).
 *
 * `exportBatch` exports one slice of the existing saves and reports `{ exported,
 * scanned, total }` — the frontend loops it (advancing `offset` by `scanned`) so a
 * large library uploads with a live progress bar instead of one silent blocking call.
 * `retryAfter` (seconds) means the batch stopped early to spare the reader's PDS
 * write budget; the frontend waits that long before the next call.
 */
export async function handleSetBacking(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: {
    action?:
      | 'enable'
      | 'disable'
      | 'exportBatch'
      | 'copyLibrary'
      | 'copyStatus'
      | 'pauseCopy'
      | 'resumeCopy';
    provider?: 'semble' | 'margin';
    collectionUri?: string;
    exportExisting?: boolean;
    offset?: number;
    /** exportBatch: page past this save id (the last call's `lastId`) instead of `offset`. */
    afterId?: number;
    limit?: number;
    /** exportBatch: just these saves (the ones an import added) instead of an offset slice. */
    rkeys?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    if (body.action === 'disable') {
      await disableBacking(env, session);
      // The saves it held are native now, and none of them is in the private
      // space yet: a new pass brings the whole Saved list in (an earlier pass
      // that finished saw none of them).
      // The unlink has landed either way, so a failure here is only logged.
      if (grantsScopes(session.grantedScopes, [SAVED_SPACE_SCOPE], session.did)) {
        try {
          await startSpacesBackfill(env, session.did, Date.now(), { restart: true });
        } catch (error) {
          log.warn('spaces.backfill_start_failed', { did: session.did, ...serializeError(error) });
        }
      }
      return new Response(JSON.stringify({ backing: { provider: 'skyreader' } }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (
      body.action === 'copyLibrary' ||
      body.action === 'copyStatus' ||
      body.action === 'pauseCopy' ||
      body.action === 'resumeCopy'
    ) {
      // The background copy of saves into the backing collection, at the pace
      // the reader's PDS allows: start it for the whole Library (or the rest of
      // it), pause or resume it, or report how it's getting on.
      const settings = await getUserSettings(env, session.did);
      if (settings.backing.provider === 'skyreader') {
        if (body.action === 'copyStatus') {
          return new Response(JSON.stringify({ copy: null, uncopied: 0 }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: 'Backing is not enabled' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (body.action === 'copyLibrary') {
        await queueBackingCopy(env, session.did, 'library', Date.now(), { resume: true });
      } else if (body.action === 'pauseCopy') {
        await pauseBackingCopy(env, session.did);
      } else if (body.action === 'resumeCopy') {
        await resumeBackingCopy(env, session.did);
      } else {
        // Opening Settings gives a copy that stopped (signed out, the PDS
        // refusing) another go.
        await resumeStalledBackingCopy(env, session.did);
      }
      const copy = await backingCopyStatus(env, session.did);
      // With no copy under way: how many saves aren't in the collection, for
      // "copy the rest".
      const uncopied = copy
        ? 0
        : await uncopiedSaves(env, session.did, settings.backing.collectionUri);
      return new Response(JSON.stringify({ copy, uncopied }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (body.action === 'exportBatch') {
      // Export one slice of the user's existing saves into their already-on backing
      // collection. The frontend drives this in a loop to render a progress bar.
      const settings = await getUserSettings(env, session.did);
      if (settings.backing.provider === 'skyreader') {
        return new Response(JSON.stringify({ error: 'Backing is not enabled' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const DEFAULT_LIMIT = 25;
      const MAX_LIMIT = 50;
      const limit = Math.min(Math.max(1, Math.floor(body.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
      const offset = Math.max(0, Math.floor(body.offset ?? 0));
      if (body.rkeys !== undefined) {
        const rkeys = body.rkeys;
        if (
          !Array.isArray(rkeys) ||
          rkeys.length > MAX_LIMIT ||
          !rkeys.every((r) => typeof r === 'string' && isValidRkey(r))
        ) {
          return new Response(JSON.stringify({ error: `rkeys: at most ${MAX_LIMIT} rkeys` }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const result = await exportNativeSaves(env, session, settings.backing, {
          rkeys: rkeys as string[],
        });
        return new Response(JSON.stringify({ ...batchReply(result), total: rkeys.length }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const total = await countExportableSaves(env, session.did);
      const result = await exportNativeSaves(env, session, settings.backing, {
        offset,
        afterId: Number.isFinite(body.afterId) ? body.afterId : undefined,
        limit,
      });
      return new Response(JSON.stringify({ ...batchReply(result), total }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (body.action === 'enable') {
      if (body.provider !== 'semble' && body.provider !== 'margin') {
        return new Response(JSON.stringify({ error: "provider must be 'semble' or 'margin'" }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // Backing writes records to the provider's collections — require those scopes.
      if (!hasIntegrationScopes(session, body.provider)) {
        return new Response(
          JSON.stringify({
            error: 'scope_upgrade_required',
            message: `Additional permissions are needed for ${body.provider}.`,
            integration: body.provider,
            feature: body.provider,
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.collectionUri && !body.collectionUri.startsWith('at://')) {
        return new Response(JSON.stringify({ error: 'collectionUri must be an at:// uri' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (body.collectionUri) {
        // A Shelf collection linked to it already syncs it by diff; backing would
        // replace its membership wholesale, and the two would fight.
        const linked = await env.DB.prepare(
          'SELECT 1 FROM shelf_collections WHERE user_did = ? AND link_uri = ?'
        )
          .bind(session.did, body.collectionUri)
          .first();
        if (linked) {
          return new Response(
            JSON.stringify({ error: 'A Shelf collection is linked to that collection' }),
            { status: 409, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }

      const result = await enableBacking(env, session, {
        provider: body.provider,
        collectionUri: body.collectionUri,
        exportExisting: body.exportExisting,
      });
      return new Response(JSON.stringify(result), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        error:
          "action must be 'enable', 'disable', 'exportBatch', 'copyLibrary', 'copyStatus', 'pauseCopy' or 'resumeCopy'",
      }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (error) {
    console.error('Failed to set backing:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Failed to set backing' }),
      { status: 502, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

// GET /api/saved — list user's saved items
export async function handleGetSaved(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    // When backing is on, the Saved list IS the foreign collection: serve the
    // last good membership ⋈ enrichment immediately and refresh the membership
    // snapshot in the background (the poll is auth-free and session-less, so it
    // is waitUntil-safe — the next open reads what it wrote). The poll used to
    // run inline and a large collection held the response for many seconds,
    // which also serialized the client's whole refresh behind it. Only an
    // account with no successful snapshot yet (enable-time poll failed or
    // hasn't landed) still pays for an inline poll — otherwise the list would
    // render an unverified empty snapshot.
    const settings = await getUserSettings(env, session.did);
    if (settings.backing.provider !== 'skyreader') {
      let verified = settings.lastSuccessfulBackingPoll != null;
      if (verified) {
        ctx.waitUntil(
          pollBackedMembership(env, session.did, settings.backing).catch((pollErr) => {
            console.error('Backed membership poll failed (serving last good snapshot):', pollErr);
          })
        );
      } else {
        try {
          // Forced past POLL_GATE_MS on purpose: the gate keys off
          // `last_backing_poll`, which a *failed* poll stamps too, so an ordinary
          // poll here would no-op for a minute after enable-time failed — and we'd
          // answer `full: true` with a snapshot that was never verified.
          const poll = await pollBackedMembership(env, session.did, settings.backing, {
            force: true,
          });
          verified = poll.complete;
        } catch (pollErr) {
          console.error('Backed membership poll failed (serving last good snapshot):', pollErr);
        }
      }
      // Metadata only — the body is the bulk of a saved item and the client
      // already caches it; it hydrates bodies for unseen rkeys via /api/saved/bodies.
      const articles = (await listBackedSaved(env, session.did, settings.backing)).map(
        ({ content: _content, ...rest }) => rest
      );

      // The snapshot is served whole on every refresh (membership can shrink, so
      // it can't page), which for a large collection is >1MB per poll — almost
      // always byte-identical to what the client already holds. The digest is
      // over the serialized articles themselves (not membership keys), so an
      // enrichment update (a title or description landing after extraction)
      // moves it too; the client echoes the digest of the last snapshot it kept
      // and an unchanged one costs a couple hundred bytes. Only a verified
      // snapshot may short-circuit: `unchanged` tells the client to keep its
      // cache, which is exactly the wholesale trust an unverified one hasn't earned.
      const serialized = JSON.stringify(articles);
      const digestBytes = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(serialized)
      );
      const digest = [...new Uint8Array(digestBytes)]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

      // Keep enrichment self-healing even when the metadata snapshot is
      // unchanged. In particular, a failed extraction leaves `content` NULL
      // without changing this digest; scheduling the retry after the early
      // return would strand that stub forever.
      ctx.waitUntil(
        extractMissingBackedContent(env, session.did).catch((err) => {
          console.error('Backed content extraction failed:', err);
        })
      );

      const sinceDigest = new URL(request.url).searchParams.get('since_digest');
      if (verified && sinceDigest && sinceDigest === digest) {
        return new Response(
          JSON.stringify({ articles: [], cursor: null, full: true, unchanged: true, digest }),
          { headers: { 'Content-Type': 'application/json' } }
        );
      }
      // Backing is a snapshot of foreign membership (items can be *removed*
      // elsewhere), so it can't be merged incrementally — `full: true` tells the
      // client to replace its cache wholesale. `cursor: null` → single page.
      // Only claim `full` once a snapshot has actually landed: a wholesale
      // replace from an unverified (possibly empty) membership table wipes the
      // user's Saved list. Unverified degrades to the merge path, which keeps
      // the client's cache and is a no-op when we have no rows to offer.
      return new Response(JSON.stringify({ articles, cursor: null, full: verified, digest }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Keyset pagination over (saved_at DESC, id DESC). The client refreshes
    // incrementally — it pages newest-first and stops once it reaches items it
    // already has — so a typical refresh pulls one small page instead of the
    // whole history (bodies included). New saves always sort ahead of cached
    // ones (saved_at is set at save time), making "stop at first cached rkey" safe.
    const DEFAULT_LIMIT = 50;
    const MAX_LIMIT = 200;
    const url = new URL(request.url);
    const limit = Math.min(
      Math.max(1, Math.floor(Number(url.searchParams.get('limit')) || DEFAULT_LIMIT)),
      MAX_LIMIT
    );

    // Cursor is "<saved_at>.<id>" of the last row of the previous page.
    let cursorSavedAt: number | null = null;
    let cursorId: number | null = null;
    const rawCursor = url.searchParams.get('cursor');
    if (rawCursor) {
      const [s, i] = rawCursor.split('.');
      const sv = Number(s);
      const iv = Number(i);
      if (Number.isFinite(sv) && Number.isFinite(iv)) {
        cursorSavedAt = sv;
        cursorId = iv;
      } else {
        return new Response(JSON.stringify({ error: 'Invalid cursor' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    const where =
      cursorSavedAt !== null
        ? `user_did = ? AND (saved_at < ? OR (saved_at = ? AND id < ?))`
        : `user_did = ?`;
    const bindings =
      cursorSavedAt !== null
        ? [session.did, cursorSavedAt, cursorSavedAt, cursorId, limit]
        : [session.did, limit];

    // `content` is deliberately excluded — it's the bulk of a row and the client
    // already has bodies cached. Fresh rkeys are hydrated via /api/saved/bodies.
    const result = await env.DB.prepare(
      `SELECT id, rkey, record_uri, url, title, author, description, content_type, domain, image,
              word_count, published_at, saved_at, created_at, source, item_guid, updated_at,
              saved_from_url, saved_from_title, doi, original_url, imported_from
       FROM saved_articles WHERE ${where} ORDER BY saved_at DESC, id DESC LIMIT ?`
    )
      .bind(...bindings)
      .all<SavedRow>();

    const articles = result.results.map(rowToListItem);

    // A full page means there may be more — hand back a cursor pointing past the
    // last row. A short page is the end of the list (cursor null).
    const last = result.results[result.results.length - 1];
    const cursor = result.results.length === limit && last ? `${last.saved_at}.${last.id}` : null;

    // Which saves there are, as a digest on the first page: a client holding a
    // different set has one deleted elsewhere, and asks GET /api/saved/rkeys
    // which are left. Never sent for a backed list, whose rows aren't its
    // membership.
    const rkeysDigest =
      cursorSavedAt === null ? await digestRkeys(await savedRkeys(env, session.did)) : undefined;

    return new Response(JSON.stringify({ articles, cursor, full: false, rkeysDigest }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to get saved items:', error);
    return new Response(JSON.stringify({ error: 'Failed to get saved items' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// Metadata-only list shape shared by GET /api/saved and GET /api/saved/updates.
// `updatedAt` lets the client tell a changed body from the one it cached.
function rowToListItem(row: Omit<SavedRow, 'content' | 'user_did'>) {
  return {
    rkey: row.rkey,
    uri: row.record_uri,
    url: row.url,
    title: row.title,
    author: row.author,
    description: row.description,
    contentType: row.content_type || 'webpage',
    domain: row.domain,
    image: row.image,
    wordCount: row.word_count,
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    savedAt: new Date(row.saved_at).toISOString(),
    source: row.source || 'url',
    itemGuid: row.item_guid,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    savedFromUrl: row.saved_from_url ?? null,
    savedFromTitle: row.saved_from_title ?? null,
    // The tracking link it was saved from, so that link still reads as saved.
    originalUrl: row.original_url ?? null,
    // Brought from another app, so not counted against the monthly saves.
    importedFrom: row.imported_from ?? null,
    // Tells a paper's versions apart (the frontend's utils/paperVersions.ts).
    doi: row.doi ?? null,
  };
}

// GET /api/saved/dois — the DOI each save declared, for saves that have one.
// A device that cached its saves before list rows carried `doi` never re-lists
// them (the refresh stops at the first cached rkey), so it fills them in once
// from this. A few hundred rows at most for anyone, a few dozen bytes each.
export async function handleGetSavedDois(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const result = await env.DB.prepare(
    'SELECT rkey, doi FROM saved_articles WHERE user_did = ? AND doi IS NOT NULL'
  )
    .bind(session.did)
    .all<{ rkey: string; doi: string }>();
  return new Response(JSON.stringify({ dois: result.results }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

async function savedRkeys(env: Env, did: string): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT rkey FROM saved_articles WHERE user_did = ?')
    .bind(did)
    .all<{ rkey: string }>();
  return results.map((r) => r.rkey);
}

/** SHA-256 of the sorted rkeys. The frontend's saves store computes the same. */
async function digestRkeys(rkeys: string[]): Promise<string> {
  const bytes = new TextEncoder().encode([...rkeys].sort().join(','));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// GET /api/saved/rkeys — every save's rkey. The list and its updates only carry
// rows that exist, so this is how a device finds which of its saves were deleted
// elsewhere. Asked for only when the list's `rkeysDigest` isn't the device's.
export async function handleGetSavedRkeys(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  if (request.method !== 'GET') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }
  return Response.json({ rkeys: await savedRkeys(env, session.did) });
}

/**
 * GET /api/saved/updates' `since`: a stamp, or `<stamp>:<id>` (the last row
 * delivered) where a full page ended inside a millisecond. A bare stamp means
 * after all of that millisecond; anything else means from the start.
 */
export function parseUpdatesCursor(raw: string | null): DeltaCursor {
  const m = /^(\d+)(?::(\d+))?$/.exec(raw ?? '');
  if (!m) return { updatedAt: 0, id: Number.MAX_SAFE_INTEGER };
  return { updatedAt: Number(m[1]), id: m[2] ? Number(m[2]) : Number.MAX_SAFE_INTEGER };
}

// GET /api/saved/updates?since=<ms> — saved items edited in place after `since`.
// The list refresh is incremental over saved_at and stops at the first cached
// rkey, so an older save whose content changed (an extension re-save upgrading
// a paywall stub, a background extraction filling an empty body) would never be
// re-sent. This returns just those rows (metadata only; the client re-hydrates
// their bodies via /api/saved/bodies), oldest change first, paged by `next`.
export async function handleGetSavedUpdates(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const LIMIT = 200;
  // `since` is a stamp, or `<stamp>:<id>` (the last row delivered) where a
  // full page ended inside a millisecond. Clients store `next` and send it back
  // as it came, so either form round-trips through older builds too.
  const from = parseUpdatesCursor(new URL(request.url).searchParams.get('since'));
  const since = from.updatedAt;

  try {
    // Writers stamp updated_at from their own clock before their UPDATE commits,
    // so an edit stamped just before this read can still be invisible to the
    // query below. Hand back a mark that trails the clock by a margin: the
    // client re-sees recent rows (harmless — it applies by updatedAt) instead of
    // skipping one forever.
    const asOf = Date.now() - UPDATES_SAFETY_MARGIN_MS;
    const result = await env.DB.prepare(
      `SELECT id, rkey, record_uri, url, title, author, description, content_type, domain, image,
              word_count, published_at, saved_at, created_at, source, item_guid, updated_at,
              saved_from_url, saved_from_title, doi, original_url, imported_from
       FROM saved_articles
       WHERE user_did = ? AND updated_at IS NOT NULL
         AND (updated_at > ? OR (updated_at = ? AND id > ?))
       ORDER BY updated_at ASC, id ASC LIMIT ?`
    )
      .bind(session.did, since, since, from.id, LIMIT)
      .all<SavedRow>();

    const rows = result.results;
    const last = rows[rows.length - 1];
    // A full page resumes after its last row, by (stamp, id): bulk writers stamp
    // many rows alike (nativeRecordUris and migration 0137 stamp a whole Saved
    // list with one second), and a bare stamp can't say where inside one to go
    // on. Resuming from just before the stamp re-sent the same page forever once
    // more than a page shared it. The cursor still never passes the margin: a
    // full page reaching into it ends the pull at `asOf`, and the next refresh
    // picks up from there once those rows have settled.
    const more = rows.length === LIMIT && last.updated_at! < asOf;
    const next: number | string = more ? `${last.updated_at}:${last.id}` : Math.max(since, asOf);
    // Checked as the client will send it back, since that's where #922 was.
    if (more) reportIfCursorStuck('saved-updates', from, parseUpdatesCursor(String(next)));

    return new Response(JSON.stringify({ articles: rows.map(rowToListItem), next, more }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to get saved updates:', error);
    return new Response(JSON.stringify({ error: 'Failed to get saved updates' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// GET /api/saved/status?url=<url> — is this exact URL already in the user's Saved
// list? A lightweight existence check for clients (the browser extension) that
// have no local cache to consult. Matches the pre-save dedup gate in
// handleCreateSaved: the stored URL, or the tracking link a save was resolved from.
export async function handleSavedStatus(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const url = new URL(request.url).searchParams.get('url');
  if (!url) {
    return new Response(JSON.stringify({ error: 'Missing url parameter' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const existing = await env.DB.prepare(
      `SELECT 1 FROM saved_articles
       WHERE user_did = ?1 AND (url = ?2 OR url = ?3 OR original_url = ?2 OR original_url = ?3)
       LIMIT 1`
    )
      .bind(session.did, url, unwrapLink(url))
      .first();
    return new Response(JSON.stringify({ saved: !!existing }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to check saved status:', error);
    return new Response(JSON.stringify({ error: 'Failed to check saved status' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// POST /api/saved/bodies — hydrate article bodies for a set of rkeys.
// GET /api/saved returns metadata only (the body is ~20-50× the rest of a row);
// the client asks for bodies only for items it hasn't cached yet, so a no-op
// refresh transfers almost nothing. Bodies come straight from saved_articles,
// which is where both native and external-backed content lives.
export async function handleGetSavedBodies(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: { rkeys?: unknown; extract?: unknown };
  try {
    body = (await request.json()) as { rkeys?: unknown; extract?: unknown };
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const MAX_RKEYS = 200;
  const rkeys = Array.isArray(body.rkeys)
    ? body.rkeys
        .filter((r): r is string => typeof r === 'string' && isValidRkey(r))
        .slice(0, MAX_RKEYS)
    : null;
  if (!rkeys) {
    return new Response(JSON.stringify({ error: 'Missing rkeys array' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // The reader opening one save asks for its text to be fetched if it was
  // imported without it (routes/saved-import.ts). Bulk hydration never does.
  if (body.extract === true && rkeys.length === 1) {
    const waiting = await env.DB.prepare(
      `SELECT 1 FROM saved_articles WHERE user_did = ? AND rkey = ?
          AND imported_from IS NOT NULL AND content IS NULL AND url != ''`
    )
      .bind(session.did, rkeys[0])
      .first();
    if (waiting && (await checkRateLimit(env, session.did, OPEN_EXTRACT_RATE_KEY)).allowed) {
      await extractImportedSaves(env, session.did, rkeys);
    }
  }

  const bodies: Record<string, string | null> = {};
  // D1 caps bound parameters per statement well below SQLite's 999, so a full
  // MAX_RKEYS request has to go out as several IN (...) queries.
  for (const chunk of chunkArray(rkeys, BODIES_SQL_PARAMS - 1)) {
    const placeholders = chunk.map(() => '?').join(',');
    const result = await env.DB.prepare(
      `SELECT rkey, content FROM saved_articles WHERE user_did = ? AND rkey IN (${placeholders})`
    )
      .bind(session.did, ...chunk)
      .all<{ rkey: string; content: string | null }>();
    for (const row of result.results) {
      bodies[row.rkey] = row.content;
    }
  }

  return new Response(JSON.stringify({ bodies }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

// PATCH /api/saved/:rkey — update mutable fields on a saved item:
//  - wordCount: the precomputed word count, used by the frontend to backfill old
//    saves stored without one (so the read time stops falling back to the short
//    description and showing a misleading "1 min").
//  - title / author / description / publishedAt: the reader's own edit of the
//    save's metadata (services/saved-metadata.ts), kept over later extractions.
// D1-only, like saves themselves. A save backed by Semble or Margin keeps the
// foreign card's metadata as it was: the edit is the reader's, in Skyreader.
export async function handleUpdateSaved(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'PATCH') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const url = new URL(request.url);
  const rkey = url.pathname.split('/').pop();
  if (!rkey || !isValidRkey(rkey)) {
    return invalidRkeyResponse();
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const sets: string[] = [];
  const binds: unknown[] = [];

  if ('wordCount' in body) {
    const wordCount = body.wordCount;
    if (typeof wordCount !== 'number' || !Number.isFinite(wordCount) || wordCount < 0) {
      return new Response(JSON.stringify({ error: 'Missing or invalid wordCount' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    sets.push('word_count = ?');
    binds.push(Math.round(wordCount));
  }

  const parsedEdit = parseMetadataEdit(body);
  if ('error' in parsedEdit) {
    return new Response(JSON.stringify({ error: parsedEdit.error }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const edited = Object.keys(parsedEdit.edit) as EditableColumn[];

  if (sets.length === 0 && edited.length === 0) {
    return new Response(JSON.stringify({ error: 'Nothing to update' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    // A reader's edit is a change other devices (and the search index) have to
    // pick up, so it stamps updated_at; the word-count backfill alone doesn't.
    let updatedAt: number | null = null;
    if (edited.length > 0) {
      for (const column of edited) {
        sets.push(`${column} = ?`);
        binds.push(parsedEdit.edit[column]);
      }
      updatedAt = Date.now();
      sets.push(`edited_fields = ${addEditedFields(edited)}`, 'updated_at = ?');
      binds.push(updatedAt);
    }

    const result = await env.DB.prepare(
      `UPDATE saved_articles SET ${sets.join(', ')} WHERE user_did = ? AND rkey = ?`
    )
      .bind(...binds, session.did, rkey)
      .run();
    if (!result.meta.changes) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        success: true,
        ...(updatedAt ? { updatedAt: new Date(updatedAt).toISOString() } : {}),
      }),
      { headers: { 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Failed to update saved item:', error);
    return new Response(JSON.stringify({ error: 'Failed to update saved item' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * Delete saves to the trash, where the reader can put them back
 * (services/saved-trash.ts), and out of their Shelf collections.
 */
async function deleteToTrash(
  env: Env,
  session: Session,
  ctx: ExecutionContext,
  rkeys: string[]
): Promise<void> {
  // Read first: the trash takes their places.
  const linked = await linkedCollectionsHolding(env, session.did, rkeys);
  await trashSaves(env, session.did, rkeys);
  if (linked.length > 0) await linkedChanged(env, session, ctx, linked);
}

// DELETE /api/saved/:rkey — delete a saved item
export async function handleDeleteSaved(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'DELETE') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const url = new URL(request.url);
  const rkey = url.pathname.split('/').pop();
  if (!rkey || !isValidRkey(rkey)) {
    return invalidRkeyResponse();
  }

  try {
    // Get the record info before deleting
    const row = await env.DB.prepare(
      'SELECT record_uri, item_guid, url_normalized FROM saved_articles WHERE user_did = ? AND rkey = ?'
    )
      .bind(session.did, rkey)
      .first<{
        record_uri: string | null;
        item_guid: string | null;
        url_normalized: string | null;
      }>();

    if (!row) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const settings = await getUserSettings(env, session.did);
    if (settings.backing.provider === 'skyreader') {
      await deleteToTrash(env, session, ctx, [rkey]);
    } else {
      await env.DB.prepare('DELETE FROM saved_articles WHERE user_did = ? AND rkey = ?')
        .bind(session.did, rkey)
        .run();
      // An uploaded PDF's original goes with it, and so do its snapshots.
      await deleteSavedFile(env, session.did, rkey);
      await deleteSnapshots(env, session.did, [rkey]);
      await removeSavedFromCollections(env, session.did, [rkey], { session, ctx });
    }

    // Spike: retract the mirrored space record. Flag-gated, best-effort.
    ctx.waitUntil(mirrorDeleteFromSpace(env, session, rkey));

    if (settings.backing.provider !== 'skyreader' && row.url_normalized) {
      // Backed: remove the membership from the foreign collection (+ tombstone).
      // Native saves live only in D1, so deleting the row above is the whole job.
      await backedUnsave(env, session, settings.backing, row.url_normalized, ctx);
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to delete saved item:', error);
    return new Response(JSON.stringify({ error: 'Failed to delete saved item' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// DELETE /api/saved/by-guid/:guid — delete a saved item by item_guid
export async function handleDeleteSavedByGuid(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'DELETE') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const url = new URL(request.url);
  const pathParts = url.pathname.split('/');
  const guid = decodeURIComponent(pathParts[pathParts.length - 1]);

  if (!guid) {
    return new Response(JSON.stringify({ error: 'Missing guid' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    // item_guid isn't unique per user, so the DELETE below can remove several
    // saves. Read them all in one query: the first is the guard row, and every
    // rkey is needed so each one's snapshots (and, spike, its mirrored space
    // record) go with it.
    const { results: rows } = await env.DB.prepare(
      'SELECT rkey, record_uri, item_guid, url_normalized FROM saved_articles WHERE user_did = ? AND item_guid = ?'
    )
      .bind(session.did, guid)
      .all<{
        rkey: string;
        record_uri: string | null;
        item_guid: string | null;
        url_normalized: string | null;
      }>();
    const row = rows[0];

    if (!row) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const rkeys = rows.map((r) => r.rkey);
    const settings = await getUserSettings(env, session.did);
    if (settings.backing.provider === 'skyreader') {
      await deleteToTrash(env, session, ctx, rkeys);
    } else {
      await env.DB.prepare('DELETE FROM saved_articles WHERE user_did = ? AND item_guid = ?')
        .bind(session.did, guid)
        .run();
      await deleteSnapshots(env, session.did, rkeys);
      await removeSavedFromCollections(env, session.did, rkeys, { session, ctx });
    }

    // Spike: retract the mirrored space records (keyed by the rows' rkeys, which
    // are the space records' rkeys too) in one task. Flag-gated, best-effort.
    ctx.waitUntil(mirrorDeleteFromSpace(env, session, rkeys));

    if (settings.backing.provider !== 'skyreader' && row.url_normalized) {
      // Backed: remove the membership from the foreign collection (+ tombstone).
      // Native saves live only in D1, so deleting the row above is the whole job.
      await backedUnsave(env, session, settings.backing, row.url_normalized, ctx);
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Failed to delete saved item by guid:', error);
    return new Response(JSON.stringify({ error: 'Failed to delete saved item' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/** Most saves one bulk delete takes (the Library sends a big selection in chunks). */
export const MAX_BULK_DELETE = 500;
/** Most a bulk delete takes out of the private space itself. */
const MAX_MIRRORED_DELETES = 50;

// POST /api/saved/delete {rkeys} — the Library's bulk delete. Every listed save
// leaves D1 in this request, along with its places in Shelf collections and, in a
// backed Library, its membership (tombstoned, as a single unsave is), so it's gone
// from every device at once. It goes to the trash (services/saved-trash.ts). In a
// backed Library it goes for good: its kept original's row too, so its space is
// free at once, and what's too slow for thousands (the files' bytes, snapshots,
// the foreign membership records) in the jobs queue (services/jobs.ts).
// Idempotent: a save that's already gone is skipped, so a retried request is safe.
export async function handleDeleteSavedMany(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }
  const session = await getSessionFromRequest(request, env);
  if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { rkeys?: unknown } | null;
  const raw = body?.rkeys;
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > MAX_BULK_DELETE ||
    raw.some((r) => typeof r !== 'string' || !isValidRkey(r))
  ) {
    return Response.json(
      { error: `rkeys must be an array of up to ${MAX_BULK_DELETE} valid rkeys` },
      { status: 400 }
    );
  }
  const did = session.did;

  try {
    const rows = await env.DB.prepare(
      `SELECT rkey, url_normalized FROM saved_articles
        WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))`
    )
      .bind(did, JSON.stringify([...new Set(raw as string[])]))
      .all<{ rkey: string; url_normalized: string | null }>();
    const found = rows.results ?? [];
    if (found.length === 0) return Response.json({ deleted: 0 });
    const rkeys = found.map((r) => r.rkey);
    const rkeyList = JSON.stringify(rkeys);

    // A backed Library's members for these saves, read before they're removed.
    const settings = await getUserSettings(env, did);
    if (settings.backing.provider === 'skyreader') {
      await deleteToTrash(env, session, ctx, rkeys);
      // Out of the private space now, as a single delete is. A big selection is
      // left to that space's next pass, one PDS write a save being too many here.
      if (rkeys.length <= MAX_MIRRORED_DELETES) {
        ctx.waitUntil(mirrorDeleteFromSpace(env, session, rkeys));
      }
      return Response.json({ deleted: rkeys.length });
    }
    const backing = settings.backing;
    const urls = [...new Set(found.flatMap((r) => (r.url_normalized ? [r.url_normalized] : [])))];
    const members =
      urls.length > 0
        ? ((
            await env.DB.prepare(
              `SELECT url_normalized, external_link_uri FROM backed_collection_members
                WHERE user_did = ? AND external_collection = ?
                  AND url_normalized IN (SELECT value FROM json_each(?))`
            )
              .bind(did, backing.collectionUri, JSON.stringify(urls))
              .all<{ url_normalized: string; external_link_uri: string }>()
          ).results ?? [])
        : [];
    const memberUrls = JSON.stringify(members.map((m) => m.url_normalized));
    const linkedIds = await linkedCollectionsHolding(env, did, rkeys);
    // Their kept originals. The rows go now, so the space is the reader's again
    // at once; the bytes go in the job.
    const files = (
      (
        await env.DB.prepare(
          `SELECT rkey, ${STORED_FILE_COLUMNS} FROM saved_files
            WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))`
        )
          .bind(did, rkeyList)
          .all<StoredFileColumns & { rkey: string }>()
      ).results ?? []
    ).map((row) => ({ rkey: row.rkey, ref: storedFileRef(row) }));

    // Queued before anything is deleted, delayed past this request: if the
    // queue can't take them, nothing has changed and the caller retries. A job
    // that runs anyway (the delete below failed) finds its saves still there and
    // leaves them be.
    const fileFor = new Map(files.map((f) => [f.rkey, f.ref]));
    const jobs: Job[] = chunkArray(rkeys, JOB_CHUNK).map((chunk) => ({
      type: 'saved.cleanup',
      did,
      rkeys: chunk,
      files: chunk.flatMap((r) => {
        const ref = fileFor.get(r);
        return ref ? [{ rkey: r, ref }] : [];
      }),
    }));
    for (const chunk of chunkArray(members, JOB_CHUNK)) {
      jobs.push({
        type: 'backing.removeMembers',
        did,
        provider: backing.provider,
        collectionUri: backing.collectionUri,
        members: chunk.map((m) => ({
          linkUri: m.external_link_uri,
          urlNormalized: m.url_normalized,
        })),
      });
    }
    try {
      await enqueueJobs(env, jobs, { delaySeconds: JOB_DELAY_SECONDS });
    } catch (error) {
      log.error('saved_bulk_delete_enqueue_failed', serializeError(error));
      reportError(error, { tags: { op: 'saved_bulk_delete_enqueue' } });
      return Response.json({ error: 'Try again shortly' }, { status: 503 });
    }

    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM saved_articles
          WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))`
      ).bind(did, rkeyList),
      env.DB.prepare(
        `DELETE FROM shelf_collection_items
          WHERE user_did = ? AND saved_rkey IN (SELECT value FROM json_each(?))`
      ).bind(did, rkeyList),
      env.DB.prepare(
        `DELETE FROM saved_files
          WHERE user_did = ? AND rkey IN (SELECT value FROM json_each(?))`
      ).bind(did, rkeyList),
      ...(members.length > 0
        ? [
            env.DB.prepare(
              `DELETE FROM backed_collection_members
                WHERE user_did = ? AND external_collection = ?
                  AND url_normalized IN (SELECT value FROM json_each(?))`
            ).bind(did, backing.collectionUri, memberUrls),
            // The resurrection guard backedUnsave writes, so a snapshot taken
            // before the foreign deletes land can't bring these back, held for
            // as long as the job may still be retrying (see TOMBSTONE_HOLD_MS).
            env.DB.prepare(
              `INSERT INTO backed_unsave_tombstones (user_did, external_collection, url_normalized, created_at)
               SELECT ?, ?, value, ? FROM json_each(?) WHERE true
               ON CONFLICT(user_did, external_collection, url_normalized) DO UPDATE SET created_at = excluded.created_at`
            ).bind(did, backing.collectionUri, tombstoneStamp(), memberUrls),
          ]
        : []),
    ]);
    if (linkedIds.length > 0) await linkedChanged(env, session, ctx, linkedIds);

    return Response.json({ deleted: rkeys.length });
  } catch (error) {
    console.error('Failed to delete saved items:', error);
    return Response.json({ error: 'Failed to delete saved items' }, { status: 500 });
  }
}

// GET /api/saved/:rkey/snapshots — the captures of a save's body, oldest first:
// when, from where, how, and the body's hash. The bodies themselves stay in R2.
export async function handleGetSavedSnapshots(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);

  const rkey = new URL(request.url).pathname.split('/')[3];
  if (!rkey || !isValidRkey(rkey)) return invalidRkeyResponse();
  const save = await env.DB.prepare(
    'SELECT 1 AS x FROM saved_articles WHERE user_did = ? AND rkey = ?'
  )
    .bind(session.did, rkey)
    .first();
  if (!save) return json({ error: 'Not found' }, 404);

  const rows = await listSnapshots(env, session.did, rkey);
  return json({
    snapshots: rows.map((row) => ({
      rkey: row.rkey,
      capturedAt: new Date(row.captured_at).toISOString(),
      url: row.url,
      contentType: row.content_type,
      sha256: row.sha256,
      size: row.size,
      method: row.method,
    })),
  });
}

// GET /api/saved/:rkey/snapshot-image?url=… — the copy of a picture a save's
// snapshot kept, by the address its body gives (services/archive/snapshot-images.ts).
// The reader asks when the site's own picture fails to load. Owner-only, and
// sandboxed like a book's pictures.
export async function handleGetSnapshotImage(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  const notFound = () =>
    new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  if (request.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const url = new URL(request.url);
  const rkey = url.pathname.split('/')[3];
  if (!rkey || !isValidRkey(rkey)) return invalidRkeyResponse();
  const imageUrl = snapshotImageUrl(url.searchParams.get('url') ?? '', '');
  if (!imageUrl) return notFound();

  const image = await findSnapshotImage(env, session.did, rkey, imageUrl);
  const object = image ? await storeFor(env, image.ref)?.get(image.ref) : null;
  if (!image || !object) return notFound();
  return new Response(object.body, {
    headers: {
      'Content-Type': image.contentType,
      'Content-Length': String(object.size),
      // A kept picture never changes; a later capture with other bytes is a new row.
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
