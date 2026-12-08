import type { Env } from '../types';
import { checkRateLimit } from '../services/rate-limit';
import { log } from '../utils/logger';
import { reportMessage } from '../observability/sentry';

// Client-side error reporting, deliberately minimal.
//
// The gap this closes: when a deploy breaks the PWA shell for real users, we
// currently learn about it from a bug report. The gap it does NOT try to close is
// per-user telemetry — there is no session replay, no breadcrumb trail, no page
// analytics, and the client never talks to a third party. The browser posts here;
// this Worker decides what reaches the error tracker.
//
// Everything the client sends is treated as hostile: this endpoint is
// unauthenticated (an error on the login screen is exactly the kind we want), so
// every field is length-capped, the `kind` is an allowlist, and the URL is
// reduced to a path before it goes anywhere. The client samples before it sends
// (see frontend/src/lib/services/telemetry.ts); the rate limit here is the floor
// under a client that ignores its own sampling, not the primary control.

export const TELEMETRY_PATH = '/api/telemetry/error';

/** Refuse to even read a body larger than this — nothing legitimate is close. */
const MAX_BODY_BYTES = 16 * 1024;

const MAX_MESSAGE_CHARS = 300;
const MAX_STACK_CHARS = 2000;
const MAX_NAME_CHARS = 100;
const MAX_URL_CHARS = 200;
const MAX_VERSION_CHARS = 64;

/**
 * What kind of failure the client is reporting. A closed set, because this is a
 * Sentry tag and a log facet: an open one would let a client mint unbounded
 * values in both.
 */
const KINDS = new Set([
  // SvelteKit's handleError — an error during navigation or rendering.
  'render',
  // window.onerror — an uncaught exception anywhere else.
  'uncaught',
  // unhandledrejection — a promise nobody caught.
  'rejection',
  // The stale-chunk reload guard tripped twice: recovery itself failed, which is
  // the "a deploy bricked the PWA" signal. Never sampled away by the client.
  'preload_recovery_failed',
  // The server's per-feed unread counts disagreed with the client's own
  // derivation after a completed refresh. Not an exception — a reconciliation
  // signal. Cross-device count divergence was only ever discoverable by a user
  // noticing two devices showing different numbers and filing a report; this is
  // what makes the next occurrence visible to us first.
  'unread_count_drift',
  // Opening an unsaved article in the reader (a reading room, the Home room
  // lanes) got no text back for a reason other than the site blocking our
  // fetcher. The reader shows a note linking the page, so nothing throws; this
  // is how a broken extract path gets noticed before a reader reports tabs
  // opening where the reader should.
  'article_open_failed',
  // Saved updates used its whole per-sync page budget and the server still
  // said there was more. A big re-stamp (an import, an unlink) can do it once;
  // the same reader doing it on every load is a cursor going round in circles.
  'delta_page_cap',
  // A full page of a forward delta (saved updates, read positions) handed back
  // the cursor it was asked from, so the client would ask for it again forever.
  // That's how #922's loop went unseen until someone noticed a slow first load.
  // Never sampled by the client.
  'delta_cursor_stuck',
]);

