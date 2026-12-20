/**
 * Shared canvases: one member space per canvas (`app.skyreader.space.sharedCanvas`,
 * keyed by the canvas's rkey), owned by whoever shared it. Each member keeps
 * their layer of the canvas, an app.skyreader.canvas.board record under that
 * same rkey, in their own repo in the space; the canvas is the merge of every
 * member's layer (record.ts).
 *
 * Your own layer is read and written with your session on your own PDS. Other
 * members' layers are read on their PDSes with a space credential
 * (spaceCredential.ts); which members have written, and at what revision,
 * comes from listWriters on the owner's PDS, so polling for changes costs one
 * call until someone actually changes something.
 */

import { resolvePds } from '../atproto/identity';
import { spaceRef } from '../atproto/uri';
import { XrpcError, xrpcGet, xrpcPost, type FetchSession } from '../atproto/xrpc';
import { credentialGet, mintCredential, type SpaceCredential } from '../atproto/spaceCredential';
import { CANVAS_COLLECTION, SHARED_SPACE } from '../nsid';

export interface Ctx {
  session: FetchSession;
  did: string;
}

/** Where outside requests go; replaced in tests. */
export const net: { fetch: typeof fetch; resolvePds: (did: string) => Promise<string> } = {
  fetch: (...args) => fetch(...args),
  resolvePds,
};

export const sharedSpace = (authority: string, rkey: string) => spaceRef(authority, SHARED_SPACE, rkey);

/** `at:space/{authority}/{type}/{skey}` → its authority and key, for this space type only. */
export function parseSharedSpace(ref: string): { authority: string; rkey: string } | null {
  const m = /^at:space\/(did:[^/]+)\/([^/]+)\/([^/]+)$/.exec(ref);
  return m && m[2] === SHARED_SPACE ? { authority: m[1], rkey: m[3] } : null;
}

const isMissing = (err: unknown) =>
  err instanceof XrpcError && ['RecordNotFound', 'SpaceNotFound', 'SpaceDeleted', 'RepoNotFound'].includes(err.error ?? '');

// --- the space itself (owner) -------------------------------------------------

/** Make the space a canvas is shared in. Only you and the members you add can read or write it. */
export async function createSharedSpace({ session }: Ctx, rkey: string) {
  try {
    await xrpcPost(session, 'com.atproto.space.createSpace', {
      spaceType: SHARED_SPACE,
      skey: rkey,
      policy: { $type: 'com.atproto.memberspace.policy', publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false },
    });
  } catch (err) {
    // Made already (a share that failed part-way, or another tab).
    if (!(err instanceof XrpcError && err.error === 'SpaceAlreadyExists')) throw err;
  }
}

export async function deleteSharedSpace({ session, did }: Ctx, rkey: string) {
  await xrpcPost(session, 'com.atproto.space.deleteSpace', { space: sharedSpace(did, rkey) });
}

export interface Member {
  did: string;
  read: boolean;
  write: boolean;
}

export async function listMembers({ session, did }: Ctx, rkey: string): Promise<Member[]> {
  const out: Member[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await xrpcGet<{ members: Member[]; cursor?: string }>(session, 'com.atproto.memberspace.listMembers', {
      space: sharedSpace(did, rkey),
      limit: 100,
      cursor,
    });
    out.push(...res.members);
    if (!res.cursor || !res.members.length) break;
    cursor = res.cursor;
  }
  return out;
}

export async function addMembers({ session, did }: Ctx, rkey: string, dids: string[]) {
  await xrpcPost(session, 'com.atproto.memberspace.putMembers', {
    space: sharedSpace(did, rkey),
    members: dids.map((d) => ({ did: d, read: true, write: true })),
  });
}

export async function removeMembers({ session, did }: Ctx, rkey: string, dids: string[]) {
  await xrpcPost(session, 'com.atproto.memberspace.removeMembers', { space: sharedSpace(did, rkey), dids });
}

// --- your own layer -------------------------------------------------------------

export interface OwnLayer {
  cid?: string;
  value: unknown;
}

