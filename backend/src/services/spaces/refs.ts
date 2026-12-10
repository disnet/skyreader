/**
 * atproto Spaces — identifiers and constants for the saved-articles spike.
 *
 * Deliberately dependency-free (no Env, no D1, no Workers globals) so the same
 * module is importable from the standalone Node experiment in
 * `experiments/spaces-saves/`, which exercises this exact code against a real
 * spaces-capable PDS. See that directory's FINDINGS.md.
 */

/**
 * The space *type* NSID. A space type is just an NSID naming the modality of the
 * space. The space and record XRPCs need no lexicon document for it, but OAuth
 * does: a `space:` scope naming this type needs a published `type: "space"`
 * declaration, which is why the dev sign-in scope uses `space:*` for now
 * (FINDINGS.md finding 3).
 */
export const SAVED_SPACE_TYPE = 'app.skyreader.space.saved';

/** One saved-space per user, so the space key is constant. */
export const SAVED_SPACE_SKEY = 'self';

/**
 * The record collection inside the space. Same NSID the retired public-repo
 * export used — inside a permissioned repo it finally means what it says, so the
 * synthetic `record_uri` D1 already stores lines up with a record that exists.
 */
export const SAVED_COLLECTION = 'app.skyreader.feed.saved';

/** A capture of a save's body, kept beside the save in the saved-space (spaces/snapshots-sync.ts). */
export const SNAPSHOT_COLLECTION = 'app.skyreader.archive.snapshot';

/** A save's PDF or EPUB, kept beside the save in the saved-space when the reader turns it on (spaces/snapshots-sync.ts). */
export const FILE_COLLECTION = 'app.skyreader.archive.file';

/**
 * OAuth permission set that could be requested (as `include:<nsid>`) for space
 * access. Not requested: sign-in asks for the equivalent bare `space:` scope
 * instead (SAVED_SPACE_SCOPE in `config/scopes.ts`).
 */
export const SAVED_SPACE_PERMISSION_SET = 'app.skyreader.space.savedAccess';

/**
 * The subscriptions space: the reader's feed list, kept privately for readers
 * with Atmospheric sync off (services/spaces/subscription-store.ts). Same
 * collection the public sync writes, in a space of its own.
 */
export const SUBSCRIPTIONS_SPACE_TYPE = 'app.skyreader.space.subscriptions';
export const SUBSCRIPTIONS_SPACE_SKEY = 'self';
export const SUBSCRIPTIONS_COLLECTION = 'app.skyreader.feed.subscription';

/** The subscriptions space owned by (and hosted for) `did`. */
export function subscriptionsSpaceRef(did: string): string {
  return formatSpaceRef(did, SUBSCRIPTIONS_SPACE_TYPE, SUBSCRIPTIONS_SPACE_SKEY);
}

/** What tells a space URI apart from a public `at://` one. */
export const SPACE_URI_PREFIX = 'at:space/';

export interface SpaceRef {
  /** DID of the space authority. For a personal space this is the user's own DID. */
  authority: string;
  /** Space type NSID. */
  type: string;
  /** Space key. */
  skey: string;
  /** The canonical `at:space/…` reference. */
  uri: string;
}

/**
 * `at:space/{authority}/{type}/{skey}`: the space-ref string format since
 * `0.0.0-spaces-alpha-20261124235736` (proposals#146). It was
 * `at://{authority}/space/{type}/{skey}` before, which hosts now refuse.
 */
export function formatSpaceRef(authority: string, type: string, skey: string): string {
  return `${SPACE_URI_PREFIX}${authority}/${type}/${skey}`;
}

/** The saved-articles space owned by (and hosted for) `did`. */
export function savedSpaceRef(did: string): string {
  return formatSpaceRef(did, SAVED_SPACE_TYPE, SAVED_SPACE_SKEY);
}

/**
 * Parse a space-ref, returning null when it isn't one. New form only: the old
 * `at://…/space/…` form survives only inside alpha-era record values, and the
 * spike's records embed no space URIs.
 */
export function parseSpaceRef(uri: string): SpaceRef | null {
  const match = /^at:space\/(did:[^/]+)\/([^/]+)\/([^/]+)$/.exec(uri);
  if (!match) return null;
  return { authority: match[1], type: match[2], skey: match[3], uri };
}

/**
 * Address of a single record inside a space:
 * `at:space/{authority}/{type}/{skey}/{authorDid}/{collection}/{rkey}`.
 */
export function spaceRecordUri(
  space: string,
  authorDid: string,
  collection: string,
  rkey: string
): string {
  return `${space}/${authorDid}/${collection}/${rkey}`;
}

/**
 * The highlights space: each highlight as a plain `at.margin.note` (Margin's
 * lexicon, so any app that reads Margin notes can read it), with Skyreader's own
 * state in a sidecar record under the same key. See
 * docs/plans/SPACES_HIGHLIGHTS.md and services/spaces/highlights-sync.ts.
 */
export const HIGHLIGHTS_SPACE_TYPE = 'app.skyreader.space.highlights';
export const HIGHLIGHTS_SPACE_SKEY = 'self';
export const MARGIN_NOTE_COLLECTION = 'at.margin.note';
export const HIGHLIGHT_META_COLLECTION = 'app.skyreader.highlight.meta';

/** The highlights space owned by (and hosted for) `did`. */
export function highlightsSpaceRef(did: string): string {
  return formatSpaceRef(did, HIGHLIGHTS_SPACE_TYPE, HIGHLIGHTS_SPACE_SKEY);
}
