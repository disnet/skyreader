import type { Env, Session } from '../types';
import { observePds } from './pds-census';
import {
  importPrivateKey,
  createDPoPProof,
  getPdsFromDid,
  invalidatePdsCache,
  updateSessionPdsUrl,
} from './oauth';

/**
 * Response type for listRecords API
 */
export interface ListRecordsResponse<T = unknown> {
  records: Array<{
    uri: string;
    cid: string;
    value: T;
  }>;
  cursor?: string;
}

/**
 * Response type for putRecord API
 */
export interface PutRecordResponse {
  uri: string;
  cid: string;
}

/**
 * A lex-JSON blob reference, as `com.atproto.repo.uploadBlob` returns it and as
 * a record embeds it.
 */
export interface BlobRef {
  $type: 'blob';
  ref: { $link: string };
  mimeType: string;
  size: number;
}

/**
 * A request body that is NOT JSON. `uploadBlob` is the one XRPC call that wants
 * the file's own bytes under the file's own content type, so it rides the same
 * DPoP/nonce/migration path as everything else rather than growing a second one.
 */
interface RawBody {
  rawBytes: ArrayBuffer;
  contentType: string;
}

function isRawBody(body: unknown): body is RawBody {
  return typeof body === 'object' && body !== null && 'rawBytes' in body && 'contentType' in body;
}

/**
 * Write operation for applyWrites
 */
export type WriteOp =
  | {
      $type: 'com.atproto.repo.applyWrites#create';
      collection: string;
      rkey: string;
      value: unknown;
    }
  | {
      $type: 'com.atproto.repo.applyWrites#update';
      collection: string;
      rkey: string;
      value: unknown;
    }
  | {
      $type: 'com.atproto.repo.applyWrites#delete';
      collection: string;
      rkey: string;
    };

/**
 * Response type for applyWrites API
 */
export interface ApplyWritesResponse {
  commit: {
    cid: string;
    rev: string;
  };
  results: Array<{
    uri: string;
    cid: string;
  }>;
}

/**
 * Error returned by PDS API
 */
export interface PDSError {
  error: string;
  message?: string;
}

/**
 * Parse a session's stored DPoP key, returning null when it isn't a usable
 * private JWK. Sessions can carry a placeholder (the E2E seed writes `{}`) or a
 * corrupted row, and neither can ever sign a DPoP proof.
 */
function parseDpopKey(stored: string | undefined): JsonWebKey | null {
  if (!stored) return null;
  try {
    const jwk = JSON.parse(stored) as JsonWebKey;
    return jwk && typeof jwk === 'object' && jwk.kty === 'EC' && typeof jwk.d === 'string'
      ? jwk
      : null;
  } catch {
    return null;
  }
}

/**
 * Result of a PDS operation
 */
export type PDSResult<T> =
  | { success: true; data: T; truncated?: boolean }
  // `needsReauth` is set when the PDS host was re-resolved after a migration but
  // the existing OAuth tokens were still rejected — the user must re-authenticate
  // against the new PDS's auth server. Callers should surface this, not retry.
  // `status` and `code` (the XRPC `error` name) are set when the PDS answered
  // with an HTTP error, so a caller can tell a scope denial from an outage.
  | {
      success: false;
      error: string;
      retryable: boolean;
      needsReauth?: boolean;
      status?: number;
      code?: string;
    };

/** The record writes a PDS charges to its write budget (not blob uploads). */
const RECORD_WRITES = /^com\.atproto\.repo\.(createRecord|putRecord|deleteRecord|applyWrites)$/;

/**
 * Whether a failed PDS call means "no such record". Judge by the XRPC error name,
 * which the lexicon fixes; the message is each PDS's own words (the reference
 * PDS's "Could not locate record" is kept for a PDS that sends no name).
 */
export function isRecordNotFound(result: { error: string; code?: string }): boolean {
  return result.code === 'RecordNotFound' || /could not locate record/i.test(result.error);
}

