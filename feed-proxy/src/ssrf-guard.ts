/**
 * SSRF guard for outbound fetches to caller-controlled URLs.
 *
 * The proxy fetches feed/article URLs and AT-Proto PDS endpoints supplied — directly
 * or indirectly via did:web service endpoints — by callers. Without validation those
 * fetches can be aimed at the loopback interface, the Fly private network, or the
 * cloud metadata endpoint (169.254.169.254): a classic SSRF / local-resource read.
 *
 * `safeFetch` enforces, on the initial URL AND on every redirect hop:
 *   - scheme is http/https (blocks file:, gopher:, data:, ...)
 *   - no embedded credentials (user:pass@host)
 *   - the host does not resolve to a private/loopback/link-local/ULA/CGNAT/metadata
 *     address (IPv4 and IPv6, including IPv4-mapped IPv6)
 *   - the connection goes to an address that was checked, not to whatever a second
 *     DNS lookup would return
 */
import { lookup } from 'node:dns/promises';
import { connect, isIP } from 'node:net';

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

// Cap manual redirect following. Matches the spirit of the old redirect:'follow'
// while keeping each hop under SSRF validation.
const MAX_REDIRECTS = 5;

type LookupFn = (host: string) => Promise<Array<{ address: string }>>;

// Resolver is injectable so the guard's name→IP rejection can be unit-tested without
// real network. Default uses the system resolver.
let customLookup: LookupFn | null = null;
export function __setDnsLookupForTests(fn: LookupFn | null): void {
  customLookup = fn;
}

// Parse an IPv4 dotted-quad to its 32-bit integer, or null if not well-formed IPv4.
function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const octet = Number(p);
    if (octet > 255) return null;
    n = (n << 8) | octet;
  }
  return n >>> 0;
}

function isPrivateIPv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  const inRange = (base: string, bits: number): boolean => {
    const b = ipv4ToInt(base);
    if (b === null) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (b & mask);
  };
  return (
    inRange('0.0.0.0', 8) || // "this" network
    inRange('10.0.0.0', 8) || // private
    inRange('100.64.0.0', 10) || // CGNAT
    inRange('127.0.0.0', 8) || // loopback
    inRange('169.254.0.0', 16) || // link-local incl. 169.254.169.254 metadata
    inRange('172.16.0.0', 12) || // private
    inRange('192.0.0.0', 24) || // IETF protocol assignments
    inRange('192.168.0.0', 16) || // private
    inRange('198.18.0.0', 15) || // benchmarking
    inRange('224.0.0.0', 4) || // multicast
    inRange('240.0.0.0', 4) // reserved
  );
}

// Public IPv6 is allocated only from 2000::/3, so anything outside it is refused:
// loopback, link-local, ULA (incl. Fly 6PN fdaa::), multicast, and addresses that
// embed an IPv4 one (mapped, compatible, NAT64), however they're spelled. 6to4
// (2002::/16) is inside the range but embeds an IPv4 address too. An embedded
// address is refused even when it's public: no real site needs one.
function isPrivateIPv6(ip: string): boolean {
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return (first & 0xe000) !== 0x2000 || first === 0x2002;
}

export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isPrivateIPv4(ip);
  if (kind === 6) return isPrivateIPv6(ip);
  return false; // not an IP literal
}

/**
 * Validate one URL: http(s) scheme, no embedded credentials, and that every
 * resolved address is public. Throws SsrfBlockedError on any violation. Returns the
 * addresses the host resolved to, or none when there was nothing to look up.
 */
