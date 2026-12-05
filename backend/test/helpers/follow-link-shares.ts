// A reader's follows-link shares live in their FollowLinksPoller's storage;
// these reach into it for tests that seed shares or check what was stored.

import { env, runInDurableObject } from 'cloudflare:test';
import { followLinksPollerStub } from '../../src/services/follow-links-store';
import type { FollowLinksPoller } from '../../src/durable-objects/follow-links-poller';
import type { ShareStore, StoredShare } from '../../src/services/follow-links-shares';

/** Run `fn` against the reader's share store, inside their poller. */
export function withShares<T>(did: string, fn: (store: ShareStore) => T): Promise<T> {
  return runInDurableObject(followLinksPollerStub(env, did), (instance: FollowLinksPoller) =>
    fn(instance.storeFor())
  );
}

/** Store shares as they are, skipping the move out of D1 (there's nothing to move in a test). */
export function seedShares(did: string, rows: Partial<StoredShare>[]): Promise<void> {
  return withShares(did, (store) => {
    store.setMeta('imported', '1');
    store.insertStored(rows);
  });
}

/** Run raw SQL in the reader's poller, for a test that needs to age or inspect a row. */
export function sharesSql(did: string, query: string, ...params: unknown[]) {
  return runInDurableObject(followLinksPollerStub(env, did), (_instance, state) =>
    state.storage.sql.exec(query, ...params).toArray()
  );
}

/** Forget the reader's shares, and that they were ever moved out of D1. */
export async function clearShares(did: string): Promise<void> {
  await sharesSql(did, 'DELETE FROM shares');
  await sharesSql(did, 'DELETE FROM meta');
}
