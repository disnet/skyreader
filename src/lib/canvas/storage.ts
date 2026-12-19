/**
 * Where a canvas lives. Private canvases (the default) are records in your
 * personal epsilon Space, readable only through your own session. Public ones
 * are ordinary records in your repo. Both hold the same
 * com.disnetdev.epsilon.canvas record under the same rkey, so moving a canvas
 * between them is a write to one side and a delete on the other.
 */

import { spaceRef } from '../atproto/uri';
import { XrpcError, xrpcGet, xrpcPost, type FetchSession } from '../atproto/xrpc';
import { CANVAS_COLLECTION, CANVAS_SPACE, CANVAS_SPACE_KEY } from '../nsid';
import { deleteOwnLayer, deleteSharedSpace, getOwnLayer, listShared, putOwnLayer } from './shared';

/** Shared canvases live in a member space of their own (shared.ts). */
export type Visibility = 'private' | 'public' | 'shared';

export interface StoredCanvas {
  rkey: string;
  cid?: string;
  value: unknown;
}

interface Ctx {
  session: FetchSession;
  did: string;
}

const isSpaceMissing = (err: unknown) =>
  err instanceof XrpcError && (err.error === 'SpaceNotFound' || err.error === 'SpaceDeleted');

export function canvasSpace(did: string): string {
  return spaceRef(did, CANVAS_SPACE, CANVAS_SPACE_KEY);
}

const rkeyOf = (uri: string) => uri.split('/').pop()!;

// --- public: com.atproto.repo.* ----------------------------------------------

const repo = {
  async list({ session, did }: Ctx): Promise<StoredCanvas[]> {
    const out: StoredCanvas[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await xrpcGet<{ records: { uri: string; cid: string; value: unknown }[]; cursor?: string }>(
        session,
        'com.atproto.repo.listRecords',
        { repo: did, collection: CANVAS_COLLECTION, limit: 100, cursor },
      );
      out.push(...res.records.map((r) => ({ rkey: rkeyOf(r.uri), cid: r.cid, value: r.value })));
      if (!res.cursor || res.records.length === 0) break;
      cursor = res.cursor;
    }
    return out;
  },
  async get({ session, did }: Ctx, rkey: string): Promise<StoredCanvas> {
    const res = await xrpcGet<{ cid?: string; value: unknown }>(session, 'com.atproto.repo.getRecord', {
      repo: did,
      collection: CANVAS_COLLECTION,
      rkey,
    });
    return { rkey, cid: res.cid, value: res.value };
  },
  async put({ session, did }: Ctx, rkey: string, record: unknown, swap?: string | null): Promise<string | undefined> {
    const res = await xrpcPost<{ cid: string }>(session, 'com.atproto.repo.putRecord', {
      repo: did,
      collection: CANVAS_COLLECTION,
      rkey,
      record,
      ...(swap !== undefined ? { swapRecord: swap } : {}),
    });
    return res.cid;
  },
  async delete({ session, did }: Ctx, rkey: string) {
    await xrpcPost(session, 'com.atproto.repo.deleteRecord', { repo: did, collection: CANVAS_COLLECTION, rkey });
  },
};

// --- private: com.atproto.space.* in your personal epsilon space -------------

async function createSpace({ session, did }: Ctx) {
  try {
    await xrpcPost(session, 'com.atproto.space.createSpace', {
      spaceType: CANVAS_SPACE,
      skey: CANVAS_SPACE_KEY,
      policy: { $type: 'com.atproto.personalspace.policy' },
    });
  } catch (err) {
    // Another tab got there first.
    if (!(err instanceof XrpcError && err.error === 'SpaceAlreadyExists')) throw err;
  }
}

