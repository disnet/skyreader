# Findings: atproto Spaces, as of the alpha

Phase 0 of the saved-articles spike. What the alpha's API surface actually is,
where it diverges from proposal 0016, and what it costs to use.

**Status of these findings.** Everything below marked _observed_ was read off the
published alpha artifacts — the SDK's generated lexicon types and the reference
app's client code — at the pinned versions in the next section. Everything marked
_unverified_ needs a run of `npm run lifecycle` against a real spaces PDS, which
has not happened yet: this environment has no Docker and no BPS invite, and
`@atproto/pds@alpha` will not resolve here. The harness is written and green
against an in-process fake (`npm run lifecycle:fake`, 15/15 — it writes with `putRecord`, the call the backend mirror uses), so the live run is
a protocol question, not a "does the script work" question.

## Pinned versions

| Artifact         | Version / ref                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| `@atproto/api`   | `0.0.0-spaces-alpha-20261029171913` (npm tag `alpha`; first read at `…20260818163953`)                     |
| `@atproto/space` | `0.0.0-spaces-alpha-20261124235736` (MAC and credential signature re-checked; ported at `…20261112204144`) |
| `@atproto/pds`   | `0.0.0-spaces-alpha-20261029171913`; Nov 12 and Nov 24 shapes from the migration notes, not the source     |
| Reference app    | `bluesky-social/bulletin`, `main`, read 2026-08-23 (not re-read for the October update)                    |
| Proposal         | `bluesky-social/proposals` `0016-permissioned-data`                                                        |
| PDS image        | `ghcr.io/bluesky-social/atproto:pds-spaces-alpha` (digest not pinned — fill in on first live run)          |

The public beta (Dec 1) changed nothing Skyreader uses: `@atproto/space` 0.1.0's `dist` is
byte-identical to `…20261124235736`; `@atproto/api` 0.33.1's `com.atproto.space.*` types differ
only in doc comments; `@atproto/pds` 0.6.4's space handlers differ only in `importRepo` (account
migration). Checked 2026-12-05.