interface ClientErrorReport {
  kind: string;
  name: string;
  message: string;
  stack?: string;
  /** The frontend build (`$app/environment`'s version = the deploy's SHA). */
  appVersion?: string;
  /** Path only — the client strips the query string, and so do we. */
  path?: string;
  /** Client-side sampling rate, so a count here can be scaled back up. */
  sampleRate?: number;
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

/**
 * Keep the path, drop everything that could carry a credential or an identifier:
 * query strings (share tokens, OAuth params), fragments, and the origin.
 */
function safePath(value: unknown): string | undefined {
  const raw = text(value, MAX_URL_CHARS * 4);
  if (!raw) return undefined;
  try {
    return text(new URL(raw, 'https://skyreader.app').pathname, MAX_URL_CHARS);
  } catch {
    return text(raw.split(/[?#]/)[0], MAX_URL_CHARS);
  }
}

/**
 * Collapse the run-to-run varying parts of a message, so one bug is one issue.
 *
 * The fingerprint has to carry the message: grouping on `kind` + `name` alone
 * folds "Not found: /supporter" together with "Not found: /pricing", which are
 * different bugs. But the raw message also carries counts, elapsed seconds and
 * build-hashed chunk names, and every distinct value mints a fresh Sentry issue
 * — one unread-drift bug arrived as ten issues in a day, and a chunk-load
 * failure mints another on every deploy. Normalise what varies, keep what names
 * the bug.
 *
 * Only `/_app/immutable/` basenames are collapsed, because that is the one
 * namespace whose filenames are build hashes by construction; an unhashed URL
 * like /service-worker.js is part of the bug's identity and stays.
 */
export function fingerprintMessage(message: string): string {
  return (
    message
      // .../immutable/nodes/1.B8BqeoYs.js → .../immutable/nodes/*
      .replace(/(\/_app\/immutable\/[^\s/]+\/)[^\s/]+/g, '$1*')
      // Counts, ratios, elapsed times: "5/27 feeds" and "0s after" are one bug.
      .replace(/\d+/g, 'N')
  );
}

function parseReport(body: unknown): ClientErrorReport | null {
  if (!body || typeof body !== 'object') return null;
  const input = body as Record<string, unknown>;

  const kind = typeof input.kind === 'string' && KINDS.has(input.kind) ? input.kind : null;
  if (!kind) return null;

  const message = text(input.message, MAX_MESSAGE_CHARS);
  if (!message) return null;

  const sampleRate =
    typeof input.sampleRate === 'number' && input.sampleRate > 0 && input.sampleRate <= 1
      ? input.sampleRate
      : undefined;

  return {
    kind,
    name: text(input.name, MAX_NAME_CHARS) ?? 'Error',
    message,
    stack: text(input.stack, MAX_STACK_CHARS),
    appVersion: text(input.appVersion, MAX_VERSION_CHARS),
    path: safePath(input.path),
    sampleRate,
  };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/**
 * Crawlers run the app from HTML they fetched earlier, often after the chunks it
 * names have rotated out, so they trip every deploy-recovery path without a
 * reader anywhere near it. Filtered here rather than in the client because they
 * replay old builds, which would never learn a client-side filter. Named
 * explicitly rather than matched on "bot", which also matches real phones (CUBOT).
 */
const CRAWLER_UA =
  /Googlebot|GoogleOther|Google-InspectionTool|AdsBot-Google|Storebot-Google|Mediapartners-Google|bingbot|Applebot|YandexBot|DuckDuckBot|Baiduspider|PetalBot|Amazonbot|Bytespider|GPTBot|ClaudeBot|facebookexternalhit|Chrome-Lighthouse|HeadlessChrome/i;

export function isCrawler(userAgent: string | null): boolean {
  return userAgent !== null && CRAWLER_UA.test(userAgent);
}

/**
 * Accept one client error report.
 *
 * Answers before it does any work whenever it can: a browser is waiting on this
 * during a page that is already broken, so nothing here is allowed to be slow or
 * to fail loudly. Every outcome is a small JSON body the client ignores.
 */
export async function handleTelemetryError(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const declaredLength = Number(request.headers.get('Content-Length') ?? 0);
  if (declaredLength > MAX_BODY_BYTES) return json({ error: 'Payload too large' }, 413);

  // Keyed by IP, never by DID: this route is answered before session resolution
  // (see src/index.ts), so there is no session to key on — which is the point.
  // An error on the login screen has no DID either, and that's a report worth
  // having.
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const rateLimit = await checkRateLimit(env, `telemetry:${ip}`, TELEMETRY_PATH);
  if (!rateLimit.allowed) {
    // 429 without Retry-After on purpose: a client in an error loop should drop
    // the report, not schedule it. The frontend reporter never retries.
    return json({ error: 'Rate limit exceeded' }, 429);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const report = parseReport(body);
  if (!report) return json({ error: 'Invalid report' }, 400);

  const userAgent = request.headers.get('User-Agent');
  const crawler = isCrawler(userAgent);

  // Workers Logs gets the full picture (queryable by `event = client_error`);
  // Sentry gets the grouped, notifiable version — readers only, since a
  // crawler's failure says nothing about whether readers are broken.
  log.warn('client_error', {
    kind: report.kind,
    errorName: report.name,
    errorMessage: report.message,
    appVersion: report.appVersion,
    path: report.path,
    sampleRate: report.sampleRate,
    ...(crawler ? { crawler: true } : {}),
  });
  if (crawler) return new Response(null, { status: 204 });

  reportMessage(`[client] ${report.name}: ${report.message}`, {
    level: 'error',
    // Group by kind + name + normalised message rather than by the stack: the
    // stack belongs to a client bundle this Sentry project has no source maps
    // for, so letting the SDK group on it would scatter one bug across many
    // issues. The title above keeps the real message; only grouping is
    // normalised (see fingerprintMessage).
    fingerprint: ['client', report.kind, report.name, fingerprintMessage(report.message)],
    tags: {
      source: 'client',
      kind: report.kind,
      ...(report.appVersion ? { appVersion: report.appVersion } : {}),
    },
    extra: {
      stack: report.stack,
      path: report.path,
      sampleRate: report.sampleRate,
      userAgent: userAgent?.slice(0, 200),
    },
  });

  return new Response(null, { status: 204 });
}