async function resolvePublicUrl(raw: string): Promise<string[]> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SsrfBlockedError(`Invalid URL: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new SsrfBlockedError(`Blocked non-http(s) scheme: ${u.protocol}`);
  }
  if (u.username || u.password) {
    throw new SsrfBlockedError('Blocked URL with embedded credentials');
  }
  const host = u.hostname.replace(/^\[|\]$/g, ''); // strip IPv6 literal brackets

  // Host is already an IP literal — check it directly, no DNS.
  if (isIP(host)) {
    if (isPrivateAddress(host)) {
      throw new SsrfBlockedError(`Blocked private address: ${host}`);
    }
    return [];
  }

  // Resolve the name and reject if ANY returned address is private. The mocked-fetch
  // unit suites use unresolvable placeholder hosts (e.g. pds.example.com) and stub
  // global fetch, so when running under the test runner with no injected resolver we
  // skip real DNS; production (NODE_ENV unset) always resolves. The ssrf-guard's own
  // tests inject a resolver to exercise this branch.
  if (!customLookup && process.env.NODE_ENV === 'test') return [];

  let addrs: Array<{ address: string }>;
  try {
    addrs = customLookup ? await customLookup(host) : await lookup(host, { all: true });
  } catch {
    throw new SsrfBlockedError(`Could not resolve host: ${host}`);
  }
  if (addrs.length === 0) {
    throw new SsrfBlockedError(`Host did not resolve: ${host}`);
  }
  for (const { address } of addrs) {
    if (isPrivateAddress(address)) {
      throw new SsrfBlockedError(`Host ${host} resolves to private address ${address}`);
    }
  }
  return addrs.map(({ address }) => address);
}

/** Validate one URL as `resolvePublicUrl` does, for a caller that isn't fetching it yet. */
export async function assertPublicUrl(raw: string): Promise<void> {
  await resolvePublicUrl(raw);
}

/**
 * Choose which of a host's checked addresses to fetch from. fetch() does this itself
 * for a name, but not for a pinned address, so a host with one dead address would fail
 * whenever that one came first. IPv4 leads because not every machine has an IPv6 route,
 * and the list is capped because whoever runs the host's DNS writes it. When nothing
 * answers, the first address is returned and fetch() reports the failure.
 */
export async function pickReachable(addresses: string[], port: number): Promise<string> {
  const candidates = [
    ...addresses.filter((a) => isIP(a) === 4).slice(0, 3),
    ...addresses.filter((a) => isIP(a) === 6).slice(0, 2),
  ];
  if (candidates.length === 1) return candidates[0];
  return new Promise((resolve) => {
    const socket = connect({
      host: 'checked.invalid', // never looked up: `lookup` answers for it
      port,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 1000,
      lookup: (_host, _options, callback) =>
        callback(
          null,
          candidates.map((address) => ({ address, family: isIP(address) }))
        ),
    });
    const finish = () => {
      clearTimeout(timer);
      resolve(candidates.find((a) => a === socket.remoteAddress) ?? candidates[0]);
      socket.destroy();
    };
    const timer = setTimeout(finish, 4000);
    socket.on('connect', finish);
    socket.on('error', finish);
  });
}

/**
 * Fetch `url` from one of the addresses its host was checked against, so fetch()
 * never looks the name up again. The Host header and the TLS server name (which the
 * certificate is verified against) stay the real host's.
 */
async function fetchPinned(url: string, init: RequestInit, addresses: string[]): Promise<Response> {
  if (addresses.length === 0) return fetch(url, init);
  const { host, hostname, port, protocol } = new URL(url);
  const address = await pickReachable(
    addresses,
    Number(port) || (protocol === 'https:' ? 443 : 80)
  );
  const pinned = new URL(url);
  pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
  try {
    const response = await fetch(pinned.href, {
      ...init,
      headers: mergeHeaders(init.headers, { Host: host }),
      tls: { serverName: hostname.replace(/\.$/, '') },
    });
    // Callers read `url` as the page's own address.
    Object.defineProperty(response, 'url', { value: url });
    return response;
  } catch (error) {
    // Bun's messages quote the URL, and they reach readers and logs. A timeout is a
    // DOMException, whose message is read-only and has no URL.
    if (error instanceof Error && !(error instanceof DOMException)) {
      error.message = error.message.replaceAll(pinned.host, () => host);
    }
    throw error;
  }
}

export interface SafeFetchHooks {
  /**
   * Called before every hop with the URL actually about to be fetched — hop 0 is
   * the original URL, hop >= 1 a redirect target. Headers it returns are merged
   * over `init.headers` for that hop alone, which is how a signature bound to
   * the request target (Web Bot Auth covers `@authority`) stays valid across a
   * redirect instead of being replayed against the wrong host. Throwing aborts
   * the chain, so it doubles as a per-hop policy gate.
   */
  beforeHop?: (url: string, hop: number) => Promise<Record<string, string> | void>;
}

// Merge per-hop headers over the caller's, keeping a plain-object `headers` a
// plain object (every caller in this repo passes one) and only reaching for
// Headers when the caller used a form that needs it.
function mergeHeaders(base: HeadersInit | undefined, extra: Record<string, string>): HeadersInit {
  if (base === undefined || (!Array.isArray(base) && !(base instanceof Headers))) {
    return { ...(base as Record<string, string> | undefined), ...extra };
  }
  const merged = new Headers(base);
  for (const [name, value] of Object.entries(extra)) merged.set(name, value);
  return merged;
}

/**
 * Drop-in replacement for fetch() for caller-controlled URLs. Validates the target
 * is a public http(s) endpoint and follows redirects manually, re-validating every
 * hop. The caller's `redirect` option is ignored (always manual internally).
 */
export async function safeFetch(
  input: string,
  init: RequestInit = {},
  hooks: SafeFetchHooks = {}
): Promise<Response> {
  let url = input;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const addresses = await resolvePublicUrl(url);
    const extra = hooks.beforeHop ? await hooks.beforeHop(url, hop) : undefined;
    const headers = extra ? mergeHeaders(init.headers, extra) : init.headers;
    const response = await fetchPinned(url, { ...init, headers, redirect: 'manual' }, addresses);

    const isRedirect =
      response.status >= 300 && response.status < 400 && response.headers.has('location');
    if (!isRedirect) return response;

    const location = response.headers.get('location')!;
    // Free the redirect response body before chasing the next hop.
    await response.body?.cancel().catch(() => {});
    url = new URL(location, url).toString();
  }
  throw new SsrfBlockedError(`Too many redirects (>${MAX_REDIRECTS})`);
}
