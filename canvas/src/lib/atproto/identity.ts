/**
 * Public identity and record reads, with no session: resolve a DID's PDS and
 * read any public record from it. Used to draw records that live in other
 * people's repos (a Semble card someone else made, a post you quoted).
 */

import { parseAtUri } from './uri';

const PLC = 'https://plc.directory';
export const PUBLIC_APPVIEW = 'https://public.api.bsky.app';

const pdsCache = new Map<string, Promise<string>>();

export function resolvePds(did: string): Promise<string> {
  let hit = pdsCache.get(did);
  if (!hit) {
    hit = fetchPds(did);
    hit.catch(() => pdsCache.delete(did));
    pdsCache.set(did, hit);
  }
  return hit;
}

async function fetchPds(did: string): Promise<string> {
  const url = did.startsWith('did:plc:')
    ? `${PLC}/${did}`
    : did.startsWith('did:web:')
      ? `https://${decodeURIComponent(did.slice('did:web:'.length))}/.well-known/did.json`
      : null;
  if (!url) throw new Error(`Unsupported DID method: ${did}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not resolve ${did} (HTTP ${res.status})`);
  const doc = (await res.json()) as { service?: { id: string; type: string; serviceEndpoint: string }[] };
  const pds = doc.service?.find((s) => s.id === '#atproto_pds' || s.id === `${did}#atproto_pds`);
  if (!pds) throw new Error(`${did} has no PDS`);
  return pds.serviceEndpoint.replace(/\/$/, '');
}

const handleCache = new Map<string, Promise<string>>();

/** A handle to its DID, through the public appview. */
export function resolveHandle(handle: string): Promise<string> {
  if (handle.startsWith('did:')) return Promise.resolve(handle);
  let hit = handleCache.get(handle);
  if (!hit) {
    hit = (async () => {
      const res = await fetch(
        `${PUBLIC_APPVIEW}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
      );
      if (!res.ok) throw new Error(`Could not resolve @${handle}`);
      return ((await res.json()) as { did: string }).did;
    })();
    hit.catch(() => handleCache.delete(handle));
    handleCache.set(handle, hit);
  }
  return hit;
}

export interface PublicRecord<T = Record<string, unknown>> {
  uri: string;
  cid: string;
  value: T;
}

/** Read any public record by at:// URI, from the PDS that hosts it. */
export async function getPublicRecord<T = Record<string, unknown>>(uri: string): Promise<PublicRecord<T>> {
  const parsed = parseAtUri(uri);
  if (!parsed) throw new Error(`Not an at:// URI: ${uri}`);
  const did = await resolveHandle(parsed.repo);
  const pds = await resolvePds(did);
  const params = new URLSearchParams({ repo: did, collection: parsed.collection, rkey: parsed.rkey });
  const res = await fetch(`${pds}/xrpc/com.atproto.repo.getRecord?${params}`);
  if (!res.ok) throw new Error(res.status === 400 || res.status === 404 ? 'Record not found' : `HTTP ${res.status}`);
  return (await res.json()) as PublicRecord<T>;
}

/** One page of a collection in a public repo, newest first. */
export async function listPublicRecordsPage<T = Record<string, unknown>>(
  did: string,
  collection: string,
  cursor?: string,
  limit = 50,
): Promise<{ records: PublicRecord<T>[]; cursor?: string }> {
  const pds = await resolvePds(did);
  const params = new URLSearchParams({ repo: did, collection, limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  const res = await fetch(`${pds}/xrpc/com.atproto.repo.listRecords?${params}`);
  if (!res.ok) throw new Error(`Could not list ${collection} (HTTP ${res.status})`);
  const body = (await res.json()) as { records: PublicRecord<T>[]; cursor?: string };
  return { records: body.records, cursor: body.records.length ? body.cursor : undefined };
}

/** Every record of a collection in a public repo, page by page (capped). */
export async function listPublicRecords<T = Record<string, unknown>>(
  did: string,
  collection: string,
  maxPages = 10,
): Promise<PublicRecord<T>[]> {
  const pds = await resolvePds(did);
  const out: PublicRecord<T>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ repo: did, collection, limit: '100' });
    if (cursor) params.set('cursor', cursor);
    const res = await fetch(`${pds}/xrpc/com.atproto.repo.listRecords?${params}`);
    if (!res.ok) throw new Error(`Could not list ${collection} (HTTP ${res.status})`);
    const body = (await res.json()) as { records: PublicRecord<T>[]; cursor?: string };
    out.push(...body.records);
    if (!body.cursor || body.records.length === 0) break;
    cursor = body.cursor;
  }
  return out;
}

export interface Profile {
  did: string;
  handle: string;
  /** Display name, when they have one. */
  name?: string;
  avatar?: string;
}

const profileCache = new Map<string, Promise<Profile>>();

/** Who a DID is, for showing: handle and picture from the public appview, or the bare DID. */
export function profileOf(did: string): Promise<Profile> {
  let hit = profileCache.get(did);
  if (!hit) {
    hit = (async () => {
      try {
        const res = await fetch(`${PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`);
        if (!res.ok) return { did, handle: did };
        const p = (await res.json()) as { handle: string; displayName?: string; avatar?: string };
        return { did, handle: p.handle, ...(p.displayName?.trim() ? { name: p.displayName.trim() } : {}), ...(p.avatar ? { avatar: p.avatar } : {}) };
      } catch {
        return { did, handle: did };
      }
    })();
    profileCache.set(did, hit);
  }
  return hit;
}

/**
 * People whose handle or name starts like `query`, best matches first, from
 * the public appview's typeahead. Never throws: no answer is no matches.
 */
export async function searchActors(query: string, limit = 6, signal?: AbortSignal): Promise<Profile[]> {
  const q = query.trim().replace(/^@/, '');
  if (!q) return [];
  try {
    const res = await fetch(
      `${PUBLIC_APPVIEW}/xrpc/app.bsky.actor.searchActorsTypeahead?q=${encodeURIComponent(q)}&limit=${limit}`,
      { signal },
    );
    if (!res.ok) return [];
    const { actors } = (await res.json()) as { actors?: { did: string; handle: string; displayName?: string; avatar?: string }[] };
    return (actors ?? []).map((a) => {
      const p: Profile = { did: a.did, handle: a.handle, ...(a.displayName?.trim() ? { name: a.displayName.trim() } : {}), ...(a.avatar ? { avatar: a.avatar } : {}) };
      // Seen here first: later lookups of the same account needn't ask again.
      if (!profileCache.has(a.did)) profileCache.set(a.did, Promise.resolve(p));
      return p;
    });
  } catch {
    return [];
  }
}