/**
 * The write budget a PDS last reported. Bluesky's PDS sends RateLimit-Limit /
 * -Remaining / -Reset (reset as epoch seconds) on writes, for whichever of its
 * windows (hourly, daily) is closest to running out. Points, not requests: a
 * record create costs 3.
 */
export interface PdsRateLimit {
  limit: number;
  remaining: number;
  /** epoch ms */
  resetAt: number;
}

/**
 * Read the RateLimit-* headers, or a bare 429's Retry-After. Null when neither
 * is there, and for a window shorter than an hour: that is the PDS's per-IP
 * limit, which counts every user behind our shared egress, not this reader's
 * budget (it still counts when it refuses a write).
 */
export function readRateLimit(
  headers: Headers,
  status: number,
  now = Date.now()
): PdsRateLimit | null {
  const limit = Number(headers.get('ratelimit-limit'));
  const remaining = Number(headers.get('ratelimit-remaining'));
  const reset = Number(headers.get('ratelimit-reset'));
  const windowSeconds = Number(/w=(\d+)/.exec(headers.get('ratelimit-policy') ?? '')?.[1]);
  const after = Number(headers.get('retry-after'));
  const retryAt = (fallbackSeconds: number) => now + (after > 0 ? after : fallbackSeconds) * 1000;
  if (headers.has('ratelimit-remaining') && Number.isFinite(remaining) && reset > 0) {
    if (status !== 429 && windowSeconds > 0 && windowSeconds < 3600) return null;
    // The draft standard says delta seconds; the atproto PDS sends epoch seconds.
    const resetAt = reset > 1e9 ? reset * 1000 : now + reset * 1000;
    if (status !== 429) return { limit: Number.isFinite(limit) ? limit : 0, remaining, resetAt };
    // A refusal always pauses: the reset is floored to whole seconds and may
    // already have passed by our clock.
    return { limit: 0, remaining: 0, resetAt: Math.max(resetAt, retryAt(1)) };
  }
  if (status === 429) return { limit: 0, remaining: 0, resetAt: retryAt(60) };
  return null;
}

/**
 * Optional context that lets a PDSClient self-heal a stale PDS endpoint.
 * When present, a request that fails because the cached host moved (PDS
 * migration) re-resolves the host from the DID document, persists it back to
 * the session, and retries once.
 */
export interface PDSRecoveryContext {
  env: Env;
  sessionId: string;
}

interface RequestOptions {
  /**
   * Service-proxy target (`<did>#<service id>`). The PDS forwards the call to
   * that service with a service-auth token, so an appview method like
   * getTimeline can be read on the user's behalf. Needs a matching `rpc:` scope.
   */
  proxy?: string;
  /**
   * Accept a 2xx with an empty body as success (`{}`), rather than failing the
   * JSON parse. Void XRPC procedures may answer that way; the typed helpers
   * don't need it, so it's opt-in.
   */
  allowEmptyBody?: boolean;
}

/** The Bluesky appview, as a service-proxy target. */
export const BSKY_APPVIEW_PROXY = 'did:web:api.bsky.app#bsky_appview';

/**
 * Client for interacting with the user's Personal Data Server (PDS)
 * Uses DPoP for authenticated requests
 */
export class PDSClient {
  private session: Session;
  private dpopNonce: string | null = null;
  private readonly recovery?: PDSRecoveryContext;
  // One-shot guard: only attempt endpoint re-resolution once per client, so a
  // genuinely broken host (or a transient blip misread as a migration) can't
  // spin into a re-resolve loop.
  private recoveryAttempted = false;
  private lastRateLimit: PdsRateLimit | null = null;

  constructor(session: Session, recovery?: PDSRecoveryContext) {
    this.session = session;
    this.recovery = recovery;
  }

  /** The scopes this client's session was granted, to choose what it may write. */
  get grantedScopes(): string | undefined {
    return this.session.grantedScopes;
  }

