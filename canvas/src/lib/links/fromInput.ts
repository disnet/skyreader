/**
 * Turning something pasted (a web link, an at:// URI) into what goes on the
 * canvas: the atproto record it is when that can be worked out, or else a
 * plain link card.
 */

import { getPublicRecord, resolveHandle } from '../atproto/identity';
import { atUriCandidates, normalizeLink, unwrapLink } from '../atproto/fromUrl';
import { atUri, parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import type { Payload } from '../canvas/insert';
import { LINK_MAX } from '../canvas/model';
import { BSKY_PROFILE } from '../nsid';
import { seedLink } from '../canvas/resolve.svelte';
import { fetchLinkMeta } from './unfurl';

/** The record at a URI as it's stored (DID, not handle), or null when there's no such public record. */
async function findRecord(uri: string): Promise<{ uri: string; cid?: string } | null> {
  const p = parseAtUri(uri);
  if (!p) return null;
  try {
    const did = await resolveHandle(p.repo);
    // A profile card reads the appview, which knows accounts that never wrote a profile record.
    if (p.collection === BSKY_PROFILE) return { uri: atUri(did, p.collection, p.rkey) };
    const rec = await getPublicRecord(atUri(did, p.collection, p.rkey));
    return { uri: atUri(did, p.collection, p.rkey), cid: rec.cid };
  } catch {
    return null;
  }
}

const TRACKING = /^(utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid|igshid|ref_src)$/i;

/** A web address tidied for storing: tracking parameters and an empty fragment dropped. */
export function tidyUrl(input: string): string {
  const u = new URL(input.trim());
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  if (u.hash === '#') u.hash = '';
  return u.href;
}

export async function payloadFromInput(input: string): Promise<Payload> {
  const raw = unwrapLink(input);
  if (parseSpaceRecordUri(raw)) return { kind: 'space', uri: raw };
  const text = normalizeLink(input);
  if (!text) throw new Error('That doesn’t look like a web address or an at:// link.');

  for (const candidate of atUriCandidates(text)) {
    const rec = await findRecord(candidate);
    if (rec) return { kind: 'record', ...rec };
  }
  if (parseAtUri(text)) throw new Error('No public record at that address.');

  const url = tidyUrl(text);
  if (url.length > LINK_MAX) throw new Error('That link is too long to keep.');
  // The page may name the record it shows; otherwise it's a plain link.
  const meta = await fetchLinkMeta(url).catch(() => null);
  if (meta) for (const u of new Set([url, text])) seedLink(u, meta);
  if (meta?.atUri) {
    const rec = await findRecord(meta.atUri);
    if (rec) return { kind: 'record', ...rec };
  }
  return { kind: 'link', url };
}
