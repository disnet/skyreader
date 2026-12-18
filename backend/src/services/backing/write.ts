/**
 * External-backed saves — Phase 3/4 WRITE path (adopt).
 *
 * When backing is on, a save creates a membership in the user's foreign collection
 * instead of the app.skyreader.feed.saved export, and an unsave removes that
 * membership (never the item). Shapes are extracted from the proven handlers in
 * routes/integrations.ts. See docs/plans/EXTERNAL_BACKED_SAVES_PLAN.md (Phases 3-4).
 *
 * Two foreign-record realities shape this:
 *  - SEMBLE is sequential: the collectionLink carries a strongRef to the card
 *    ({uri, cid}), and the card cid isn't known until the card is written — so we
 *    can't batch both in one applyWrites. Card first, then link; if the link fails,
 *    we clean up the orphan card, and when the cleanup fails too (a PDS refusing
 *    writes for its rate limit refuses both) the error names the card, so a
 *    retry can link it (`reuseCardUri`) instead of writing another.
 *  - MARGIN is atomic: collectionItem.annotation is a flat at-uri string (no cid),
 *    and the note's uri is derivable from the rkey we pick — so both records go in
 *    one applyWrites batch.
 *
 * Margin lexicon note: Margin's own saves are `community.lexicon.bookmarks.bookmark`
 * records (the shared bookmark lexicon kipclip and others write too), filed into
 * its collections by at.margin.collectionItem. Skyreader writes the same when the
 * session holds BOOKMARK_SCOPES, and otherwise the older at.margin.note
 * (motivation 'bookmarking'), which Margin still shows. See `marginSaveItem`. Both
 * shapes read back the same (read.ts).
 */

import { pageDoi } from '../paper-doi';
import { generateTid } from '../../utils/tid';
import { parseAtUri } from '../../utils/canonical-url';
import { isRecordNotFound, type PDSClient } from '../pds-client';
import { grantsScopes } from '../scope-check';
import { BOOKMARK_SCOPES } from '../../config/scopes';
import type { BackingProviderName } from './read';
import { publicExcerpt } from '../../utils/html-text';

const SEMBLE_CARD = 'network.cosmik.card';
const SEMBLE_LINK = 'network.cosmik.collectionLink';
const SEMBLE_COLLECTION = 'network.cosmik.collection';
const MARGIN_NOTE = 'at.margin.note';
const COMMUNITY_BOOKMARK = 'community.lexicon.bookmarks.bookmark';

/**
 * The item record a Margin save is written as: a community bookmark when the
 * session may write one (Margin's own shape for saves, readable by every app
 * using the shared bookmark lexicon), else an at.margin.note with motivation
 * 'bookmarking', the shape sessions from before the bookmark scope can write.
 *
 * A bookmark carries no title: Margin fetches its own. A note carries the title,
 * and no body, since on Margin a note's body is the reader's own words and a
 * save carries none.
 */
export function marginSaveItem(
  pds: PDSClient,
  url: string,
  title?: string
): { collection: string; record: Record<string, unknown> } {
  const createdAt = new Date().toISOString();
  if (grantsScopes(pds.grantedScopes, BOOKMARK_SCOPES, pds.did)) {
    return {
      collection: COMMUNITY_BOOKMARK,
      record: { $type: COMMUNITY_BOOKMARK, subject: url, createdAt },
    };
  }
  return {
    collection: MARGIN_NOTE,
    record: {
      $type: MARGIN_NOTE,
      motivation: 'bookmarking',
      target: { source: url, ...(title ? { title } : {}) },
      tags: [],
      generator: { name: 'Skyreader', homepage: 'https://skyreader.app' },
      createdAt,
    },
  };
}
const MARGIN_ITEM = 'at.margin.collectionItem';
const MARGIN_COLLECTION = 'at.margin.collection';

/** Everything createMember needs about a save to project it into a collection. */
export interface CreateMemberInput {
  /** the web URL keyed on (article URL, or a document's resolved blogs URL) */
  url: string;
  title?: string;
  description?: string;
  author?: string;
  publishedAt?: string;
  /** a native atproto record this save points at (a document's recordUri) — Semble
   *  stashes it in card metadata for an at:// round-trip; Margin keeps it D1-side. */
  canonicalAtUri?: string;
  /** the DOI the page declared, for the card's metadata.doi (pageDoi) */
  doi?: string | null;
}

/** The two foreign at-uris we record for a member: the item, and the membership. */
export interface MemberHandles {
  /** card / note — the item record (never deleted on unsave) */
  itemUri: string;
  /** collectionLink / collectionItem — the membership (deleted on unsave) */
  linkUri: string;
}

export class BackingWriteError extends Error {
  constructor(
    message: string,
    /** A card written but left unlinked, which a retry can reuse. */
    readonly strayCardUri?: string
  ) {
    super(message);
  }
}

/** Semble's `accessType`: OPEN lets anyone add to the collection, CLOSED keeps
 *  additions to the owner and listed collaborators. Margin has no equivalent. */
