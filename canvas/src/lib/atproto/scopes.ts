/**
 * What Canvas asks your PDS for.
 *
 * Sign-in asks for the base: your own canvases, in your private canvas space,
 * and read access to Skyreader's private Spaces (saves and highlights), so the
 * library has them from the first visit. A PDS that refuses `space:` scopes
 * can't break sign-in: it falls back to signing in alone (auth.svelte.ts).
 *
 * Bluesky posts and Semble records are public, so reading them needs no scope.
 * Writing Semble connections is asked for the first time you share one, and
 * changing your Semble collections the first time you add to or remove from one.
 */

import {
  CANVAS_COLLECTION,
  CANVAS_SPACE,
  CANVAS_SPACE_KEY,
  MARGIN_NOTE,
  SEMBLE_CARD,
  SEMBLE_COLLECTION_LINK,
  SEMBLE_CONNECTION,
  SHARED_SPACE,
  SKYREADER_HIGHLIGHT_META,
  SKYREADER_HIGHLIGHTS_SPACE,
  SKYREADER_SAVED,
  SKYREADER_SAVED_SPACE,
  SKYREADER_SPACE_KEY,
} from '../nsid';

/**
 * Signing in at all. Canvases are never written to your public repo, so this
 * asks for no `repo:` access; it's what's left when a PDS refuses Spaces.
 */
export const SIGN_IN_SCOPES = ['atproto'];

/**
 * Your canvases: your personal canvas space, which the app may create
 * (`manage=create`) and read and write. Needs the published space declaration
 * (lexicons/app/skyreader/space/canvases.json at the monorepo root), or the
 * auth server refuses it.
 */
export const PRIVATE_CANVAS_SCOPE = `space:${CANVAS_SPACE}?skey=${CANVAS_SPACE_KEY}&collection=${CANVAS_COLLECTION}&manage=create`;

/** Read-only grants on Skyreader's saved-space and highlights-space, same shape Skyreader asks for. */
export const SKYREADER_SCOPES = [
  `space:${SKYREADER_SAVED_SPACE}?skey=${SKYREADER_SPACE_KEY}&collection=${SKYREADER_SAVED}&action=read`,
  `space:${SKYREADER_HIGHLIGHTS_SPACE}?skey=${SKYREADER_SPACE_KEY}&collection=${MARGIN_NOTE}&collection=${SKYREADER_HIGHLIGHT_META}&action=read`,
];

/** What sign-in asks for: your canvases, and reading your Skyreader saves and highlights. */
export const BASE_SCOPES = [...SIGN_IN_SCOPES, PRIVATE_CANVAS_SCOPE, ...SKYREADER_SCOPES];

/** Sharing a connection to Semble: writing network.cosmik.connection records in your repo. */
export const SEMBLE_SCOPES = [`repo:${SEMBLE_CONNECTION}`];

/**
 * Changing your Semble collections: the links that put a card in one, and the
 * card itself when what you add isn't one of your Semble cards yet (as Semble
 * does). Asked for the first time you add to or remove from a collection.
 */
export const SEMBLE_COLLECTION_SCOPES = [`repo:${SEMBLE_COLLECTION_LINK}`, `repo:${SEMBLE_CARD}?action=create&action=delete`];

/**
 * Shared canvases: a member space per canvas. Any authority, because you write
 * your layer into spaces other people own; create, update (members) and delete
 * for the ones you share. Asked for the first time you share a canvas or open
 * a link to one.
 */
export const SHARED_SCOPES = [`space:${SHARED_SPACE}?authority=*&collection=${CANVAS_COLLECTION}&manage=create&manage=update&manage=delete`];

/**
 * Making highlights and notes in a save's text: writing Margin notes into
 * Skyreader's highlights-space, which Skyreader reads back as highlights of its
 * own. The same grant Skyreader asks for itself, so the auth server already
 * knows its shape. Asked for the first time you highlight.
 */
