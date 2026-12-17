/**
 * Tangled (tangled.org), git hosting on atproto. Your repo holds your repos,
 * the issues you opened and the pull requests you sent, all public:
 *
 * - `sh.tangled.repo`: a repo you own, keyed by its name (older) or a TID with
 *   `name` inside. Carries the repo's own DID in `repoDid`.
 * - `org.tangled.repo.declaration`: Tangled's newer form, keyed by the repo's
 *   name, with only the repo's DID. Repos made lately have only this.
 * - `sh.tangled.repo.issue` / `sh.tangled.repo.pull`: an issue or pull request
 *   you opened on any repo, which they name by the repo's DID.
 *
 * Every repo has its own DID, whose "PDS" is the knot hosting it, and there an
 * `org.tangled.repo.manifest/self` record with its name, owner and description.
 * That's how an issue on someone else's repo gets the repo's name.
 *
 * Open or closed lives in state records written by whoever closed it (often the
 * repo's owner, in their repo), so cards don't claim either.
 */

import { getPublicRecord, listPublicRecords, resolveHandle, type PublicRecord } from '../atproto/identity';
import { atUri, parseAtUri } from '../atproto/uri';
import { TANGLED_DECLARATION, TANGLED_ISSUE, TANGLED_MANIFEST, TANGLED_PULL, TANGLED_REPO } from '../nsid';

export const TANGLED_WEB = 'https://tangled.org';

export interface TangledRepoValue {
  name?: string;
  description?: string;
  website?: string;
  topics?: string[];
  repoDid?: string;
  /** Where it was forked from: a DID or URL. */
  source?: string;
  createdAt?: string;
}

export interface TangledDeclarationValue {
  repo?: string;
  createdAt?: string;
}

export interface TangledIssueValue {
  title?: string;
  body?: string;
  /** The repo's DID (older records: an at:// URI of its sh.tangled.repo record). */
  repo?: string;
  createdAt?: string;
}

export interface TangledPullValue {
  title?: string;
  /** Older records: the target repo as an at:// URI of its sh.tangled.repo record, and its branch. */
  targetRepo?: string;
  targetBranch?: string;
  body?: string;
  target?: { repo?: string; branch?: string };
  source?: { branch?: string; repo?: string };
  rounds?: unknown[];
  createdAt?: string;
}

export interface TangledManifestValue {
  declaration?: { name?: string; owner?: string };
  description?: string;
  website?: string;
  topics?: string[];
}

export interface TangledRepo {
  kind: 'repo';
  uri: string;
  cid?: string;
  /** The account that owns it. */
  owner: string;
  name: string;
  description?: string;
  website?: string;
  topics: string[];
  /** The repo's own DID, for its manifest; missing on very old records. */
  repoDid?: string;
  createdAt?: string;
}

export interface TangledTicket {
  kind: 'issue' | 'pull';
  uri: string;
  cid?: string;
  /** Who opened it. */
  author: string;
  title: string;
  body?: string;
  /** The repo it's on: a repo DID, or an at:// URI of a sh.tangled.repo record. */
  repo?: string;
  /** Pull requests: `from → into` branches, and how many times the patch was revised. */
  sourceBranch?: string;
  targetBranch?: string;
  rounds?: number;
  createdAt?: string;
}

export type TangledItem = TangledRepo | TangledTicket;

export const TANGLED_KIND: Record<TangledItem['kind'], string> = { repo: 'repo', issue: 'issue', pull: 'pull request' };

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
/** Only web links: a record's `javascript:` link must never become an href. */
const web = (v: unknown) => {
  const s = str(v);
  return s && /^https?:\/\//i.test(s) ? s : undefined;
};

/** Turn any of the Tangled records epsilon reads into what a card shows. */
export function summarizeTangled(collection: string, rec: PublicRecord): TangledItem | null {
  const p = parseAtUri(rec.uri);
  if (!p) return null;
  switch (collection) {
    case TANGLED_REPO: {
      const v = rec.value as TangledRepoValue;
      return {
        kind: 'repo',
        uri: rec.uri,
        cid: rec.cid,
        owner: p.repo,
        name: str(v.name) ?? p.rkey,
        description: str(v.description),
        website: web(v.website),
        topics: Array.isArray(v.topics) ? v.topics.filter((t): t is string => typeof t === 'string') : [],
        repoDid: str(v.repoDid),
        createdAt: str(v.createdAt),
      };
    }
    case TANGLED_DECLARATION: {
      const v = rec.value as TangledDeclarationValue;
      return {
        kind: 'repo',
        uri: rec.uri,
        cid: rec.cid,
        owner: p.repo,
        name: p.rkey,
        topics: [],
        repoDid: str(v.repo),
        createdAt: str(v.createdAt),
      };
    }
    case TANGLED_ISSUE: {
      const v = rec.value as TangledIssueValue;
      return {
        kind: 'issue',
        uri: rec.uri,
        cid: rec.cid,
        author: p.repo,
        title: str(v.title) ?? 'Untitled issue',
        body: str(v.body),
        repo: str(v.repo),
        createdAt: str(v.createdAt),
      };
    }
    case TANGLED_PULL: {
      const v = rec.value as TangledPullValue;
      return {
        kind: 'pull',
        uri: rec.uri,
        cid: rec.cid,
        author: p.repo,
        title: str(v.title) ?? 'Untitled pull request',
        body: str(v.body),
        repo: str(v.target?.repo) ?? str(v.targetRepo),
        sourceBranch: str(v.source?.branch),
        targetBranch: str(v.target?.branch) ?? str(v.targetBranch),
        rounds: Array.isArray(v.rounds) ? v.rounds.length : undefined,
        createdAt: str(v.createdAt),
      };
    }
    default:
      return null;
  }
}