  /** The DID whose repo this client writes. */
  get did(): string {
    return this.session.did;
  }

  /** The write budget from this client's latest response that reported one. */
  get rateLimit(): PdsRateLimit | null {
    return this.lastRateLimit;
  }

  /**
   * Make an authenticated request to the PDS, with one-shot recovery from a
   * stale PDS endpoint (e.g. after the user migrated their PDS). If the first
   * attempt fails in a way that looks like the host moved and a recovery
   * context is available, re-resolve the host from the DID document, persist
   * it, and retry once.
   */
  private async request<T>(
    method: string,
    endpoint: string,
    body?: unknown,
    opts: RequestOptions = {}
  ): Promise<PDSResult<T>> {
    const first = await this.attemptRequest<T>(method, endpoint, body, opts);
    if (!first.staleEndpoint || !this.recovery || this.recoveryAttempted) {
      return first.result;
    }

    this.recoveryAttempted = true;
    const moved = await this.recoverEndpoint();
    if (!moved) {
      // Host didn't actually change (or re-resolution failed) — the original
      // failure stands; don't mask it.
      return first.result;
    }

    const second = await this.attemptRequest<T>(method, endpoint, body, opts);
    if (second.staleEndpoint && !second.result.success) {
      // New host resolved but auth still rejected: the tokens were minted by
      // the old PDS's auth server and don't carry over. Signal re-auth.
      console.warn(
        `[PDSClient] Auth still rejected after migrating to ${this.session.pdsUrl}; re-auth required`
      );
      return { ...second.result, needsReauth: true };
    }
    return second.result;
  }

  /**
   * Re-resolve this session's PDS host from the DID document, bypassing the
   * cache. If the host genuinely moved, persist it to the session and reset
   * per-host DPoP state so the retry binds proofs to the new host. Returns true
   * only when the host changed (a real migration).
   */
  private async recoverEndpoint(): Promise<boolean> {
    if (!this.recovery) return false;
    const { env, sessionId } = this.recovery;
    const did = this.session.did;
    const oldUrl = this.session.pdsUrl;

    try {
      await invalidatePdsCache(did, env);
      const { pdsUrl } = await getPdsFromDid(did, env);

      if (pdsUrl === oldUrl) {
        // Same host — the failure wasn't a migration (transient error, expired
        // token, etc.). Nothing to recover.
        console.warn(
          `[PDSClient] Re-resolved PDS for ${did} unchanged (${pdsUrl}); not a migration`
        );
        return false;
      }

      console.warn(`[PDSClient] PDS host moved for ${did}: ${oldUrl} -> ${pdsUrl}; persisting`);
      await updateSessionPdsUrl(env, sessionId, pdsUrl);
      this.session = { ...this.session, pdsUrl };
      // DPoP nonces are issued per-host; a nonce from the old host is invalid
      // against the new one.
      this.dpopNonce = null;
      return true;
    } catch (err) {
      console.error(`[PDSClient] Endpoint recovery failed for ${did}:`, err);
      return false;
    }
  }

