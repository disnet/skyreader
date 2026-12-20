/**
 * Plain XRPC calls to your PDS through the OAuth session (which DPoP-signs them).
 * epsilon only needs a handful of com.atproto.repo methods, so this stands in for
 * @atproto/api and keeps the bundle small.
 */

export interface FetchSession {
  fetchHandler(pathname: string, init?: RequestInit): Promise<Response>;
}

export class XrpcError extends Error {
  constructor(
    readonly status: number,
    readonly error: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

async function parse<T>(res: Response): Promise<T> {
  if (res.ok) {
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  throw new XrpcError(res.status, body.error, body.message ?? body.error ?? `HTTP ${res.status}`);
}

export async function xrpcGet<T>(
  session: FetchSession,
  nsid: string,
  params: Record<string, string | number | undefined>,
): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  return parse<T>(await session.fetchHandler(`/xrpc/${nsid}?${q}`, { method: 'GET' }));
}

export async function xrpcPost<T>(session: FetchSession, nsid: string, body: unknown): Promise<T> {
  return parse<T>(
    await session.fetchHandler(`/xrpc/${nsid}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}