export interface TangledLibrary {
  repos: TangledRepo[];
  issues: TangledTicket[];
  pulls: TangledTicket[];
}

const newestFirst = (a: { createdAt?: string }, b: { createdAt?: string }) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '');

/**
 * A repo with both records, the old one and the newer declaration, is listed
 * once, as the old record (it has the description). Declarations fill in the rest.
 */
export function mergeRepos(repos: TangledRepo[], declarations: TangledRepo[]): TangledRepo[] {
  const seen = new Set(repos.flatMap((r) => [r.repoDid, `${r.owner}/${r.name.toLowerCase()}`]).filter(Boolean));
  const extra = declarations.filter((d) => !seen.has(d.repoDid) && !seen.has(`${d.owner}/${d.name.toLowerCase()}`));
  return [...repos, ...extra].sort(newestFirst);
}

/**
 * Your Tangled repos, and the issues and pull requests you opened. A missing
 * collection lists as empty, so any failure is real and fails the whole load
 * (rather than show "no issues" for issues that didn't load).
 */
export async function loadTangledLibrary(did: string): Promise<TangledLibrary> {
  const collections = [TANGLED_REPO, TANGLED_DECLARATION, TANGLED_ISSUE, TANGLED_PULL];
  const lists = await Promise.all(collections.map((c) => listPublicRecords(did, c)));
  const items = (i: number) => lists[i].flatMap((r) => summarizeTangled(collections[i], r) ?? []);
  return {
    repos: mergeRepos(items(0) as TangledRepo[], items(1) as TangledRepo[]),
    issues: (items(2) as TangledTicket[]).sort(newestFirst),
    pulls: (items(3) as TangledTicket[]).sort(newestFirst),
  };
}

/** Who owns a repo and what it's called, as its manifest (or old repo record) says. */
export interface RepoInfo {
  owner: string;
  name: string;
  description?: string;
}

const infoCache = new Map<string, Promise<RepoInfo>>();

/**
 * A repo's owner and name, from a repo DID (read its manifest on its knot) or
 * an at:// URI of a sh.tangled.repo record (read that record).
 */
export function repoInfo(repo: string): Promise<RepoInfo> {
  let hit = infoCache.get(repo);
  if (!hit) {
    hit = fetchRepoInfo(repo);
    hit.catch(() => infoCache.delete(repo));
    infoCache.set(repo, hit);
  }
  return hit;
}

/**
 * Tell repoInfo what's already known, e.g. your own repos once the library
 * loads. A repo with no description is left to its manifest, which may have one.
 */
export function seedRepoInfo(repo: TangledRepo) {
  if (!repo.description) return;
  const info = Promise.resolve({ owner: repo.owner, name: repo.name, description: repo.description });
  if (repo.repoDid) infoCache.set(repo.repoDid, info);
  infoCache.set(repo.uri, info);
}

async function fetchRepoInfo(repo: string): Promise<RepoInfo> {
  if (repo.startsWith('at://')) {
    const rec = await getPublicRecord(repo);
    const r = summarizeTangled(TANGLED_REPO, rec) as TangledRepo | null;
    if (!r) throw new Error('Not a repo');
    return { owner: r.owner, name: r.name, description: r.description };
  }
  if (!repo.startsWith('did:')) throw new Error('Unknown repo');
  const rec = await getPublicRecord<TangledManifestValue>(atUri(repo, TANGLED_MANIFEST, 'self'));
  const name = str(rec.value.declaration?.name);
  const ownerDid = str(rec.value.declaration?.owner);
  // The owner goes into a link's path, so only a well-formed DID.
  if (!name || !ownerDid || !/^did:[a-z]+:[a-zA-Z0-9._:%-]+$/.test(ownerDid)) throw new Error('This repo has no name');
  return { owner: ownerDid, name, description: str(rec.value.description) };
}

/** The repo's page on tangled.org. Tangled accepts a DID in place of the handle. */
export function repoUrl(info: { owner: string; name: string }): string {
  return `${TANGLED_WEB}/${info.owner}/${encodeURIComponent(info.name)}`;
}

/**
 * Where a card links. Tangled numbers issues and pulls itself, and that number
 * isn't in the record, so those link to the repo's issue or pull list.
 */
export function itemUrl(item: TangledItem, info?: RepoInfo | null): string | undefined {
  if (item.kind === 'repo') return repoUrl(item);
  if (!info) return undefined;
  return `${repoUrl(info)}/${item.kind === 'issue' ? 'issues' : 'pulls'}`;
}

const handles = new Map<string, Promise<string | null>>();

/**
 * An account's handle, for showing `handle/repo`: the one its DID document
 * claims, if that handle resolves back to the DID. Null when there's none.
 */
export function handleOf(did: string): Promise<string | null> {
  let hit = handles.get(did);
  if (!hit) {
    hit = (async () => {
      if (!did.startsWith('did:plc:')) return null;
      const res = await fetch(`https://plc.directory/${did}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = (await res.json()) as { alsoKnownAs?: string[] };
      const aka = doc.alsoKnownAs?.find((a) => a.startsWith('at://'));
      const handle = aka?.slice('at://'.length);
      return handle && (await resolveHandle(handle)) === did ? handle : null;
    })();
    // A failed lookup is tried again next time; a handle that doesn't check out isn't.
    hit.catch(() => handles.delete(did));
    handles.set(did, hit);
  }
  return hit;
}