  /**
   * Perform a single authenticated PDS request (including the in-band
   * use_dpop_nonce retry). Reports whether the failure looks like a stale
   * endpoint so the caller can decide whether to re-resolve + retry.
   */
  private async attemptRequest<T>(
    method: string,
    endpoint: string,
    body?: unknown,
    opts: RequestOptions = {}
  ): Promise<{ result: PDSResult<T>; staleEndpoint: boolean }> {
    // A session whose stored DPoP key isn't a usable private JWK can't sign
    // anything, so there is no request to attempt. Fail closed on one line
    // rather than letting WebCrypto throw a stack per call: nothing about it is
    // actionable, and the E2E harness seeds exactly this kind of session (a
    // placeholder key) so tests never reach a real PDS.
    const privateKeyJwk = parseDpopKey(this.session.dpopPrivateKey);
    if (!privateKeyJwk) {
      console.warn(`[PDSClient] ${method} ${endpoint}: session has no usable DPoP key`);
      return {
        result: { success: false, error: 'Session has no usable DPoP key', retryable: false },
        staleEndpoint: false,
      };
    }

    const url = `${this.session.pdsUrl}/xrpc/${endpoint}`;
    console.log(`[PDSClient] ${method} ${url}`);

    try {
      const privateKey = await importPrivateKey(privateKeyJwk);
      const publicKeyJwk = { ...privateKeyJwk };
      delete (publicKeyJwk as Record<string, unknown>).d;

      // Create DPoP proof with access token hash (ath)
      let dpopProof = await createDPoPProof(
        privateKey,
        publicKeyJwk,
        method,
        url,
        this.dpopNonce || undefined,
        this.session.accessToken
      );

      const headers: Record<string, string> = {
        Authorization: `DPoP ${this.session.accessToken}`,
        DPoP: dpopProof,
      };
      if (opts.proxy) {
        headers['atproto-proxy'] = opts.proxy;
      }

      const raw = isRawBody(body) ? body : null;
      if (body) {
        headers['Content-Type'] = raw ? raw.contentType : 'application/json';
      }
      const payload = body ? (raw ? raw.rawBytes : JSON.stringify(body)) : undefined;

      let response = await fetch(url, {
        method,
        headers,
        body: payload,
      });

      // Handle DPoP nonce requirement
      // Track error text/data to avoid reading response body twice
      let errorText: string | null = null;
      let errorData: PDSError | null = null;

      if (!response.ok) {
        errorText = await response.text();
        try {
          errorData = JSON.parse(errorText) as PDSError;
        } catch {
          // Not JSON
        }

        const newNonce = response.headers.get('DPoP-Nonce');

        // The reference PDS says so in the body too; RFC 9449 §9 only requires
        // the WWW-Authenticate header, so a PDS may say it there alone.
        const wantsNonce =
          errorData?.error === 'use_dpop_nonce' ||
          /\berror\s*=\s*"?use_dpop_nonce\b/i.test(response.headers.get('WWW-Authenticate') ?? '');

        if (wantsNonce && newNonce) {
          observePds(this.session.pdsUrl, {
            nonce: errorData?.error === 'use_dpop_nonce' ? 'body' : 'header-only',
          });
          // Store nonce for future requests and retry
          this.dpopNonce = newNonce;
          // Reset - we'll get fresh error from retry if needed
          errorText = null;
          errorData = null;

          dpopProof = await createDPoPProof(
            privateKey,
            publicKeyJwk,
            method,
            url,
            newNonce,
            this.session.accessToken
          );

          response = await fetch(url, {
            method,
            headers: {
              ...headers,
              DPoP: dpopProof,
            },
            body: payload,
          });
        }
      }

      this.lastRateLimit = readRateLimit(response.headers, response.status) ?? this.lastRateLimit;
      if (RECORD_WRITES.test(endpoint)) {
        observePds(this.session.pdsUrl, {
          writeOk: response.ok,
          writeRefused: response.status === 429,
          rateLimitHeaders: response.headers.has('RateLimit-Remaining'),
          retryAfter: response.headers.has('Retry-After'),
          server: response.headers.get('Server'),
        });
      }

      // Store any new nonce for future requests
      const responseNonce = response.headers.get('DPoP-Nonce');
      if (responseNonce) {
        this.dpopNonce = responseNonce;
      }

      if (!response.ok) {
        // Only read body if we haven't already (retry case or fresh error)
        if (errorText === null) {
          errorText = await response.text();
          try {
            errorData = JSON.parse(errorText) as PDSError;
          } catch {
            // Not JSON
          }
        }

        let errorMessage = `HTTP ${response.status}`;
        if (errorData) {
          errorMessage = errorData.message || errorData.error || errorMessage;
        } else if (errorText) {
          errorMessage = errorText.substring(0, 100);
        }

        // Determine if error is retryable
        const retryable = response.status === 429 || response.status >= 500;

        // A missing record is a normal lookup outcome (e.g. probing whether the
        // linkblog publication exists yet before lazily creating it), not a
        // failure — log it quietly so it doesn't surface as a scary error.
        const isNotFound = isRecordNotFound({ error: errorMessage, code: errorData?.error });

        if (isNotFound) {
          console.log(`[PDSClient] ${method} ${endpoint} — record not found`);
          observePds(this.session.pdsUrl, {
            notFound: /could not locate record/i.test(errorMessage) ? 'reference' : 'other',
          });
        } else {
          // One flat line: Workers Logs keeps only the first console argument,
          // so a trailing object with the status and body never reaches the
          // stored log. Inline the host too, since the same write can succeed on one
          // PDS implementation and fail on another.
          console.error(
            `[PDSClient] Request failed: ${method} ${endpoint} on ${this.session.pdsUrl}: ` +
              `HTTP ${response.status}${errorData?.error ? ` ${errorData.error}` : ''}: ${errorMessage}`
          );
        }

        // A stale/migrated endpoint shows up as an auth rejection: the request
        // reached *a* server but the credentials/host no longer line up. We
        // exclude not-found (a normal outcome), rate limits, and 5xx (transient,
        // the host is fine) so a re-resolve only fires on real host drift.
        const staleEndpoint =
          !isNotFound &&
          (response.status === 401 ||
            response.status === 403 ||
            errorData?.error === 'invalid_token');

        return {
          result: {
            success: false,
            error: errorMessage,
            retryable,
            status: response.status,
            ...(errorData?.error ? { code: errorData.error } : {}),
          },
          staleEndpoint,
        };
      }

      let data: T;
      if (opts.allowEmptyBody) {
        const text = await response.text();
        data = (text ? JSON.parse(text) : {}) as T;
      } else {
        data = (await response.json()) as T;
      }
      console.log(`[PDSClient] ${method} ${endpoint} succeeded`);
      return { result: { success: true, data }, staleEndpoint: false };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Network error';
      console.error(
        `[PDSClient] Request error: ${method} ${endpoint} on ${this.session.pdsUrl}: ${errorMessage}`
      );
      // A network throw can mean the old host is unreachable after a migration.
      // Treat it as a stale-endpoint candidate; recoverEndpoint() only retries
      // if the DID doc actually points somewhere new, so a transient blip with
      // an unchanged host is a no-op.
      return {
        result: { success: false, error: errorMessage, retryable: true },
        staleEndpoint: true,
      };
    }
  }