The alpha updates on Thursdays with breaking changes, so treat every shape below
as accurate for that snapshot and nothing later. The spike was first written
against `…20260818163953`; what changed since is listed at the end
([through Oct 1](#what-changed-through-20261001173819),
[Oct 22](#what-changed-in-20261022141228),
[Oct 29](#what-changed-in-20261029171913),
[Nov 5 and Nov 12](#what-changed-in-20261105160032-and-20261112204144),
[Nov 24](#what-changed-in-20261124235736)), and the client, tests and fake PDS
follow the Nov 24 shape. Nov 24 made the URI change Nov 12's forum post had
held open (`at:space/…`); the public beta follows on Dec 1.
There is still no stable release with Spaces: `@atproto/pds@0.5.38` (2026-10-07)
ships no `space` or `simplespace` handlers.

Note the alpha packages don't install from npm as published: their `^0.0.0-…`
ranges also match other `0.0.0` prereleases whose manifests carry
`workspace:*`. Pinning every `@atproto/*` package to the one alpha version with
npm `overrides` works; that's how the Nov 12 cross-check ran. Earlier ones
loaded `dist/` files out of the tarballs. From Nov 24 the alpha packages pin each
other exactly, and `npm i --save-exact @atproto/space@0.0.0-spaces-alpha-20261124235736`
installs with no overrides.

## The API surface, as implemented _(observed)_

As of Nov 12 (the names changed that day are listed in
[that section](#what-changed-in-20261105160032-and-20261112204144)). Since Oct 29
there is no `com.atproto.simplespace`. The policy-agnostic
lifecycle lives in `com.atproto.space`, and each policy's own methods in its own
namespace. All session-authed, called on the authority's own PDS:

| Method                                     | Input                                                      | Output / notes                                                                                                                 |
| ------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `space.createSpace`                        | `{spaceType, skey?, policy}`                               | `{space}`. `skey` auto-generates a TID when omitted. Errors: `SpaceAlreadyExists`, `UnsupportedPolicy`                         |
| `space.getSpace`                           | `?space=`                                                  | `{space, policy}`. **Owner only** (OAuth `read_self`); a space credential is refused. Errors: `SpaceNotFound`, `NotAuthorized` |
| `space.updateSpace`                        | `{space, policy}`                                          | Replaces the policy wholesale (send the whole object). A new `$type` migrates the space and discards the old policy state      |
| `space.deleteSpace`                        | `{space}`                                                  | Shape unchanged from `simplespace`                                                                                             |
| `memberspace.putMembers` / `removeMembers` | `{space, members: [{did, read, write}]}` / `{space, dids}` | Up to 100 each, one commit. `PolicyMismatch` on a non-memberspace. Removing, or `write: false`, also drops the writer          |
| `memberspace.listMembers`                  | `?space=&limit?&cursor?`                                   | `members: [{did, read, write}]`                                                                                                |
| `managedspace.checkAccess`                 | `?space=&repo?=&clientId?=`                                | `{read, write}` — the callback a `managedspace` authority makes _to the managing app_, for reads and writes                    |

`policy` is an open union on `$type`; every PDS supports three:

- `com.atproto.personalspace.policy` — no fields. Only the authority's account
  reads, and no other writers are tracked. **No app allow-list.**
- `com.atproto.memberspace.policy` — `publicRead`, `publicWrite`,
  `allowedApps?` (OAuth client_ids; checked against the attested client when a
  credential is issued), `publishPolicy`, `publishMembers`. Booleans default to
  false.
- `com.atproto.managedspace.policy` — `managingApp`, `publishPolicy`. Every user
  decision goes to the managing app.

Under every policy the authority's own account may read and write.

**`com.atproto.space.*`** — the permissioned repo.

| Method                                                                                                        | Input                                                                                               |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `createRecord`                                                                                                | `{space, repo, collection, rkey?, validate?, record}` → `{uri, cid, validationStatus?}`             |
| `putRecord` / `deleteRecord` / `applyWrites`                                                                  | `{space, repo, collection, rkey, …}`                                                                |
| `getRecord`                                                                                                   | `?space=&repo=&collection=&rkey=`; with a credential, needs `Accept-Signature`                      |
| `listRecords`                                                                                                 | `?space=&repo=&collection?&limit?&cursor?&excludeValues?`                                           |
| `getDelegationToken`                                                                                          | `?space=` → `{token}`                                                                               |
| `authorizeSpaceSync`                                                                                          | `{space, credentialKey, delegationToken?, clientAttestation?, notify?}` → `{credential, spaceRev?}` |
| `listRepoOps`, `getLatestCommit`, `getRepo`, `listWriters`, `listSpaces`, `getBlob`, `listBlobs`              | sync/read surface                                                                                   |
| `notifySpaceUpdate` / `confirmRegistration` (served by a syncer), `notifyRepoUpdate` (repo host → space host) | push-style sync; a syncer registers through `authorizeSpaceSync`'s `notify`                         |

Error codes worth branching on: `SpaceNotFound` (since Oct 29 also what a user
the policy refuses gets from `authorizeSpaceSync`: "not found or not
authorized"), `SpaceDeleted`, `AccountNotAuthorized` (`UserNotAuthorized` before
Nov 12; other authorities may still send it), `AppNotAuthorized` (only once the user passed), `NotAuthorized`,
`InvalidDelegationToken`, `InvalidClientAttestation`, `RecordAlreadyExists`,
`RecordNotFound`, plus the repo-state family (`RepoNotFound`, `RepoTakendown`,
`RepoSuspended`, `RepoDeactivated`). Credential auth adds `BadSpaceSignature`,
`BadSpaceAudience`, `CredentialRevoked`, `JwtReplayed` and `BadJwtCnf`, and a
credentialed read of a commit or record adds `InvalidSpaceMac` (`BadSpaceMac`
before Nov 12). Owner-only space methods answer `NotAuthorized` (`NotSpaceOwner`
before Nov 12). A
session reading a repo that isn't its own gets `RepoNotFound` — deliberately the
same answer as an absent repo.

Space refs are `at:space/{authorityDid}/{type}/{skey}` (string format
`space-ref`); a record inside one is
`at:space/{authorityDid}/{type}/{skey}/{authorDid}/{collection}/{rkey}`. Both
were `at://{authorityDid}/space/…` until Nov 24.

## Where the implementation differs from what the plan assumed

1. **Writing to your own repo needs no credential at all.** _(observed)_ The plan
   (following proposal 0016) assumed every space call rides a space credential.
   The reference app calls `com.atproto.space.createRecord` with the ordinary
   OAuth session client against the user's own PDS. Credentials are for reading a
   space from somewhere that isn't the author's authenticated session — i.e.
   cross-host sync and other members' repos.

   **This is the single biggest finding for us.** A personal-space mirror of D1
   saves is a plain authenticated XRPC POST — the existing `PDSClient` shape, no
   new auth machinery on the write path. The credential flow is only needed for
   the thing that makes the spike interesting: proving a _different_ client can
   read the data.

2. **Space access is requested through a permission set.** _(observed)_ What the
   reference app requests is `include:my.bulletin.permissions` — an NSID naming
   a **permission-set lexicon** whose entries are `{type: permission, resource:
"space", spaceType, authority, skey, collection[], action[], manage[]}`. Our
   equivalent is committed as `app.skyreader.space.savedAccess`. _Correction:_ an
   earlier version of this file said there is no `space:` scope at all. There is
   — `@atproto/oauth-scopes` has parsed a bare
   `space:<type>?authority=…&skey=…&collection=…&action=…&manage=…` since the
   August alpha — the reference app just doesn't use it. The hosted alpha's auth
   server accepts it as a direct request _(observed, Oct 22 alpha)_, subject to
   the declaration lookup in finding 3.
   Actions are `read_self | read | create | update | delete` (`read` implies
   `read_self`; the default is everything but `read_self`); `authority` accepts a
   DID, `self` or `*`, and `skey` defaults to `*`.

3. **OAuth needs a published space declaration for the space type.** _(observed,
   Oct 22 alpha)_ An earlier version of this file said the space type needs no
   lexicon document, since the reference app shipped none for
   `my.bulletin.board`. That holds for the space and record XRPCs on a password
   session, but not for OAuth. The auth server's `LexiconManager` resolves every
   concrete type in a `space:` scope (bare, or expanded from an `include:`
   permission set) to a published lexicon whose `main` def is
   `{type: "space", key, name, collections[]}`. If it can't, `/oauth/authorize`
   redirects back with `invalid_scope` / "Unable to retrieve space declarations"
   before the sign-in screen. At token issuance it also fills a bare
   `space:<type>` grant's `collection` from the declaration's `collections`. A
   wildcard type (`space:*`) skips the lookup. The dev sign-in uses that
   (`SAVED_SPACE_SCOPE` in `backend/src/config/scopes.ts`) because
   `app.skyreader.space.saved` isn't published (no
   `_lexicon.space.skyreader.app` record). Publishing the declaration would let
   the scope name the type again.

4. **`createSpace` takes no member list.** _(observed)_ Policy only (app access
   too, before Oct 29); membership is managed afterwards via `putMembers`
   (`putMember` until Nov 12, `addMember` until the September alpha). For a personal space (authority = the
   user) the owner needs no entry: since Oct 29 every policy authorizes the
   authority's own account outright (`SpacePolicyManager.authorizeUser`), so the
   spike never calls `putMembers`.

5. **Credentials are bound by HTTP message signatures, not DPoP.** _(observed,
   Oct 22 alpha)_ Leg 2 (`authorizeSpaceSync`, `getSpaceCredential` until Nov 12)
   is an **unauthenticated** POST whose body carries the space, the delegation
   token and a fresh P-256 `did:key` as `credentialKey` (`credentialKid` until
   Nov 12); the returned credential names that key in
   `cnf.kid`. Nothing is signed to obtain it — possession of the key is proved on
   first use. Every request after that sends
   `Authorization: Atproto-Space-Credential <credential>`, an
   `atproto-space-audience: <did>` header, and a signature over both, tagged
   `tag="atproto-space-credential"`. Since Nov 12 a host finds it by that tag
   under any label; the reference signer, and ours, use `sig`. The audience is
   the **repo DID** being read for record methods, and the space authority for
   space-host methods (`listWriters`, …) — so one credential
   reading several members' repos signs once per repo. The delegation token is
   optional in the lexicon: a public space issues credentials without one. Ours
   is member-list, so it still needs one.

   History: until Oct 1 this was DPoP (`cnf.jkt`). From Oct 1 to Oct 22, leg 2
   sent `Authorization: Bearer <delegation>` with an `atproto-space` signature
   carrying `keyid`, and credentials were presented as `Atproto-Space`.

6. **Reading a record with a credential needs a MAC handshake.** _(observed, Oct
   22 alpha; reshaped Nov 12)_ Space-repo commits are no longer signed. Instead
   each account has an `#atproto_kem` P-256 key in its DID doc, and a
   credentialed call to `getRecord`, `getRepo`, `getLatestCommit` or
   `listRepoOps` must ask for a MAC with a fresh ephemeral key. Since Nov 12 that
   is an RFC 9421 request:
   `Accept-Signature: mac=("atproto-space-record";sf);keyid="did:key:…";tag="atproto-space-record"`
   (`atproto-space-commit` for commits). The host answers with an
   `Atproto-Space-Record: uri="…", cid="…"` header and an `hmac-sha256`
   `Signature-Input` / `Signature` pair covering it, keyed by an RFC 9180 HPKE
   _exported_ secret (base mode, info `atproto-mac`) from that key share and the
   author's KEM key. Without the request the read fails with `InvalidSpaceMac`.
   Until Nov 12 this was `Atproto-Space-Want-Mac` / `Atproto-Space-Mac`, keyed
   by the bare DHKEM shared secret.
   `listRecords` returns neither commits nor MACs and needs no header — and so
   carries no authentication of the records it returns.

   For us, a second client reading a save now needs the owner's KEM key (public,
   in their DID doc) as well as a credential. The MAC covers only the uri and
   CID, so, like the alpha's own `verifyRecord`, `credentialCall` also requires
   the uri to be the one requested and the value to encode (DAG-CBOR) to that
   CID, and refuses a credentialed `getRecord` outright when it has no KEM key. `services/spaces/kem.ts`
   implements the record MAC on WebCrypto, `@noble/curves` and
   `structured-headers` (the parser `@atproto/space` itself uses). At Nov 12 it
   was cross-checked against the alpha's own `parseMacRequest` / `decapsulate` /
   `createRecordMacHeaders` (20/20 random rounds), and `spaces-kem.spec.ts` pins
   a fixed vector produced by them. Commit MACs aren't implemented: the spike
   reads no commits.

   Existing accounts get their KEM key from a one-time backfill on PDS startup,
   which publishes a PLC update per account. did:web accounts must add it by
   hand. **Until an account's key is published, nobody can sync its space
   repos.**

## Token lifetimes and round-trip cost _(observed from `@atproto/space`)_

`SPACE_TOKEN_TYPES` in `dist/credential.d.ts`:

| Token              | `typ`                            | TTL                           | Single use | Key-bound                |
| ------------------ | -------------------------------- | ----------------------------- | ---------- | ------------------------ |
| delegation         | `atproto-space-delegation+jwt`   | 60s                           | yes        | no                       |
| **credential**     | `atproto-space-credential+jwt`   | 600s (verifiers cap at 3600s) | no         | yes (`cnf.kid` required) |
| client attestation | `atproto-client-attestation+jwt` | 60s                           | yes        | no                       |

Every token type now requires a `jti`, and an authority can revoke credentials
by `jti` (`com.atproto.space.notifyCredentialRevoked`). The credential was 7200s
until the October alpha.

So a cold credential costs **two round trips**, and then ten minutes of reuse.
Clock skew allowance is 5s.

That short-lived, reusable shape is still what makes an in-memory, per-isolate
cache the right call for Workers (`services/spaces/credential.ts`): a cold
isolate re-mints, and we never write the bound private key to D1. Persisting the
key would turn a short-lived token into durable stored key material for an alpha
protocol. The shorter TTL makes re-mints more frequent, not more dangerous.

Signature details (`dist/http-signature.js`): label and `tag` both
`atproto-space-credential`; covers exactly `("authorization"
"atproto-space-audience")`, in that order; ES256 only (`alg`, if present, must be
`ecdsa-p256-sha256`); a `keyid`, if present, must equal `cnf.kid`. The signature
base is each covered header as `"name": value`, then
`"@signature-params": <inner list>`, newline-joined; the signature is the 64-byte
compact `r‖s`, base64 in a structured-field byte sequence. No part of the URL or
method is signed. `http-signature.ts` was cross-checked against the alpha's
`verifyCredentialSig` (20/20, and a retargeted audience is rejected).

## A second app reading the space _(observed from the alpha source; live run pending)_

Follow-up spike 1. `second-client.mjs` plays an app that isn't Skyreader: it
resolves the reader's DID doc through PLC for the PDS and `#atproto_kem` key,
signs in with its own session, and tries both read paths. Read off
`@atproto/pds` / `@atproto/space` at `…20261022141228`, and re-read at
`…20261029171913`, where it still holds with the names changed
(`appAccess` → memberspace `allowedApps`, `SimpleSpaceManager` →
`SpacePolicyManager`):

- **App access gates credentials, not sessions.** `allowedApps` is checked in one
  place, `SpacePolicyManager.authorizeCredential`, when `getSpaceCredential` (now `authorizeSpaceSync`)
  issues a credential, after the user check. A session read of the reader's own repo
  (`assertSpaceRead`) never looks at it. So `allowedApps` decides which apps can
  _sync_ the space; what an app can read through the reader's own session is
  decided by the OAuth scopes the reader granted it (`space:` permissions), and
  a password session has them all. "Private to Skyreader" would therefore need
  both the allow-list for credentials and the reader not granting other apps a
  `space:` scope. **Decision (Oct 30): not pursued.** Portability to the apps a
  reader chooses is the point, the allow-list never gated writes or session
  reads anyway, and OAuth consent already decides which apps get in. The
  saved-space is a `personalspace`, which has no allow-list at all.
- **App identity is a client attestation.** `getSpaceCredential` (now `authorizeSpaceSync`) takes an
  optional `clientAttestation`: a `private_key_jwt`-shaped JWT, `typ`
  `atproto-client-attestation+jwt`, `iss` = `sub` = the client_id,
  `aud` = `<spaceDid>#atproto_pds`, 60s, single-use `jti`. The authority fetches
  the client_id's metadata and verifies the signature against its `jwks` (or
  `jwks_uri`). Without one, a space with `allowedApps` answers `AppNotAuthorized`.
  `createClientAttestation` (`services/client-auth.ts`) signs one with
  Skyreader's existing client key.
- **Only a confidential client can be on an allowList.** Local dev runs as the
  localhost public client, which publishes no keys, so pinning a space to it
  locks every credential out, Skyreader's own included. Proving "Skyreader
  allowed, others refused" end to end needs a deployed client with
  `CLIENT_SIGNING_KEY` and the spike flag on.
- **App passwords can't get delegation tokens.** `getDelegationToken` requires
  full access (`com.atproto.access`), so an app-password session can't mint a
  credential. Since Nov 24 an app password can't call any space method with its
  own session (`InvalidToken`, "Bad token scope"). The second client uses the test account's password, or would
  need OAuth with a `space:` read permission for the space.

How to run it: in a dev session, save something, then
`SPACES_OWNER_DID=… SPACES_PASSWORD=… npm run second-client`: the unattested
credential is issued and the MAC-verified read succeeds.
`GET /api/dev/spaces/credential-read` is Skyreader's own read through the
credential path, with an attestation when it is a confidential client.
`npm run second-client:fake` runs it against the fake (7/7). (The allow-list
toggle, `POST /api/dev/spaces/app-access`, was removed with the decision above.)

## Latency, size limits, sync — _unverified_

Not measurable without a live PDS. A live run should record:

- wall-clock for each leg of the credential flow (the script prints it);
- whether `validate` defaults to validating known lexicons, and what
  `validationStatus` comes back as for `app.skyreader.feed.saved` once the
  lexicon is resolvable;
- the record size ceiling (our records are metadata-only and ~300–600 bytes, so
  this is about headroom, not risk);
- whether `listRepoOps` / `getLatestCommit` give a usable incremental cursor for a
  future reconciliation job, and whether `registerNotify` is reachable from
  Workers at all;
- whether a fresh account on the hosted alpha has its `#atproto_kem` key in its
  published DID doc straight away, or only after the backfill;
- whether `getDelegationToken` is issued to any session (as our fake assumes) or
  gated on membership — that determines whether "outsider denied" fails at leg 1
  or leg 2.
- whether the hosted alpha's auth server grants
  `include:app.skyreader.space.savedAccess` as written. The scope parser accepts
  `authority: "self"` (and `"*"`), so the permission set now uses `self` — each
  user's own DID, exactly a personal space's authority — but the grant path
  itself hasn't been exercised.

## Alpha operational reality

No backups, destructive migrations, weekly breaking changes, the sandbox PDS gets
deleted at the end of the alpha, and production use is explicitly prohibited. No
production PDS — bsky.social or otherwise — implements Spaces today. That is why
`SPACES_SAVES_ENABLED` exists only in `.dev.vars` and why the capability probe
caches its negative verdict.

## Out of scope, deliberately

- **Backed saves** (Semble/Margin). Backing already makes a save portable and
  public; layering a private space mirror on top is a product question, not a
  protocol one. A tester with backing on sees an empty space — start from an
  account with backing off.
- **Content updates** (`handleContentUpdate` / `handleUpdateSaved`). The space
  record is metadata-only, so what a content upgrade changes is mostly the body.
  The residual drift (a stale `wordCount` or `title`) shows up in the dev
  `saved-diff` route as `mismatched`, which is the honest way to carry it: the
  fix is a reconciliation pass, not more write hooks.
- **The OAuth flow.** The spike does not touch `config/scopes.ts`. Adding an
  alpha `include:` scope would push every existing user through re-auth and risks
  the scope-string reconstruction on the refresh path.

## What changed through `…20261001173819`

Read by diffing the npm tarballs of `@atproto/{api,pds,space,oauth-scopes,syntax}`
between `0.0.0-spaces-alpha-20260818163953` and `0.0.0-spaces-alpha-20261001173819`
(the `alpha` tag as of 2026-10-09). Releases landed Sep 10, 13 and 15 and Oct 1,
not weekly. Breaking for this spike, and all now handled:

| Change                                                                  | Landed | Where it hit us                       |
| ----------------------------------------------------------------------- | ------ | ------------------------------------- |
| `policy` split into `readPolicy` + `writePolicy` (create/get/update)    | Sep 10 | `createSpace` input, `getSpace` view  |
| `addMember` removed; `putMember {space, did, read, write}` added        | Sep 10 | `SpacesClient`                        |
| `listMembers` entries gain `read` / `write`                             | Sep 10 | `SpacesClient` types                  |
| `createSpace` `type` renamed `spaceType` (and `listSpaces ?spaceType=`) | Oct 1  | `createSpace` input                   |
| DPoP replaced by `atproto-space` HTTP message signatures + audience     | Oct 1  | `http-signature.ts`, credential, fake |
| Credential TTL 7200s → 600s; `jti` required; `cnf.jkt` → `cnf.kid`      | Oct 1  | credential cache expectations         |

Not breaking for us, noted for a reconciliation job: `notifyWrite` renamed
`rev` → `repoRev` and gained `spaceRev` / `prevSpaceRev` (a gap means missed
notifications; delivery is now retried for 24h); `listRepos` entries carry
`repoRev` + `spaceRev`, with the cursor now a `spaceRev`;
`notifyCredentialRevoked` is new. Unchanged: the record methods
(`createRecord` / `putRecord` / `deleteRecord` / `getRecord` / `listRecords`),
`getDelegationToken`, the `simplespace.defs` policy/app-access shapes, space and
record URI formats, and own-repo writes on plain session auth. `@atproto/syntax`
now validates the skey, collection and rkey segments of a space URI strictly.

## What changed in `…20261105160032` and `…20261112204144`

Read off the `@atproto/space@…20261112204144` tarball and Bluesky's agent
prompts `alpha-migrations/prompt-11-5-26.md` and `prompt-11-12-26.md` (the
Atmosphere forum's "Atproto spaces alpha updates", post 12). Nov 5 changed the
STAR framing and added takedown errors (`RepoTakendown` / `RepoDeactivated` on
the credential call); the spike reads no STAR and needs nothing for either. Nov
12 settles names and shapes ahead of beta:

| Change                                                                                                                                                                   | Spec PR / impl            | Where it hit us                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------ |
| `getSpaceCredential` → `authorizeSpaceSync`; `credentialKid` → `credentialKey`; output adds `spaceRev?`                                                                  | proposals #138 / #5864    | `exchangeSpaceCredential`, lifecycle, fake                                                       |
| MACs are RFC 9421 `hmac-sha256` signatures: `Accept-Signature` in, `Atproto-Space-Record` + `Signature-Input` out                                                        | #141 / #5862              | `kem.ts`, `credentialCall`, fake, tests                                                          |
| The MAC key is HPKE secret export (`info = "atproto-mac"`), not the bare KEM secret                                                                                      | #142 / #5865              | `kem.ts`, fake, tests (new fixed vector)                                                         |
| Credential signatures found by `tag` under any label; reference label `sig`                                                                                              | #141 / #5862              | `SPACE_SIGNATURE_LABEL` (was the tag), fake                                                      |
| `createSpace` / `getSpace` return `space`, not `uri`                                                                                                                     | #136 / #5800              | `SpacesClient`, mirror, lifecycle, fake                                                          |
| `putMember` / `removeMember` → batched `putMembers` / `removeMembers`; `checkUserAccess` → `checkAccess`                                                                 | #136 / #5800              | `SpacesClient` (unused by the spike)                                                             |
| Errors: `NotSpaceOwner` → `NotAuthorized`, `UserNotAuthorized` → `AccountNotAuthorized`, `BadSpaceMac` → `InvalidSpaceMac`                                               | #136 / #5800              | `isSpaceAccessDenied`, `credentialCall`, fake, tests                                             |
| `listRepos` → `listWriters` (with `repoRemoved` entries); `registerNotify` removed, registration rides `authorizeSpaceSync`'s `notify`; webhooks via `notifySpaceUpdate` | #138, #144 / #5864, #5877 | none (no syncer); comments                                                                       |
| `listRecords` drops `reverse`; STAR content type `application/vnd.dasl.star`; space declarations `name` → `title`; scope param `type` → `spaceType`                      | #136, #137 / #5800, #5812 | none (we pass no `reverse`, read no STAR, publish no declaration, use the positional scope form) |
| New optional `@atproto/lex-space` SDK (credential flow, MACs, typed reads/writes)                                                                                        | #5851                     | none; the Worker hand-rolls these, see below                                                     |

`@atproto/lex-space` would replace most of `credential.ts`, `kem.ts` and
`transport.ts` if it runs on Workers; that's untested and out of scope here.
Reauthorizing with a `notify` registration is how a syncer would now get push
updates of a reader's saves; the spike reads on demand and registers none.

## What changed in `…20261124235736`

Read off Bluesky's `alpha-migrations/prompt-11-24-26.md` and checked against the
`@atproto/space` and `@atproto/syntax` packages at that version.

| Change                                                                                                                                                                          | Spec PR / impl         | Where it hit us                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Space URIs move to `at:space/{spaceDid}/{type}/{skey}[/{authorDid}/{collection}/{rkey}]`; hosts emit and accept only that form in params, outputs, token `sub`s and MAC headers | proposals #146 / #6010 | `formatSpaceRef` / `parseSpaceRef` (`refs.ts`), fake `createSpace`, test fixtures, the fixed MAC vector (new signature, same secret) |
| Space methods refuse app-password sessions (`InvalidToken`)                                                                                                                     | #5923                  | none: the backend uses OAuth sessions, and the scripts sign in with the account password                                             |
| `@atproto/lex-space` typed helpers take NSIDs or built records; `l.space()` takes record schemas                                                                                | #5929                  | none (not used)                                                                                                                      |
| `reserveKemKey`; `activateAccount` checks the published `#atproto_kem` key                                                                                                      | #5974                  | none (no migration tooling)                                                                                                          |
| PDS space table remodel and URI rewrite migrations                                                                                                                              | #6011                  | none (we run no PDS)                                                                                                                 |

No stored state needed a rewrite: the space ref is derived from the DID on every
call and never written to D1, the credential cache is in memory, and the space
record (`app.skyreader.feed.saved`) embeds no space URI. `parseSpaceRef` accepts
only the new form, since the old one survives only inside alpha-era record
values, which the spike never reads. The MAC algorithm didn't change; the vector
moved only because the covered `uri` did. Our record MAC and credential
signature still verify both ways against the reference package at this version.

## What changed in `…20261022141228`

Read by diffing the same tarballs between `…20261001173819` and
`…20261022141228` (`…20261015143509` in between), alongside Bluesky's Oct 22
release notes on the Atmosphere forum. Bluesky called it the largest alpha
release so far.

| Change                                                                                                  | Spec PR / impl         | Where it hit us                                           |
| ------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------- |
| Public spaces: `getSpaceCredential` takes `{credentialKid, delegationToken?}` in the body, unsigned     | proposals #120 / #5690 | `exchangeSpaceCredential`, fake                           |
| Signature label + tag `atproto-space-credential`; auth scheme `Atproto-Space-Credential`                | #120 / #5690           | `http-signature.ts`, `SpaceCredential.authorize`, fake    |
| Shared-secret commits: per-account `#atproto_kem` key; credentialed record/commit reads need a MAC      | #122 / #5706           | new `kem.ts`; `credentialCall` takes `authorKemKey`, fake |
| Commit field `hash` → `data` (`listRepos`, `getLatestCommit`); `signedCommit` → unsigned `commit`       | #122 / #5706           | none (no commit reads)                                    |
| `getRepo` returns a STAR archive, not a CAR; `excludeValues` removed                                    | #114 / #5705           | none (no `getRepo`)                                       |
| DID doc: space-host signing key and service entry removed; `#atproto_pds` is the host, `#atproto` signs | #123 / #5691           | none (we already address the authority's PDS)             |
| `notifySpaceDeleted` retried until delivered or the syncer's registration expires                       | #124 / #5697           | none (no syncer)                                          |

Unchanged on the wire (until Oct 29, below): everything in `com.atproto.simplespace.*` (`deleteSpace` now also queues `notifySpaceDeleted`), the record write methods,
`listRecords`, `getDelegationToken`, the space/record URI formats, own-repo
writes on plain session auth, and `@atproto/oauth-scopes`. All spec changes are
collected in proposals PR #125.

Self-hosting the alpha PDS now needs migrations on both the account-manager and
actor-store databases plus the KEM backfill; the atproto repo carries an agent
prompt for it at `alpha-migrations/prompt-10-22-26.md`. The image was also
rebuilt on a newer Node after the eMudhra CA compromise.

The Docker image name and whether it tracks the latest build are _unverified_
(the registry tag listing needs auth).

## What changed in `…20261029171913`

Read off the `…20261029171913` tarballs (`@atproto/api` types, `@atproto/pds`
`space-policy/`) alongside Bluesky's agent prompt
`alpha-migrations/prompt-10-29-26.md`.

| Change                                                                                                        | Spec PR / impl         | Where it hit us                                                             |
| ------------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| `simplespace` removed; create/get/update/deleteSpace move to `com.atproto.space`                              | proposals #119 / #5764 | `SpacesClient`, mirror, fake, tests                                         |
| `readPolicy` + `writePolicy` + `appAccess` → one `policy` (`personalspace` / `memberspace` / `managedspace`)  | #119 / #5764           | `PERSONAL_SPACE_POLICY`, second client, (since removed) app-access route    |
| `updateSpace` replaces the policy wholesale; `{space, policy}` both required                                  | #119 / #5764           | the (since removed) app-access route reads the policy and sends it all back |
| `getSpace` is owner-only; a credential is refused                                                             | #119 / #5764           | none (only the owner calls it), fake                                        |
| Member methods move to `com.atproto.memberspace`; `PolicyMismatch` elsewhere                                  | #119 / #5764           | `SpacesClient` (unused by the spike)                                        |
| `getSpaceCredential` checks the user first; a refused user gets `SpaceNotFound`, not `UserNotAuthorized`      | #119 / #5764           | lifecycle's outsider step accepts it; fake                                  |
| `removeWriter`, `clearRecords`, `importRepo`, `exportSpaceMeta` / `importSpaceMeta`; published policy records | #128, #127, #129       | none (optional; not added)                                                  |

The saved-space is now created as a `com.atproto.personalspace.policy`: only the
owner reads, and no other writer is tracked. It has no app allow-list, so any app
the reader gives a delegation token gets a credential; that is deliberate (see
"A second app reading the space").

A space created on the Oct 22 alpha is converted by the reference PDS's
actor-store migration `006-space-policy` to a memberspace with no members and
nothing public. It stays readable only by its owner and keeps working, but the
mirror creates a space only when none exists, so it stays a memberspace. To
match new spaces, run `npm run second-client -- --to-personalspace` once (the
same goes for a space pinned with the removed allow-list toggle).