const space = {
  async list(ctx: Ctx): Promise<StoredCanvas[]> {
    const out: StoredCanvas[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      let res: { records: { rkey: string; cid?: string; value?: unknown }[]; cursor?: string };
      try {
        res = await xrpcGet(ctx.session, 'com.atproto.space.listRecords', {
          space: canvasSpace(ctx.did),
          repo: ctx.did,
          collection: CANVAS_COLLECTION,
          limit: 100,
          cursor,
        });
      } catch (err) {
        // No space yet: nobody has made a private canvas, so there are none.
        if (isSpaceMissing(err)) return out;
        throw err;
      }
      out.push(...res.records.filter((r) => r.value).map((r) => ({ rkey: r.rkey, cid: r.cid, value: r.value })));
      if (!res.cursor || res.records.length === 0) break;
      cursor = res.cursor;
    }
    return out;
  },
  async get(ctx: Ctx, rkey: string): Promise<StoredCanvas> {
    const res = await xrpcGet<{ cid?: string; value: unknown }>(ctx.session, 'com.atproto.space.getRecord', {
      space: canvasSpace(ctx.did),
      repo: ctx.did,
      collection: CANVAS_COLLECTION,
      rkey,
    });
    return { rkey, cid: res.cid, value: res.value };
  },
  // Spaces have no swapRecord in the alpha, so private writes are last-write-wins.
  async put(ctx: Ctx, rkey: string, record: unknown, _swap?: string | null): Promise<string | undefined> {
    const write = () =>
      xrpcPost<{ cid: string }>(ctx.session, 'com.atproto.space.putRecord', {
        space: canvasSpace(ctx.did),
        repo: ctx.did,
        collection: CANVAS_COLLECTION,
        rkey,
        record,
      });
    try {
      return (await write()).cid;
    } catch (err) {
      if (!isSpaceMissing(err)) throw err;
      await createSpace(ctx);
      return (await write()).cid;
    }
  },
  async delete(ctx: Ctx, rkey: string) {
    await xrpcPost(ctx.session, 'com.atproto.space.deleteRecord', {
      space: canvasSpace(ctx.did),
      repo: ctx.did,
      collection: CANVAS_COLLECTION,
      rkey,
    });
  },
};

// --- shared: your layer in a canvas's own member space ---------------------------

/** Whose space each shared canvas you know of is in, by rkey (a TID, so they don't collide). */
export const sharedAuthority = new Map<string, string>();

function authorityOf(rkey: string): string {
  const a = sharedAuthority.get(rkey);
  if (!a) throw new Error('That shared canvas isn’t known here. Open it from its link again.');
  return a;
}

const shared = {
  async list(ctx: Ctx): Promise<StoredCanvas[]> {
    // One space per rkey: the first one known keeps it (see openShared).
    const found = (await listShared(ctx)).filter((f) => {
      const known = sharedAuthority.get(f.rkey);
      if (known && known !== f.authority) return false;
      sharedAuthority.set(f.rkey, f.authority);
      return true;
    });
    return found.map((f) => ({ rkey: f.rkey, value: f.value }));
  },
  /** Your own layer only: the whole canvas is read with every member's (store.svelte.ts). */
  async get(ctx: Ctx, rkey: string): Promise<StoredCanvas> {
    const own = await getOwnLayer(ctx, authorityOf(rkey), rkey);
    if (!own) throw new XrpcError(404, 'RecordNotFound', 'You have no layer in that shared canvas');
    return { rkey, cid: own.cid, value: own.value };
  },
  // A space has no swapRecord, and your layer is yours alone: last write wins.
  async put(ctx: Ctx, rkey: string, record: unknown, _swap?: string | null): Promise<string | undefined> {
    return putOwnLayer(ctx, authorityOf(rkey), rkey, record);
  },
  /** Yours: the space goes, with everyone's layers. Someone else's: you leave it. */
  async delete(ctx: Ctx, rkey: string) {
    const authority = authorityOf(rkey);
    if (authority === ctx.did) await deleteSharedSpace(ctx, rkey);
    else await deleteOwnLayer(ctx, authority, rkey);
  },
};

export const storage: Record<Visibility, typeof space> = { private: space, public: repo, shared };