  /**
   * Call an arbitrary XRPC method on this session's PDS with the session's auth.
   * The typed helpers below cover `com.atproto.repo.*`; this is the escape hatch
   * for namespaces that don't warrant their own method here (the Spaces spike
   * calls `com.atproto.space.*` / `com.atproto.memberspace.*` through it).
   *
   * `endpoint` is the NSID plus, for GETs, an already-encoded query string.
   */
  async xrpc<T = unknown>(
    method: 'GET' | 'POST',
    endpoint: string,
    body?: unknown
  ): Promise<PDSResult<T>> {
    return this.request<T>(method, endpoint, body, { allowEmptyBody: true });
  }

  /**
   * List records in a collection with pagination support
   */
  async listRecords<T = unknown>(
    collection: string,
    cursor?: string,
    limit = 100
  ): Promise<PDSResult<ListRecordsResponse<T>>> {
    const params = new URLSearchParams({
      repo: this.session.did,
      collection,
      limit: String(limit),
    });
    if (cursor) {
      params.set('cursor', cursor);
    }

    return this.request<ListRecordsResponse<T>>('GET', `com.atproto.repo.listRecords?${params}`);
  }

  /**
   * List all records in a collection (handles pagination)
   * Includes safety limits to prevent infinite loops from malicious/buggy PDS
   */
  async listAllRecords<T = unknown>(
    collection: string,
    options?: { maxPages?: number; maxRecords?: number }
  ): Promise<PDSResult<Array<{ uri: string; cid: string; value: T }>>> {
    const MAX_PAGES = options?.maxPages ?? 50;
    const MAX_RECORDS = options?.maxRecords ?? 10000;

    const allRecords: Array<{ uri: string; cid: string; value: T }> = [];
    let cursor: string | undefined;
    let pageCount = 0;

    while (pageCount < MAX_PAGES && allRecords.length < MAX_RECORDS) {
      const result = await this.listRecords<T>(collection, cursor);
      if (!result.success) {
        return result;
      }

      allRecords.push(...result.data.records);
      pageCount++;

      if (!result.data.cursor || result.data.records.length === 0) {
        cursor = undefined;
        break;
      }
      cursor = result.data.cursor;
    }

    // A cursor still pending here means we stopped on a safety cap, not because
    // the collection was exhausted — i.e. the returned list is incomplete.
    const truncated = cursor !== undefined;

    if (pageCount >= MAX_PAGES) {
      console.warn(
        `[PDSClient] Hit max page limit (${MAX_PAGES}) for collection ${collection}, ` +
          `fetched ${allRecords.length} records`
      );
    }

    if (allRecords.length >= MAX_RECORDS) {
      console.warn(
        `[PDSClient] Hit max record limit (${MAX_RECORDS}) for collection ${collection}`
      );
    }

    return { success: true, data: allRecords, truncated };
  }

