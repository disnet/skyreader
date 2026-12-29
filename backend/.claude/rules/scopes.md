---
paths:
  - 'src/config/scopes.ts'
  - 'src/routes/{auth,integrations,atmosphere,native-auth}.ts'
  - 'src/services/{scope-check,oauth}.ts'
---

# OAuth scopes

Integration writes are gated per-capability, not per-app: `POST /api/integrations/semble/connections`
(a `network.cosmik.connection` edge between two URLs) checks `SEMBLE_CONNECTION_SCOPES`, which is
deliberately **not** part of `SEMBLE_SCOPES` — folding it in would 403 every existing user's card
saves until they re-authed. `GET /api/integrations/status` reports the two separately
(`scopeStatus.semble` vs `scopeStatus.sembleConnections`). Same pattern as `PCKT_SCOPES` /
`ATMOSPHERE_SCOPES`; see `src/config/scopes.ts`.

**Scopes are progressive and checked semantically** — see [`docs/OAUTH_SCOPES.md`](../../../docs/OAUTH_SCOPES.md).
Sign-in asks for the base only; an optional feature (`ScopeFeature` in `src/config/scopes.ts`)
is requested the first time it's used, via `POST /api/auth/upgrade`, and a gate that fails
answers `insufficientScopesResponse('<feature>')` so the frontend can ask for exactly that.
Skyreader's own collections are requested through the `app.skyreader.authFull` permission set
once `OAUTH_PERMISSION_SETS` is on. Never compare `granted_scopes` strings directly: a PDS
returns a permission set expanded (`repo?collection=…`), so every check goes through
`grantsScopes()` in `src/services/scope-check.ts`.
