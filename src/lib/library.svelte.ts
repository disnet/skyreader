/**
 * What you can bring onto a canvas: your Bluesky posts, your Semble library
 * and your Skyreader saves and highlights. Kept here rather than in the
 * library panel so quick search can find things too, panel open or not.
 */

import { auth } from './atproto/auth.svelte';
import { seed } from './canvas/resolve.svelte';
import { listAuthorPosts, listLikes, type Like, type PostSummary } from './sources/bluesky';
import { loadSembleLibrary, type SembleLibrary } from './sources/semble';
import {
  listHighlights,
  listSaves,
  SpacesError,
  type MarginNoteValue,
  type SavedValue,
  type SpaceItem,
} from './sources/skyreader';

export const library = $state<{
  posts: PostSummary[];
  postCursor: string | undefined;
  postsLoading: boolean;
  postsError: string | null;
  likes: Like[];
  likeCursor: string | undefined;
  likesLoading: boolean;
  likesError: string | null;
  semble: SembleLibrary | null;
  sembleLoading: boolean;
  sembleError: string | null;
  saves: SpaceItem<SavedValue>[];
  highlights: SpaceItem<MarginNoteValue>[];
  skyLoading: boolean;
  skyError: string | null;
}>({
  posts: [],
  postCursor: undefined,
  postsLoading: false,
  postsError: null,
  likes: [],
  likeCursor: undefined,
  likesLoading: false,
  likesError: null,
  semble: null,
  sembleLoading: false,
  sembleError: null,
  saves: [],
  highlights: [],
  skyLoading: false,
  skyError: null,
});

let postsFor: string | null = null;
let likesFor: string | null = null;
let skyFor: string | null = null;

function signedIn() {
  return auth.current.status === 'signedIn' ? auth.current : null;
}

function message(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

export async function morePosts() {
  const me = signedIn();
  if (!me || library.postsLoading) return;
  library.postsLoading = true;
  library.postsError = null;
  try {
    const page = await listAuthorPosts(me.did, library.postCursor);
    for (const p of page.posts) seed(p.uri, { type: 'post', post: p });
    library.posts = [...library.posts, ...page.posts];
    library.postCursor = page.posts.length ? page.cursor : undefined;
  } catch (err) {
    library.postsError = message(err);
  } finally {
    library.postsLoading = false;
  }
}

export async function moreLikes() {
  const me = signedIn();
  if (!me || library.likesLoading) return;
  library.likesLoading = true;
  library.likesError = null;
  try {
    const page = await listLikes(me.did, library.likeCursor);
    for (const l of page.likes) seed(l.post.uri, { type: 'post', post: l.post });
    const seen = new Set(library.likes.map((l) => l.post.uri));
    library.likes = [...library.likes, ...page.likes.filter((l) => !seen.has(l.post.uri))];
    library.likeCursor = page.cursor;
  } catch (err) {
    library.likesError = message(err);
  } finally {
    library.likesLoading = false;
  }
}

export async function loadSemble() {
  const me = signedIn();
  if (!me || library.sembleLoading) return;
  library.sembleLoading = true;
  library.sembleError = null;
  try {
    const lib = await loadSembleLibrary(me.did);
    for (const [uri, card] of lib.cards) seed(uri, { type: 'card', card });
    for (const c of lib.collections) seed(c.uri, { type: 'collection', name: c.name, description: c.description });
    library.semble = lib;
  } catch (err) {
    library.sembleError = message(err);
  } finally {
    library.sembleLoading = false;
  }
}

let skyLoad: Promise<void> | null = null;

/** Load your Skyreader saves and highlights. Calls while a load is running share it. */
export function loadSkyreader(): Promise<void> {
  const me = signedIn();
  if (!me || !me.skyreader) return Promise.resolve();
  if (skyLoad) return skyLoad;
  skyFor = me.did;
  library.skyLoading = true;
  library.skyError = null;
  skyLoad = (async () => {
    try {
      const [s, h] = await Promise.all([listSaves(me.session), listHighlights(me.session)]);
      for (const item of s) seed(item.uri, { type: 'save', save: item.value });
      for (const item of h) seed(item.uri, { type: 'highlight', note: item.value });
      library.saves = s;
      library.highlights = h;
    } catch (err) {
      library.skyError =
        err instanceof SpacesError && err.code === 'forbidden' ? `${err.message} Try connecting Skyreader again.` : message(err);
    } finally {
      library.skyLoading = false;
      skyLoad = null;
    }
  })();
  return skyLoad;
}

/** Load a source the first time it's needed for the signed-in account. */
export function ensureLoaded(source: 'bluesky' | 'likes' | 'semble' | 'skyreader') {
  const me = signedIn();
  if (!me) return;
  if (source === 'likes' && likesFor !== me.did) {
    likesFor = me.did;
    void moreLikes();
  }
  if (source === 'bluesky' && postsFor !== me.did) {
    postsFor = me.did;
    void morePosts();
  } else if (source === 'semble' && !library.semble && !library.sembleError) {
    void loadSemble();
  } else if (source === 'skyreader' && me.skyreader && skyFor !== me.did) {
    void loadSkyreader();
  }
}