  /**
   * Create or update a record in the PDS
   */
  async putRecord(
    collection: string,
    rkey: string,
    record: unknown,
    opts: { swapRecord?: string } = {}
  ): Promise<PDSResult<PutRecordResponse>> {
    return this.request<PutRecordResponse>('POST', 'com.atproto.repo.putRecord', {
      repo: this.session.did,
      collection,
      rkey,
      record,
      // Compare-and-swap: the write fails if the record changed since `swapRecord`
      // (its cid) was read, so an edit to a record other apps share can't undo theirs.
      ...(opts.swapRecord ? { swapRecord: opts.swapRecord } : {}),
    });
  }

  /**
   * Upload a file to the session's own blob store, returning the reference a
   * record embeds. The blob is unreferenced until some record points at it, and
   * a PDS garbage-collects those, so an abandoned upload costs the user nothing.
   */
  async uploadBlob(bytes: ArrayBuffer, contentType: string): Promise<PDSResult<{ blob: BlobRef }>> {
    return this.request<{ blob: BlobRef }>('POST', 'com.atproto.repo.uploadBlob', {
      rawBytes: bytes,
      contentType,
    });
  }

  /**
   * Fetch a single record from the PDS. Returns success:false (non-retryable)
   * when the record doesn't exist, so callers can distinguish "missing" from a
   * transient error and decide whether to create it.
   */
  async getRecord<T = unknown>(
    collection: string,
    rkey: string
  ): Promise<PDSResult<{ uri: string; cid: string; value: T }>> {
    const params = new URLSearchParams({
      repo: this.session.did,
      collection,
      rkey,
    });
    return this.request<{ uri: string; cid: string; value: T }>(
      'GET',
      `com.atproto.repo.getRecord?${params}`
    );
  }

