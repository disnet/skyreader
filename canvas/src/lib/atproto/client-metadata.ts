/**
 * OAuth client metadata for a deployed Skyreader Canvas, for a given origin. The same
 * function is burned into the bundle and serves /client-metadata.json (the Pages
 * Function in functions/), so the two can never disagree.
 */

import { ALL_SCOPES, scopeString } from './scopes';

export function clientMetadata(publicUrl: string) {
  const origin = publicUrl.replace(/\/$/, '');
  return {
    client_id: `${origin}/client-metadata.json`,
    client_name: 'Skyreader Canvas',
    client_uri: origin,
    logo_uri: `${origin}/icons/icon-512.png`,
    redirect_uris: [`${origin}/`] as [string],
    scope: scopeString(ALL_SCOPES),
    grant_types: ['authorization_code', 'refresh_token'] as ['authorization_code', 'refresh_token'],
    response_types: ['code'] as ['code'],
    token_endpoint_auth_method: 'none' as const,
    application_type: 'web' as const,
    dpop_bound_access_tokens: true as const,
  };
}
