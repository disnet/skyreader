import type { Env } from '../types';
import { generateRandomString } from '../services/oauth';

// Sign-in for the phone apps.
//
// The web app gets its session as a cookie. An app can only be reached on its own URL
// scheme, which any other app on the phone could also claim, so the session never
// travels on it. Instead (the shape of PKCE, RFC 7636):
//
//   1. The app keeps a random verifier, and starts login with its SHA-256
//      (`native_challenge`).
//   2. The callback stores the new session under a one-time code bound to that
//      challenge, and redirects to `skyreader://auth/callback?code=…`.
//   3. The app trades code and verifier for the session at
//      POST /api/auth/native/exchange. The code alone is worth nothing.
//
// That covers an app that catches someone else's code. It doesn't cover one that claims
// the scheme and starts a sign-in of its own, which the reader would have to approve:
// only returning to an https link the real app has claimed would.
//
// For an optional permission, an app signs in again with `features` and drops its old
// session. POST /api/auth/upgrade is the web's: it answers with a cookie.
//
// A sign-in that fails returns as `skyreader://auth/callback?error=…`: a code such as
// `access_denied` or `signin_restricted`, or else a sentence.

const APP_CALLBACK_URL = 'skyreader://auth/callback';
/** Long enough to finish the redirect, short enough that a leaked code dies fast. */
const CODE_TTL_MS = 2 * 60 * 1000;

/** base64url of 32 bytes, unpadded. */
export function isNativeChallenge(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

/**
 * Did this sign-in start in an app? Answers for one that ran out of time too (until the
 * hourly cleanup), since the reader still has to get back to the app.
 */
export async function isNativeSignIn(env: Env, state: string): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT 1 FROM oauth_state WHERE state = ? AND native_challenge IS NOT NULL'
  )
    .bind(state)
    .first()
    .catch(() => null);
  return row !== null;
}

function redirectToApp(name: 'code' | 'error', value: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: `${APP_CALLBACK_URL}?${name}=${encodeURIComponent(value)}` },
  });
}

export function nativeErrorRedirect(reason: string): Response {
  return redirectToApp('error', reason);
}

/** Called from the OAuth callback once the session exists. */
export async function nativeSuccessRedirect(
  env: Env,
  challenge: string,
  sessionId: string
): Promise<Response> {
  const code = generateRandomString(32);
  await env.DB.prepare(
    'INSERT INTO native_sign_in (code, session_id, challenge, expires_at) VALUES (?, ?, ?, ?)'
  )
    .bind(code, sessionId, challenge, Date.now() + CODE_TTL_MS)
    .run();
  return redirectToApp('code', code);
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

/**
 * Hourly cleanup: codes no app traded, and their sessions, which nobody else holds.
 */
export async function cleanupNativeSignIns(env: Env, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM sessions WHERE session_id IN (SELECT session_id FROM native_sign_in WHERE expires_at < ?)'
    ).bind(now),
    env.DB.prepare('DELETE FROM native_sign_in WHERE expires_at < ?').bind(now),
  ]);
}

/** POST /api/auth/native/exchange — body { code, verifier }, answers { sessionId }. */
export async function handleNativeExchange(request: Request, env: Env): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });

  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let body: { code?: unknown; verifier?: unknown } | null = null;
  try {
    body = await request.json();
  } catch {
    // Answered below.
  }
  const { code, verifier } = body ?? {};
  if (typeof code !== 'string' || typeof verifier !== 'string') {
    return json({ error: 'Missing code or verifier' }, 400);
  }

  // Only the right verifier takes the code, and the DELETE is the trade, so two requests
  // can't both have it.
  const row = await env.DB.prepare(
    `DELETE FROM native_sign_in WHERE code = ? AND challenge = ? AND expires_at >= ?
     RETURNING session_id`
  )
    .bind(code, await challengeFor(verifier), Date.now())
    .first<{ session_id: string }>();
  return row ? json({ sessionId: row.session_id }) : json({ error: 'invalid_grant' }, 400);
}