export async function getOwnLayer({ session, did }: Ctx, authority: string, rkey: string): Promise<OwnLayer | null> {
  try {
    const res = await xrpcGet<{ cid?: string; value: unknown }>(session, 'com.atproto.space.getRecord', {
      space: sharedSpace(authority, rkey),
      repo: did,
      collection: CANVAS_COLLECTION,
      rkey,
    });
    return { cid: res.cid, value: res.value };
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

export async function putOwnLayer({ session, did }: Ctx, authority: string, rkey: string, record: unknown): Promise<string | undefined> {
  const res = await xrpcPost<{ cid: string }>(session, 'com.atproto.space.putRecord', {
    space: sharedSpace(authority, rkey),
    repo: did,
    collection: CANVAS_COLLECTION,
    rkey,
    record,
  });
  return res.cid;
}

export async function deleteOwnLayer({ session, did }: Ctx, authority: string, rkey: string) {
  try {
    await xrpcPost(session, 'com.atproto.space.deleteRecord', {
      space: sharedSpace(authority, rkey),
      repo: did,
      collection: CANVAS_COLLECTION,
      rkey,
    });
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
}

export interface SharedListing {
  authority: string;
  rkey: string;
  value: unknown;
}

/** Shared canvases you have a layer in: ones you shared, and ones you've opened from a link. */
export async function listShared(ctx: Ctx): Promise<SharedListing[]> {
  const spaces: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await xrpcGet<{ spaces: { space: string }[]; cursor?: string }>(ctx.session, 'com.atproto.space.listSpaces', {
      spaceType: SHARED_SPACE,
      limit: 100,
      cursor,
    });
    spaces.push(...res.spaces.map((s) => s.space));
    if (!res.cursor || !res.spaces.length) break;
    cursor = res.cursor;
  }
  const found = await Promise.all(
    spaces.map(async (ref) => {
      const at = parseSharedSpace(ref);
      if (!at) return null;
      // A space you were removed from, or a layer you deleted (you left): not listed.
      const own = await getOwnLayer(ctx, at.authority, at.rkey).catch(() => null);
      return own ? { ...at, value: own.value } : null;
    }),
  );
  return found.filter((x): x is SharedListing => !!x);
}

// --- everyone else's layers -----------------------------------------------------

const credentials = new Map<string, Promise<SpaceCredential>>();

async function credentialFor(ctx: Ctx, space: string, authority: string): Promise<SpaceCredential> {
  const key = `${ctx.did}|${space}`;
  const hit = credentials.get(key);
  if (hit) {
    const c = await hit.catch(() => null);
    if (c?.fresh()) return c;
  }
  const minted = (async () => mintCredential(ctx.session, space, await net.resolvePds(authority), net.fetch))();
  credentials.set(key, minted);
  minted.catch(() => credentials.delete(key));
  return minted;
}

/** Forget a credential the space turned down (revoked, or you were removed). */
function dropCredential(ctx: Ctx, space: string) {
  credentials.delete(`${ctx.did}|${space}`);
}

export interface Writer {
  did: string;
  rev: string;
}

/** Who has written to the space, and the latest revision of each. */
export async function listWriters(ctx: Ctx, authority: string, rkey: string): Promise<Writer[]> {
  const space = sharedSpace(authority, rkey);
  const run = async () => {
    const credential = await credentialFor(ctx, space, authority);
    const host = await net.resolvePds(authority);
    const out = new Map<string, Writer>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await credentialGet<{ repos: { $type?: string; repo?: string; repoRev?: string }[]; cursor?: string }>(
        host,
        credential,
        authority,
        'com.atproto.space.listWriters',
        { space, limit: 100, cursor },
        net.fetch,
      );
      for (const r of res.repos) {
        if (typeof r.repo !== 'string') continue;
        if (r.$type?.endsWith('#repoRemoved')) out.delete(r.repo);
        else if (typeof r.repoRev === 'string') out.set(r.repo, { did: r.repo, rev: r.repoRev });
      }
      if (!res.cursor || !res.repos.length) break;
      cursor = res.cursor;
    }
    return [...out.values()];
  };
  try {
    return await run();
  } catch (err) {
    // A credential can be revoked before it expires: mint one more time.
    if (!(err instanceof XrpcError && (err.status === 401 || err.error === 'CredentialRevoked'))) throw err;
    dropCredential(ctx, space);
    return run();
  }
}

/** One member's layer, read on their PDS. Null when they have none (yet). */
export async function readLayerOf(ctx: Ctx, authority: string, rkey: string, member: string): Promise<unknown | null> {
  if (member === ctx.did) return (await getOwnLayer(ctx, authority, rkey))?.value ?? null;
  const space = sharedSpace(authority, rkey);
  const credential = await credentialFor(ctx, space, authority);
  const host = await net.resolvePds(member);
  // listRecords needs no MAC handshake, unlike getRecord; a layer is the only record a member has here.
  let res: { records: { rkey: string; value?: unknown }[] };
  try {
    res = await credentialGet<{ records: { rkey: string; value?: unknown }[] }>(
      host,
      credential,
      member,
      'com.atproto.space.listRecords',
      { space, repo: member, collection: CANVAS_COLLECTION, limit: 10 },
      net.fetch,
    );
  } catch (err) {
    // A member who hasn't written yet has no repo in the space.
    if (isMissing(err)) return null;
    throw err;
  }
  return res.records.find((r) => r.rkey === rkey && r.value)?.value ?? null;
}

/** The member list an owner's layer publishes, if it does. */
export function membersIn(layer: unknown): string[] | null {
  const m = (layer as { members?: unknown } | null)?.members;
  return Array.isArray(m) ? m.filter((d): d is string => typeof d === 'string' && d.startsWith('did:')) : null;
}

/**
 * Every other member's layer of a shared canvas that isn't open, by DID, for
 * a look at what they wrote (mentions of you). Layers that can't be read are
 * left out. The owner reads their member list; anyone else goes by who has
 * written and the list the owner's layer publishes.
 */
export async function readOtherLayers(ctx: Ctx, authority: string, rkey: string): Promise<{ layers: Map<string, unknown>; partial: boolean }> {
  const owner = authority === ctx.did;
  const dids = new Set<string>(owner ? (await listMembers(ctx, rkey)).map((m) => m.did) : (await listWriters(ctx, authority, rkey)).map((w) => w.did));
  if (!owner) dids.add(authority);
  dids.delete(ctx.did);
  const out = new Map<string, unknown>();
  let partial = false;
  const read = async (did: string) => {
    const value = await readLayerOf(ctx, authority, rkey, did).catch(() => {
      partial = true;
      return null;
    });
    if (value) out.set(did, value);
  };
  await Promise.all([...dids].map(read));
  if (!owner) await Promise.all((membersIn(out.get(authority)) ?? []).filter((d) => !dids.has(d) && d !== ctx.did).map(read));
  return { layers: out, partial };
}
