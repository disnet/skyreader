import type { Env } from '../types';
import { sha256Hex } from '../utils/sha256';

/**
 * App passwords: one credential per outside app that can't do atproto OAuth.
 * RSS apps use the Google Reader API (routes/greader.ts); the Obsidian plugin
 * uses highlight sync (routes/highlight-sync.ts); a script or agent posts to
 * push feeds (routes/push.ts). A reader makes one per app
 * in Settings and revokes it there. Each has a scope saying which of those
 * APIs it may call (COVERS below).
 *
 * A password is 20 base32 characters (100 random bits), shown once as
 * `xxxx-xxxx-xxxx-xxxx-xxxx`. Only its SHA-256 is stored. Matching ignores case
 * and anything that isn't a letter or digit, so a password retyped on a phone
 * (capitalised, dashes dropped) still works.
 */

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const PASSWORD_CHARS = 20;

// A reader has a handful of apps at most; the cap keeps a script from filling
// the table.
export const MAX_APP_PASSWORDS = 20;
export const MAX_APP_PASSWORD_NAME = 60;

// last_used_at is for the Settings list ("used 3 days ago"), not an audit log:
// stamped at most once an hour so a syncing client doesn't write on every call.
const LAST_USED_RESOLUTION_SECONDS = 3600;

/**
 * What a password may be used for. 'full' covers the Google Reader API
 * (subscriptions, read and starred state) and highlight sync; 'highlights' is
 * highlight sync alone, read-only, for the Obsidian plugin; 'push' is posting
 * to push feeds alone, write-only. 'full' doesn't cover push: every 'full'
 * password was made before push existed, for an RSS app.
 */
export type AppPasswordScope = 'full' | 'highlights' | 'push';
/** The API a request is for, which the password's scope has to cover. */
export type AppPasswordUse = 'reader' | 'highlights' | 'push';

/** The scopes that may call each API. */
const COVERS: Record<AppPasswordUse, readonly AppPasswordScope[]> = {
  reader: ['full'],
  highlights: ['full', 'highlights'],
  push: ['push'],
};

export const isAppPasswordScope = (value: unknown): value is AppPasswordScope =>
  value === 'full' || value === 'highlights' || value === 'push';

export interface AppPasswordOwner {
  id: number;
  did: string;
  handle: string;
  /** The D1 bookmark after this app's last write, if any (saveAppPasswordBookmark). */
  bookmark?: string | null;
}

export interface AppPasswordListing {
  id: number;
  name: string;
  scope: AppPasswordScope;
  createdAt: number;
  lastUsedAt: number | null;
}

/** Lowercase letters and digits only: the form a password is hashed in. */
export function canonicalAppPassword(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function generatePassword(): string {
  // 256 is a multiple of 32, so `byte & 31` is unbiased.
  const bytes = crypto.getRandomValues(new Uint8Array(PASSWORD_CHARS));
  const chars = [...bytes].map((b) => ALPHABET[b & 31]).join('');
  return chars.match(/.{4}/g)!.join('-');
}

async function hashPassword(password: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(canonicalAppPassword(password)));
}

export async function listAppPasswords(env: Env, did: string): Promise<AppPasswordListing[]> {
  const rows = await env.DB.prepare(
    `SELECT id, name, scope, created_at, last_used_at FROM app_passwords
      WHERE user_did = ? ORDER BY created_at DESC, id DESC`
  )
    .bind(did)
    .all<{
      id: number;
      name: string;
      scope: AppPasswordScope;
      created_at: number;
      last_used_at: number | null;
    }>();
  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    scope: row.scope,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  }));
}

/**
 * Make a password. Returns it in the clear exactly once; null when the reader
 * already has the maximum.
 */
export async function createAppPassword(
  env: Env,
  did: string,
  name: string,
  scope: AppPasswordScope = 'full'
): Promise<{ id: number; password: string } | null> {
  const password = generatePassword();
  // The count and the insert are one statement, so two concurrent creates
  // can't both slip under the cap.
  const row = await env.DB.prepare(
    `INSERT INTO app_passwords (user_did, name, token_hash, scope)
     SELECT ?1, ?2, ?3, ?5
      WHERE (SELECT COUNT(*) FROM app_passwords WHERE user_did = ?1) < ?4
     RETURNING id`
  )
    .bind(did, name, await hashPassword(password), MAX_APP_PASSWORDS, scope)
    .first<{ id: number }>();
  return row ? { id: row.id, password } : null;
}

/** Revoke one of the reader's passwords. False when it wasn't theirs or is already gone. */
export async function revokeAppPassword(env: Env, did: string, id: number): Promise<boolean> {
  const result = await env.DB.prepare('DELETE FROM app_passwords WHERE id = ? AND user_did = ?')
    .bind(id, did)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/**
 * The reader an app password belongs to, or null when it matches none or its
 * scope doesn't cover `use`: to the caller, a password for the wrong API is
 * the same as a wrong password.
 */
export async function verifyAppPassword(
  env: Env,
  password: string,
  use: AppPasswordUse
): Promise<AppPasswordOwner | null> {
  if (canonicalAppPassword(password).length !== PASSWORD_CHARS) return null;
  const row = await env.DB.prepare(
    `SELECT ap.id, ap.user_did, u.handle, ap.scope, ap.d1_bookmark
       FROM app_passwords ap
       JOIN users u ON u.did = ap.user_did
      WHERE ap.token_hash = ?`
  )
    .bind(await hashPassword(password))
    .first<{
      id: number;
      user_did: string;
      handle: string;
      scope: AppPasswordScope;
      d1_bookmark: string | null;
    }>();
  if (!row || !COVERS[use].includes(row.scope)) return null;
  return { id: row.id, did: row.user_did, handle: row.handle, bookmark: row.d1_bookmark };
}

/**
 * Keep the bookmark an app's write left, so its next request reads from a
 * replica at least that far along. Bookmarks sort by time as strings, so an
 * older one (a slower request finishing late) never replaces a newer one.
 */
export async function saveAppPasswordBookmark(
  env: Env,
  id: number,
  bookmark: string
): Promise<void> {
  await env.DB.prepare(
    `UPDATE app_passwords SET d1_bookmark = ?2
      WHERE id = ?1 AND (d1_bookmark IS NULL OR d1_bookmark < ?2)`
  )
    .bind(id, bookmark)
    .run();
}

export async function touchAppPassword(env: Env, id: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE app_passwords SET last_used_at = unixepoch()
      WHERE id = ? AND (last_used_at IS NULL OR last_used_at < unixepoch() - ?)`
  )
    .bind(id, LAST_USED_RESOLUTION_SECONDS)
    .run();
}
