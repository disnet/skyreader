import {
  BlobPermission,
  IncludeScope,
  RepoPermission,
  RpcPermission,
  ScopePermissionsTransition,
} from '@atproto/oauth-scopes';
import skyreaderAuthFull from '../../../lexicons/app/skyreader/authFull.json';
import { FEATURE_OPT_IN_SCOPES, type ScopeFeature } from '../config/scopes';
import { EXTERNAL_PERMISSION_SETS } from '../config/external-permission-sets';

// Answers "does this session's granted scope allow X?" by meaning, not by string.
//
// A granted scope can arrive in several equivalent shapes: the granular
// `repo:app.skyreader.feed.subscription` we used to request, the expansion of a
// permission set (`repo?collection=app.skyreader.feed.subscription&collection=…`,
// which is what the PDS puts in the token response for `include:…`), or a broad
// `transition:generic`. Exact string matching only understands the first, so
// every gate goes through here.

// Permission sets we request, so a stored scope that still carries the raw
// `include:` (a token response without `scope`, where we fall back to what we
// requested) can be expanded locally. Other apps' sets are snapshots; the PDS's
// own expansion, when it returns one, is what actually counts.
const LOCAL_PERMISSION_SETS: Record<string, unknown> = {
  [skyreaderAuthFull.id]: skyreaderAuthFull.defs.main,
  ...Object.fromEntries(EXTERNAL_PERMISSION_SETS.map((set) => [set.id, set.main])),
};

/**
 * rsky (Blacksky's PDS) writes a permission set's expansion with an empty
 * positional part, `repo:?collection=…`, where the reference PDS writes
 * `repo?collection=…`. The parser only reads the latter, so without this every
 * scope an rsky session got through `include:` counts as missing.
 */
function normalizeEmptyPositional(scope: string): string {
  return scope.replace(/^([a-z]+):\?/, '$1?');
}

function expandLocalIncludes(scopes: string[]): string[] {
  return scopes.map(normalizeEmptyPositional).flatMap((scope) => {
    const include = IncludeScope.fromString(scope);
    if (!include) return [scope];
    const set = LOCAL_PERMISSION_SETS[include.nsid];
    // An unknown set grants nothing we can vouch for.
    return set ? include.toScopes(set as Parameters<IncludeScope['toScopes']>[0]) : [];
  });
}

interface SpaceScope {
  type: string;
  authority: string;
  skey: string | null;
  collections: string[];
  manage: string[];
}

/**
 * A `space:` scope (atproto Spaces alpha), which @atproto/oauth-scopes doesn't
 * parse yet. The PDS answers a request for `authority=self` (or none, which
 * means self) with the reader's DID written in, so `space:*?skey=self&…` comes
 * back as `space:*?authority=did:plc:…&skey=self&…`; an exact string match
 * never succeeds.
 */
function parseSpaceScope(scope: string): SpaceScope | null {
  const match = /^space:([^?]*)(?:\?(.*))?$/.exec(scope);
  if (!match) return null;
  const params = new URLSearchParams(match[2] ?? '');
  return {
    type: match[1] || '*',
    authority: params.get('authority') ?? 'self',
    skey: params.get('skey'),
    collections: params.getAll('collection'),
    manage: params.getAll('manage'),
  };
}

function spaceCovers(granted: SpaceScope, required: SpaceScope, did?: string): boolean {
  if (granted.type !== '*' && granted.type !== required.type) return false;
  if (required.authority === 'self') {
    // Self, or the DID the PDS wrote in for it: the reader's own, when known.
    const own = granted.authority === 'self' || (did ? granted.authority === did : true);
    if (!own) return false;
  } else if (granted.authority !== required.authority) {
    return false;
  }
  if (granted.skey !== null && granted.skey !== required.skey) return false;
  // No collection or manage listed grants none of them, so each must be named.
  if (!required.collections.every((c) => granted.collections.includes(c))) return false;
  return required.manage.every((m) => granted.manage.includes(m));
}

/**
 * True when `granted` (a space-separated scope string) covers every scope in
 * `required`. `did` is the session's account, which a `space:` scope's `self`
 * authority stands for.
 */
export function grantsScopes(
  granted: string | undefined | null,
  required: string[],
  did?: string
): boolean {
  if (!granted) return false;
  const grantedList = expandLocalIncludes(granted.split(' ').filter(Boolean));
  const grantedSet = new Set(grantedList);
  const permissions = new ScopePermissionsTransition(grantedList);

  return required.every((scope) => {
    if (grantedSet.has(scope)) return true;

    const space = parseSpaceScope(scope);
    if (space) {
      return grantedList.some((g) => {
        const grantedSpace = parseSpaceScope(g);
        return grantedSpace !== null && spaceCovers(grantedSpace, space, did);
      });
    }

    const repo = RepoPermission.fromString(scope);
    if (repo) {
      return repo.collection.every((collection) =>
        repo.action.every((action) => permissions.allowsRepo({ collection, action }))
      );
    }

    const blob = BlobPermission.fromString(scope);
    if (blob) {
      if (permissions.hasTransitionGeneric) return true;
      const grantedAccepts = grantedList.flatMap((s) => BlobPermission.fromString(s)?.accept ?? []);
      return blob.accept.every((accept) =>
        // A wildcard ("image/*") is only covered by an equal or broader wildcard;
        // allowsBlob() matches concrete MIME types.
        accept.endsWith('/*')
          ? grantedAccepts.includes('*/*') || grantedAccepts.includes(accept)
          : permissions.allowsBlob({ mime: accept })
      );
    }

    // Covered when every method is allowed on the audience it names, so an
    // `aud=*` grant covers a requirement naming one service (not the reverse).
    const rpc = RpcPermission.fromString(scope);
    if (rpc) {
      return rpc.lxm.every((lxm) => permissions.allowsRpc({ aud: rpc.aud, lxm }));
    }

    return false;
  });
}

/**
 * The optional features `granted` shows the reader opted into (see
 * FEATURE_OPT_IN_SCOPES). This decides what to ask for again, not what is
 * allowed: gates still check the exact scopes they need.
 */
export function grantedFeatures(granted: string | undefined | null): ScopeFeature[] {
  return (Object.keys(FEATURE_OPT_IN_SCOPES) as ScopeFeature[]).filter((feature) =>
    grantsScopes(granted, FEATURE_OPT_IN_SCOPES[feature])
  );
}