  /**
   * Read the user's Following timeline from the Bluesky appview, proxied
   * through their PDS. Needs FOLLOWS_LINKS_SCOPES.
   */
  async getTimeline<T = unknown>(
    cursor?: string,
    limit = 100
  ): Promise<PDSResult<{ feed: T[]; cursor?: string }>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return this.request<{ feed: T[]; cursor?: string }>(
      'GET',
      `app.bsky.feed.getTimeline?${params}`,
      undefined,
      { proxy: BSKY_APPVIEW_PROXY }
    );
  }

  /**
   * Read the user's private Bluesky bookmarks from the appview, proxied through
   * their PDS. Needs BSKY_BOOKMARKS_SCOPES.
   */
  async getBookmarks<T = unknown>(
    cursor?: string,
    limit = 100
  ): Promise<PDSResult<{ bookmarks: T[]; cursor?: string }>> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return this.request<{ bookmarks: T[]; cursor?: string }>(
      'GET',
      `app.bsky.bookmark.getBookmarks?${params}`,
      undefined,
      { proxy: BSKY_APPVIEW_PROXY }
    );
  }

  /**
   * Delete a record from the PDS
   */
  async deleteRecord(
    collection: string,
    rkey: string,
    opts: { swapRecord?: string } = {}
  ): Promise<PDSResult<void>> {
    // deleteRecord returns empty body on success
    const result = await this.request<Record<string, never>>(
      'POST',
      'com.atproto.repo.deleteRecord',
      {
        repo: this.session.did,
        collection,
        rkey,
        // Compare-and-swap, as on putRecord: refused if the record changed since.
        ...(opts.swapRecord ? { swapRecord: opts.swapRecord } : {}),
      }
    );

    if (result.success) {
      return { success: true, data: undefined };
    }
    return result;
  }

  /**
   * Apply multiple write operations in a single request (batch)
   * This uses only 1-2 subrequests regardless of how many operations
   */
  async applyWrites(writes: WriteOp[]): Promise<PDSResult<ApplyWritesResponse>> {
    if (writes.length === 0) {
      return {
        success: true,
        data: { commit: { cid: '', rev: '' }, results: [] },
      };
    }

    return this.request<ApplyWritesResponse>('POST', 'com.atproto.repo.applyWrites', {
      repo: this.session.did,
      writes,
    });
  }

  /**
   * Batch create/update multiple records in a single request
   * Returns the URIs and CIDs for each record
   *
   * First attempts applyWrites#create for efficiency.
   * Falls back to individual putRecord calls (upserts) if batch fails,
   * which handles cases where rkeys already exist on PDS.
   */
  async putRecordsBatch(
    records: Array<{ collection: string; rkey: string; record: unknown }>
  ): Promise<PDSResult<Array<{ uri: string; cid: string }>>> {
    const writes: WriteOp[] = records.map((r) => ({
      $type: 'com.atproto.repo.applyWrites#create' as const,
      collection: r.collection,
      rkey: r.rkey,
      value: r.record,
    }));

    const result = await this.applyWrites(writes);
    if (result.success) {
      return { success: true, data: result.data.results };
    }

    // Batch create failed - likely due to existing rkeys. Fall back to individual upserts.
    console.log(
      `[PDSClient] Batch create failed (${result.error}), falling back to individual puts...`
    );

    const results: Array<{ uri: string; cid: string }> = [];
    const errors: string[] = [];

    for (const record of records) {
      const putResult = await this.putRecord(record.collection, record.rkey, record.record);
      if (putResult.success) {
        results.push({ uri: putResult.data.uri, cid: putResult.data.cid });
      } else {
        errors.push(`${record.rkey}: ${putResult.error}`);
      }
    }

    if (errors.length > 0) {
      console.error(`[PDSClient] ${errors.length}/${records.length} puts failed:`, errors);
    }

    if (results.length === 0 && errors.length > 0) {
      return { success: false, error: errors.join('; '), retryable: false };
    }

    console.log(
      `[PDSClient] Fallback puts completed: ${results.length}/${records.length} succeeded`
    );
    return { success: true, data: results };
  }
}

/**
 * Create a PDS client for the given session. Pass a recovery context to enable
 * one-shot self-healing of a stale PDS endpoint after a PDS migration.
 */
export function createPDSClient(session: Session, recovery?: PDSRecoveryContext): PDSClient {
  return new PDSClient(session, recovery);
}
