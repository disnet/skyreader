/**
 * Every canvas, and a card on it, has an address, so it can be opened in
 * another tab, bookmarked or sent:
 *
 * - `/c/{rkey}`: one of your canvases;
 * - `/shared/{owner did}/{rkey}`: a shared canvas, the link members are sent;
 * - either with `?card={node id}`: that card, selected and in view.
 *
 * Older links to shared canvases, `/?shared={owner did}/{rkey}`, still open.
 */

export interface Place {
  rkey: string;
  /** Set for a shared canvas: whose space it's in. */
  authority?: string;
  /** A card on it to select and show. */
  card?: string;
}

const RKEY = /^[A-Za-z0-9._~:-]{1,512}$/;
const DID = /^did:[a-z]+:[A-Za-z0-9._:%-]+$/;
const CARD = /^[A-Za-z0-9_-]{1,64}$/;

const okRkey = (s: string) => RKEY.test(s) && s !== '.' && s !== '..';

/** The path (and query) of a place, without the origin. */
export function placePath(p: Place): string {
  const path = p.authority ? `/shared/${p.authority}/${p.rkey}` : `/c/${p.rkey}`;
  return p.card ? `${path}?card=${encodeURIComponent(p.card)}` : path;
}

/** A `{did}/{rkey}` pair, as the old `?shared=` links carried it. */
export function parseSharedParam(value: string | null): { authority: string; rkey: string } | null {
  const m = value ? /^(did:[a-z]+:[A-Za-z0-9._:%-]+)\/([A-Za-z0-9._~:-]{1,512})$/.exec(value) : null;
  return m && okRkey(m[2]) ? { authority: m[1], rkey: m[2] } : null;
}

/** The place an address names, or null for one that names none (the bare app, or nonsense). */
export function parsePlace(url: { pathname: string; search: string }): Place | null {
  const query = new URLSearchParams(url.search);
  const cardParam = query.get('card');
  const card = cardParam && CARD.test(cardParam) ? cardParam : undefined;
  const legacy = parseSharedParam(query.get('shared'));
  if (legacy) return { ...legacy, ...(card ? { card } : {}) };
  const parts = url.pathname.split('/').filter(Boolean);
  let place: Place | null = null;
  if (parts[0] === 'c' && parts.length === 2 && okRkey(parts[1])) place = { rkey: parts[1] };
  else if (parts[0] === 'shared' && parts.length === 3 && DID.test(parts[1]) && okRkey(parts[2])) place = { authority: parts[1], rkey: parts[2] };
  return place && card ? { ...place, card } : place;
}