export const HIGHLIGHT_WRITE_SCOPES = [
  `space:${SKYREADER_HIGHLIGHTS_SPACE}?skey=${SKYREADER_SPACE_KEY}&collection=${MARGIN_NOTE}&collection=${SKYREADER_HIGHLIGHT_META}&manage=create`,
];

/**
 * Making a highlight public: a copy of its note as an `at.margin.note` in your
 * public repo, where Margin and anyone else can read it. The same record
 * Skyreader writes when you publish a highlight there. Asked for the first time
 * you make one public.
 */
export const MARGIN_PUBLISH_SCOPES = [`repo:${MARGIN_NOTE}`];

/** The ceiling, published in the client metadata: every request must fit inside it. */
export const ALL_SCOPES = [...BASE_SCOPES, ...SEMBLE_SCOPES, ...SEMBLE_COLLECTION_SCOPES, ...SHARED_SCOPES, ...HIGHLIGHT_WRITE_SCOPES, ...MARGIN_PUBLISH_SCOPES];

export const scopeString = (scopes: string[]) => scopes.join(' ');

/**
 * Whether a granted scope string covers Skyreader. A PDS may hand back a space
 * grant reworded (expanded collections, reordered params), so this looks for a
 * space grant on each space type rather than comparing strings.
 */
export function grantsSkyreader(granted: string | undefined): boolean {
  return hasSpaceGrant(granted, SKYREADER_SAVED_SPACE) && hasSpaceGrant(granted, SKYREADER_HIGHLIGHTS_SPACE);
}

function hasSpaceGrant(granted: string | undefined, type: string): boolean {
  if (!granted) return false;
  return granted
    .split(/\s+/)
    .some((p) => p === 'space:*' || p.startsWith('space:*?') || p === `space:${type}` || p.startsWith(`space:${type}?`));
}

/** Whether a granted scope string lets the session write `collection` in your repo (`repo:*` or a repo grant naming it). */
function grantsRepo(granted: string | undefined, collection: string): boolean {
  if (!granted) return false;
  return granted.split(/\s+/).some((p) => {
    if (p === 'repo:*' || p.startsWith('repo:*?')) return true;
    if (p === `repo:${collection}` || p.startsWith(`repo:${collection}?`)) return true;
    // repo?collection=a&collection=b
    if (!p.startsWith('repo?')) return false;
    return new URLSearchParams(p.slice(5)).getAll('collection').some((c) => c === collection || c === '*');
  });
}

/** Whether the session can write Semble connections. */
export const grantsSemble = (granted: string | undefined) => grantsRepo(granted, SEMBLE_CONNECTION);

/** Whether the session can add to and remove from your Semble collections. */
export const grantsSembleCollections = (granted: string | undefined) =>
  grantsRepo(granted, SEMBLE_COLLECTION_LINK) && grantsRepo(granted, SEMBLE_CARD);

/** Whether the session can publish highlights as Margin notes in your repo. */
export const grantsMarginPublish = (granted: string | undefined) => grantsRepo(granted, MARGIN_NOTE);

/**
 * Whether the session can write Margin notes into Skyreader's highlights-space:
 * a grant on that space (or any space) that isn't limited to reading, and whose
 * collections, if it names any, include Margin's notes.
 */
export function grantsHighlightWrites(granted: string | undefined): boolean {
  if (!granted) return false;
  return granted.split(/\s+/).some((p) => {
    const [res, query = ''] = p.split('?');
    if (res !== 'space:*' && res !== `space:${SKYREADER_HIGHLIGHTS_SPACE}`) return false;
    const params = new URLSearchParams(query);
    const actions = params.getAll('action');
    if (actions.length && !actions.includes('create')) return false;
    const collections = params.getAll('collection');
    return !collections.length || collections.some((c) => c === MARGIN_NOTE || c === '*');
  });
}

/** Whether the session can share canvases and open ones shared with you. */
export function grantsSharing(granted: string | undefined): boolean {
  return hasSpaceGrant(granted, SHARED_SPACE);
}

/** Whether the session can keep canvases in your private space. */
export function grantsPrivateCanvases(granted: string | undefined): boolean {
  return hasSpaceGrant(granted, CANVAS_SPACE);
}