export type SembleAccessType = 'OPEN' | 'CLOSED';

export interface CreateCollectionOptions {
  /** Semble-only; ignored for Margin, whose lexicon has no access field. */
  accessType?: SembleAccessType;
  /** Semble-only; the curator's blurb, shown on the collection and on a room. */
  description?: string;
}

/**
 * Create a new collection record — a backing collection ("Skyreader Queue" by
 * default) or a reading room. Record shapes confirmed against live records
 * (2026-06-18):
 *  - network.cosmik.collection: { name, description?, createdAt, updatedAt, accessType, collaborators }
 *  - at.margin.collection:      { name, createdAt, icon }
 * Returns the new collection's at-uri.
 */
export async function createCollection(
  pds: PDSClient,
  provider: BackingProviderName,
  name: string,
  opts: CreateCollectionOptions = {}
): Promise<{ uri: string }> {
  const rkey = generateTid();
  const nowIso = new Date().toISOString();
  const collection = provider === 'semble' ? SEMBLE_COLLECTION : MARGIN_COLLECTION;
  const record =
    provider === 'semble'
      ? {
          $type: SEMBLE_COLLECTION,
          name,
          // Absent, not empty: a blank description would render as an empty line.
          ...(opts.description ? { description: opts.description } : {}),
          accessType: opts.accessType ?? 'CLOSED',
          collaborators: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      : {
          $type: MARGIN_COLLECTION,
          name,
          icon: 'icon:folder',
          createdAt: nowIso,
        };
  const res = await pds.putRecord(collection, rkey, record);
  if (!res.success) throw new BackingWriteError(`collection create failed: ${res.error}`);
  return { uri: res.data.uri };
}

/**
 * Existing collection names in the user's repo for this provider. Used at enable time
 * to avoid creating a second collection that collides with one the user already has
 * (e.g. a prior "Skyreader Saves" left behind by toggling backing off then on).
 * Best-effort: a list failure returns [] so enable still proceeds with the default name.
 */
export async function listCollectionNames(
  pds: PDSClient,
  provider: BackingProviderName
): Promise<string[]> {
  const collection = provider === 'semble' ? SEMBLE_COLLECTION : MARGIN_COLLECTION;
  const res = await pds.listAllRecords<{ name?: string }>(collection, { maxPages: 5 });
  if (!res.success) {
    console.error(`[backing] could not list ${collection} for dedup:`, res.error);
    return [];
  }
  return res.data
    .map((r) => r.value.name)
    .filter((n): n is string => typeof n === 'string' && n.trim() !== '');
}

/**
 * Create the foreign item + membership records for a save in the given collection.
 * Returns the two at-uris to persist in backed_collection_members.
 */
export async function createMember(
  pds: PDSClient,
  did: string,
  provider: BackingProviderName,
  collectionUri: string,
  input: CreateMemberInput,
  options: CreateMemberOptions = {}
): Promise<MemberHandles> {
  return provider === 'semble'
    ? createSembleMember(pds, did, collectionUri, input, options)
    : createMarginMember(pds, did, collectionUri, input);
}

export interface CreateMemberOptions {
  /** The collection's current cid, when the caller already resolved it publicly.
   *  Required for a collection in SOMEONE ELSE'S repo (an open reading room): the
   *  membership record still goes in our own repo, but its strongRef points at a
   *  record `pds.getRecord` — which only ever reads the session's own repo —
   *  cannot see. */
  collectionCid?: string;
  /** Semble: a card an earlier attempt wrote but couldn't link. Linked instead of
   *  writing a new card, if it's still in the repo. */
  reuseCardUri?: string;
}

async function createSembleMember(
  pds: PDSClient,
  did: string,
  collectionUri: string,
  input: CreateMemberInput,
  options: CreateMemberOptions
): Promise<MemberHandles> {
  // collectionLink.collection is a strongRef — resolve the collection's current cid.
  const collectionCid = options.collectionCid ?? (await resolveCid(pds, did, collectionUri));
  if (!collectionCid) throw new BackingWriteError('could not resolve backing collection cid');

  const metadata: Record<string, string> = {};
  if (input.title) metadata.title = input.title;
  const description = input.description ? publicExcerpt(input.description) : '';
  if (description) metadata.description = description;
  if (input.author) metadata.author = input.author;
  if (input.publishedAt) metadata.publishedDate = input.publishedAt;
  // Stash a canonical at:// peer identifier (documents) so atproto-aware apps can
  // round-trip to the native record. content.url stays the web URL for the graph.
  if (input.canonicalAtUri) metadata.skyreaderRecord = input.canonicalAtUri;
  const doi = pageDoi(input.url, input.doi);
  if (doi) metadata.doi = doi;

  const reused = options.reuseCardUri ? await currentRecord(pds, options.reuseCardUri) : null;
  const cardRkey = reused ? parseAtUri(reused.uri)!.rkey : generateTid();
  let cardRef: { uri: string; cid: string };
  if (reused) {
    cardRef = reused;
  } else {
    const card = {
      $type: SEMBLE_CARD,
      type: 'URL',
      content: {
        url: input.url,
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      },
      url: input.url,
      createdAt: new Date().toISOString(),
    };
    const cardRes = await pds.putRecord(SEMBLE_CARD, cardRkey, card);
    if (!cardRes.success) throw new BackingWriteError(`card write failed: ${cardRes.error}`);
    cardRef = { uri: cardRes.data.uri, cid: cardRes.data.cid };
  }

  const linkRkey = generateTid();
  const link = {
    $type: SEMBLE_LINK,
    collection: { uri: collectionUri, cid: collectionCid },
    card: cardRef,
    addedBy: did,
    addedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
  const linkRes = await pds.putRecord(SEMBLE_LINK, linkRkey, link);
  if (!linkRes.success) {
    // Clean up the orphan card so a failed link doesn't litter the repo (and so a
    // retry doesn't accumulate duplicate cards). If that's refused too, name the
    // card so the caller can link it next time: but only after a definite refusal
    // (a 4xx), since a link lost to a timeout or a 5xx may have been written.
    const deleted = await pds.deleteRecord(SEMBLE_CARD, cardRkey).catch(() => null);
    const refused = linkRes.status !== undefined && linkRes.status >= 400 && linkRes.status < 500;
    throw new BackingWriteError(
      `collectionLink write failed: ${linkRes.error}`,
      refused && !deleted?.success ? cardRef.uri : undefined
    );
  }

  return { itemUri: cardRef.uri, linkUri: linkRes.data.uri };
}

async function createMarginMember(
  pds: PDSClient,
  did: string,
  collectionUri: string,
  input: CreateMemberInput
): Promise<MemberHandles> {
  // annotation is a flat at-uri string and the note's uri is derivable from its
  // rkey, so both records create atomically in one applyWrites batch.
  // No description anywhere: on Margin a note's body is the reader's own words,
  // and writing the article's description there showed it (for a full-text feed,
  // the whole article) as the reader's comment.
  const noteRkey = generateTid();
  const itemRkey = generateTid();
  const item = marginSaveItem(pds, input.url, input.title);
  const noteUri = `at://${did}/${item.collection}/${noteRkey}`;
  const collectionItem = {
    $type: MARGIN_ITEM,
    collection: collectionUri,
    annotation: noteUri,
    createdAt: new Date().toISOString(),
  };

  const res = await pds.applyWrites([
    {
      $type: 'com.atproto.repo.applyWrites#create',
      collection: item.collection,
      rkey: noteRkey,
      value: item.record,
    },
    {
      $type: 'com.atproto.repo.applyWrites#create',
      collection: MARGIN_ITEM,
      rkey: itemRkey,
      value: collectionItem,
    },
  ]);
  if (!res.success) throw new BackingWriteError(`margin applyWrites failed: ${res.error}`);

  // applyWrites returns results in op order: [note, collectionItem].
  const itemUri = res.data.results[0]?.uri ?? noteUri;
  const linkUri = res.data.results[1]?.uri ?? `at://${did}/${MARGIN_ITEM}/${itemRkey}`;
  return { itemUri, linkUri };
}

/**
 * Remove a save's membership from the collection — the link/item record ONLY, never
 * the card/note item. The item is a shared object that may belong to other
 * collections or carry annotations made elsewhere; unsave = leave the collection.
 */
export async function removeMember(
  pds: PDSClient,
  provider: BackingProviderName,
  handles: { linkUri: string }
): Promise<void> {
  const ref = parseAtUri(handles.linkUri);
  if (!ref) throw new BackingWriteError(`bad membership uri: ${handles.linkUri}`);
  const res = await pds.deleteRecord(ref.collection, ref.rkey);
  if (!res.success) throw new BackingWriteError(`membership delete failed: ${res.error}`);
}

/**
 * A stray card in the user's own repo, with its current cid; null when it's gone.
 * Any other failure throws, still naming the card, so a hiccup doesn't swap a
 * stray card for a new one and lose track of it.
 */
async function currentRecord(
  pds: PDSClient,
  uri: string
): Promise<{ uri: string; cid: string } | null> {
  const ref = parseAtUri(uri);
  if (!ref) return null;
  const res = await pds.getRecord(ref.collection, ref.rkey);
  if (res.success) return { uri, cid: res.data.cid };
  if (isRecordNotFound(res)) return null;
  throw new BackingWriteError(`stray card read failed: ${res.error}`, uri);
}

/** Resolve a record's current cid via the user's own repo (for the collection
 *  strongRef). The backing collection lives in the user's repo, so getRecord —
 *  which targets the session's own did — is correct. */
async function resolveCid(pds: PDSClient, _did: string, uri: string): Promise<string | null> {
  const ref = parseAtUri(uri);
  if (!ref) return null;
  const res = await pds.getRecord(ref.collection, ref.rkey);
  return res.success ? res.data.cid : null;
}
