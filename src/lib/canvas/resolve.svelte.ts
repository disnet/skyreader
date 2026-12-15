/**
 * What a node shows. Nodes store only an address; this reads the record it
 * points to, live, and caches the result for the session. Importers seed the
 * cache with what they already fetched so a drop draws immediately.
 */

import { SvelteMap } from 'svelte/reactivity';
import { getPublicRecord } from '../atproto/identity';
import { parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import { auth } from '../atproto/auth.svelte';
import { BSKY_POST, MARGIN_NOTE, SEMBLE_CARD, SEMBLE_COLLECTION, SKYREADER_SAVED } from '../nsid';
import { canonicalPostUri, getPost, type PostSummary } from '../sources/bluesky';
import {
  summarizeCard,
  type CardSummary,
  type SembleCardValue,
  type SembleCollectionValue,
} from '../sources/semble';
import { getSpaceRecord, type MarginNoteValue, type SavedValue } from '../sources/skyreader';

export type View =
  | { type: 'post'; post: PostSummary }
  | { type: 'card'; card: CardSummary }
  | { type: 'collection'; name: string; description?: string }
  | { type: 'save'; save: SavedValue }
  | { type: 'highlight'; note: MarginNoteValue }
  | { type: 'record'; collection: string; value: Record<string, unknown> };

export type Resolved =
  | { state: 'loading' }
  | { state: 'error'; message: string; needsSkyreader?: boolean }
  | { state: 'ok'; view: View };

const cache = new SvelteMap<string, Resolved>();

export function seed(uri: string, view: View) {
  cache.set(uri, { state: 'ok', view });
}

export function resolved(uri: string): Resolved {
  const hit = cache.get(uri);
  if (hit) return hit;
  // Mark first so a re-render while loading doesn't fetch twice.
  const loading: Resolved = { state: 'loading' };
  queueMicrotask(() => {
    if (cache.get(uri) === undefined) {
      cache.set(uri, loading);
      load(uri).then(
        (view) => cache.set(uri, { state: 'ok', view }),
        (err) =>
          cache.set(uri, {
            state: 'error',
            message: err instanceof Error ? err.message : String(err),
            needsSkyreader: err instanceof NeedsSkyreader,
          }),
      );
    }
  });
  return loading;
}

/** Forget failed lookups, e.g. after connecting Skyreader. */
export function retryFailed() {
  for (const [uri, r] of cache) if (r.state === 'error') cache.delete(uri);
}

class NeedsSkyreader extends Error {}

async function load(uri: string): Promise<View> {
  const space = parseSpaceRecordUri(uri);
  if (space) {
    const state = auth.current;
    if (state.status !== 'signedIn' || !state.skyreader) throw new NeedsSkyreader('Connect Skyreader to show this');
    if (space.authority !== state.did) throw new Error('This is in someone else’s private space');
    if (space.collection === SKYREADER_SAVED) {
      const rec = await getSpaceRecord<SavedValue>(state.session, uri);
      return { type: 'save', save: rec.value };
    }
    if (space.collection === MARGIN_NOTE) {
      const rec = await getSpaceRecord<MarginNoteValue>(state.session, uri);
      return { type: 'highlight', note: rec.value };
    }
    const rec = await getSpaceRecord<Record<string, unknown>>(state.session, uri);
    return { type: 'record', collection: space.collection, value: rec.value };
  }

  const at = parseAtUri(uri);
  if (!at) throw new Error('Unrecognized address');
  switch (at.collection) {
    case BSKY_POST: {
      const post = await getPost(at.repo.startsWith('did:') ? uri : await canonicalPostUri(uri));
      if (!post) throw new Error('Post not found (deleted?)');
      return { type: 'post', post };
    }
    case SEMBLE_CARD: {
      const rec = await getPublicRecord<SembleCardValue>(uri);
      return { type: 'card', card: summarizeCard(rec) };
    }
    case SEMBLE_COLLECTION: {
      const rec = await getPublicRecord<SembleCollectionValue>(uri);
      return { type: 'collection', name: rec.value.name ?? 'Untitled collection', description: rec.value.description };
    }
    case MARGIN_NOTE: {
      const rec = await getPublicRecord<MarginNoteValue>(uri);
      return { type: 'highlight', note: rec.value };
    }
    default: {
      const rec = await getPublicRecord(uri);
      return { type: 'record', collection: at.collection, value: rec.value };
    }
  }
}
