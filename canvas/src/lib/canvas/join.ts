/**
 * Links to shared canvases: `/?shared={authority}/{rkey}`. A link opened while
 * signed out, or before this session can open shared canvases, is kept until
 * it can be, across the sign-in redirect.
 */

const PENDING = 'epsilon:openShared';
const ASKED = 'epsilon:sharingAsked';

export function sharedLink(authority: string, rkey: string, origin = location.origin): string {
  return `${origin}/?shared=${encodeURIComponent(`${authority}/${rkey}`)}`;
}

export function parseSharedParam(value: string | null): { authority: string; rkey: string } | null {
  const m = value ? /^(did:[a-z]+:[A-Za-z0-9._:%-]+)\/([A-Za-z0-9._~:-]{1,512})$/.exec(value) : null;
  return m ? { authority: m[1], rkey: m[2] } : null;
}

/** Take a shared-canvas link out of the address bar and keep it for once signed in. */
export function takeLinkFromAddress() {
  const url = new URL(location.href);
  const target = parseSharedParam(url.searchParams.get('shared'));
  if (!url.searchParams.has('shared')) return;
  url.searchParams.delete('shared');
  history.replaceState(history.state, '', url);
  if (target) localStorage.setItem(PENDING, `${target.authority}/${target.rkey}`);
}

export function pendingLink(): { authority: string; rkey: string } | null {
  return parseSharedParam(localStorage.getItem(PENDING));
}

export function clearPendingLink() {
  localStorage.removeItem(PENDING);
  localStorage.removeItem(ASKED);
}

/** Ask for the sharing grant at most once per link, so a refusal doesn't loop through sign-in. */
export function askedForSharing(): boolean {
  return localStorage.getItem(ASKED) === '1';
}

export function markAskedForSharing() {
  localStorage.setItem(ASKED, '1');
}
