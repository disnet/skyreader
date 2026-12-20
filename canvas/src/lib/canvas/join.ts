/**
 * Opening a canvas from its address (address.ts). The place the address named
 * is kept until it can be opened: across signing in, and across asking for
 * permission to open shared canvases, both of which come back to the bare app.
 * It's kept for this tab only, so tabs opened together each open their own.
 */

import { parsePlace, placePath, type Place } from './address';

const PENDING = 'canvas:openShared';
const ASKED = 'canvas:sharingAsked';

/** The link members of a shared canvas are sent. */
export function sharedLink(authority: string, rkey: string, origin = location.origin): string {
  return `${origin}${placePath({ authority, rkey })}`;
}

/** Keep the place the address bar names, if it names one, for once signed in. */
export function takeLinkFromAddress() {
  const place = parsePlace(location);
  if (!place) return;
  // An old `/?shared=` link reads as the new address from here on.
  if (new URLSearchParams(location.search).has('shared')) history.replaceState(history.state, '', placePath(place));
  sessionStorage.setItem(PENDING, JSON.stringify(place));
}

export function pendingLink(): Place | null {
  const kept = sessionStorage.getItem(PENDING);
  if (!kept) return null;
  try {
    const p = JSON.parse(kept) as Place;
    // Checked as an address would be.
    return typeof p?.rkey === 'string' ? parsePlace(new URL(placePath(p), location.origin)) : null;
  } catch {
    return null;
  }
}

export function clearPendingLink() {
  sessionStorage.removeItem(PENDING);
  sessionStorage.removeItem(ASKED);
}

/** Ask for the sharing grant at most once per link, so a refusal doesn't loop through sign-in. */
export function askedForSharing(): boolean {
  return sessionStorage.getItem(ASKED) === '1';
}

export function markAskedForSharing() {
  sessionStorage.setItem(ASKED, '1');
}
