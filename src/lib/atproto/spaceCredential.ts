/**
 * Reading a space through a space credential: how you read other members'
 * repos in a shared space (your own you read with your session).
 *
 *   1. `com.atproto.space.getDelegationToken` on your own PDS, with your
 *      session: a single-use delegation token (60s).
 *   2. `com.atproto.space.authorizeSpaceSync` on the space authority's PDS, an
 *      unauthenticated POST carrying the space, that token and a fresh P-256
 *      `did:key`: a credential bound to that key (10 min).
 *
 * Every read then sends `Authorization: Atproto-Space-Credential <credential>`,
 * an `atproto-space-audience` DID (the repo read, or the authority for
 * space-host methods such as listWriters) and an RFC 9421 signature over both.
 *
 * Ported from Skyreader's backend (services/spaces/credential.ts and
 * http-signature.ts), which was checked against @atproto/space; WebCrypto
 * only, so it runs in the browser. The private key lives only in memory.
 */

import { XrpcError, xrpcGet, type FetchSession } from './xrpc';

export const SPACE_CREDENTIAL_AUTH_SCHEME = 'Atproto-Space-Credential';
const SIGNATURE_LABEL = 'sig';
const SIGNATURE_TAG = 'atproto-space-credential';
const CREDENTIAL_TTL_SEC = 600;
/** Re-mint this long before expiry, so a request in flight can't outlive it. */
const EXPIRY_MARGIN_MS = 60_000;

export interface SpaceSigningKey {
  privateKey: CryptoKey;
  /** `did:key:z…` of the public half, sent as `credentialKey`. */
  did: string;
}

export async function generateSpaceSigningKey(): Promise<SpaceSigningKey> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  return { privateKey: pair.privateKey, did: p256DidKey(raw) };
}

const P256_PUB_MULTICODEC = [0x80, 0x24];

/** `did:key` for an uncompressed (0x04‖x‖y) P-256 public key. */
export function p256DidKey(uncompressed: Uint8Array): string {
  if (uncompressed.length !== 65 || uncompressed[0] !== 0x04) throw new Error('expected an uncompressed P-256 public key');
  const compressed = new Uint8Array(33);
  compressed[0] = 0x02 | (uncompressed[64] & 1);
  compressed.set(uncompressed.subarray(1, 33), 1);
  return `did:key:z${base58btc(new Uint8Array([...P256_PUB_MULTICODEC, ...compressed]))}`;
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58btc(bytes: Uint8Array): string {
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '';
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += '1';
  }
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58[digits[i]];
  return out;
}

const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** WebCrypto doesn't normalise ECDSA signatures; atproto only accepts low-S ones. */
export function lowS(sig: Uint8Array): Uint8Array {
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const s = BigInt('0x' + hex(sig.slice(32)));
  if (s <= P256_N / 2n) return sig;
  const flipped = (P256_N - s).toString(16).padStart(64, '0');
  const out = sig.slice();
  for (let i = 0; i < 32; i++) out[32 + i] = parseInt(flipped.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The headers that present a credential to one audience. */
export async function signatureHeaders(key: SpaceSigningKey, authorization: string, audience: string): Promise<Record<string, string>> {
  const params = `("authorization" "atproto-space-audience");tag="${SIGNATURE_TAG}"`;
  const base = [`"authorization": ${authorization.trim()}`, `"atproto-space-audience": ${audience.trim()}`, `"@signature-params": ${params}`].join('\n');
  const sig = lowS(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, new TextEncoder().encode(base))));
  return {
    authorization,
    'atproto-space-audience': audience,
    'signature-input': `${SIGNATURE_LABEL}=${params}`,
    signature: `${SIGNATURE_LABEL}=:${btoa(String.fromCharCode(...sig))}:`,
  };
}

/** `exp` (seconds) of a JWT, unverified: only for knowing when to re-mint. */
export function jwtExpiry(jwt: string): number | null {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

export class SpaceCredential {
  constructor(
    readonly token: string,
    readonly key: SpaceSigningKey,
    /** Epoch ms. */
    readonly expiresAt: number,
  ) {}

  fresh(now = Date.now()) {
    return this.expiresAt - EXPIRY_MARGIN_MS > now;
  }

  headers(audience: string) {
    return signatureHeaders(this.key, `${SPACE_CREDENTIAL_AUTH_SCHEME} ${this.token}`, audience);
  }
}

/** Legs 1 and 2: a credential for reading `space`, whose authority's PDS is `authorityPds`. */
export async function mintCredential(session: FetchSession, space: string, authorityPds: string, fetchImpl: typeof fetch = fetch): Promise<SpaceCredential> {
  const { token: delegationToken } = await xrpcGet<{ token: string }>(session, 'com.atproto.space.getDelegationToken', { space });
  const key = await generateSpaceSigningKey();
  const res = await fetchImpl(`${authorityPds}/xrpc/com.atproto.space.authorizeSpaceSync`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ space, credentialKey: key.did, delegationToken }),
  });
  const body = (await res.json().catch(() => undefined)) as { credential?: unknown; error?: string; message?: string } | undefined;
  if (!res.ok) throw new XrpcError(res.status, body?.error, body?.message ?? body?.error ?? `HTTP ${res.status}`);
  if (typeof body?.credential !== 'string' || !body.credential) throw new XrpcError(res.status, 'InvalidResponse', 'The space gave no credential');
  const exp = jwtExpiry(body.credential);
  return new SpaceCredential(body.credential, key, exp !== null ? exp * 1000 : Date.now() + CREDENTIAL_TTL_SEC * 1000);
}

/** A GET on `host` presenting the credential to `audience`. */
export async function credentialGet<T>(
  host: string,
  credential: SpaceCredential,
  audience: string,
  nsid: string,
  params: Record<string, string | number | undefined>,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  const res = await fetchImpl(`${host}/xrpc/${nsid}?${q}`, { headers: { accept: 'application/json', ...(await credential.headers(audience)) } });
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  throw new XrpcError(res.status, body.error, body.message ?? body.error ?? `HTTP ${res.status}`);
}
