/**
 * Turning something pasted (a web link, an at:// URI) into what goes on the
 * canvas: the atproto record it is when that can be worked out, or else a
 * plain link card.
 */

import { getPublicRecord, resolveHandle } from '../atproto/identity';
import { atUriCandidates, isLinkLike } from '../atproto/fromUrl';
import { atUri, parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import type { Payload } from '../canvas/insert';
import { LINK_MAX } from '../canvas/model';
import { seedLink } from '../canvas/resolve.svelte';
import { fetchLinkMeta } from './unfurl';

/** The record at a URI as it's stored (DID, not handle), or null when there's no such public record. */
async function findRecord(uri: string): Promise<{ uri: string; cid?: string } | null> {
  const p = parseAtUri(uri);
  if (!p) return null;
  try {
    const did = await resolveHandle(p.repo);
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
  const text = input.trim();
  if (parseSpaceRecordUri(text)) return { kind: 'space', uri: text };
  if (!isLinkLike(text)) throw new Error('Paste a web link or an at:// address.');

  for (const candidate of atUriCandidates(text)) {
    const rec = await findRecord(candidate);
    if (rec) return { kind: 'record', ...rec };
  }
  if (parseAtUri(text)) throw new Error('No public record at that address.');

  const url = tidyUrl(text);
  if (url.length > LINK_MAX) throw new Error('That link is too long to keep.');
  // The page may name the record it shows; otherwise it's a plain link.
  const meta = await fetchLinkMeta(url).catch(() => null);
  if (meta?.atUri) {
    const rec = await findRecord(meta.atUri);
    if (rec) return { kind: 'record', ...rec };
  }
  if (meta) seedLink(url, meta);
  return { kind: 'link', url };
}
