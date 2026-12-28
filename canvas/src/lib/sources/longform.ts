/**
 * Long-form writing: standard.site documents (written by Leaflet, pckt,
 * Offprint and other blogging apps) and older WhiteWind entries. Both are
 * public records in the author's repo.
 *
 * site.standard.document: { site (at:// publication or https:// url), path?,
 *   title, description?, coverImage? (blob), content? (open union),
 *   textContent?, tags?, publishedAt, updatedAt? }
 * site.standard.publication: { url, name, description?, icon? }
 * com.whtwnd.blog.entry: { content (markdown), title?, subtitle?, createdAt?,
 *   visibility? ('public' | 'url' | 'author') }
 */

import { getPublicRecord, listPublicRecords, resolvePds, type PublicRecord } from '../atproto/identity';
import { hostOf } from '../links/meta';
import { parseAtUri } from '../atproto/uri';
import { blobUrls, blockText, contentBlob, fromContent, fromContentBlob, fromMarkdown, tidyBlocks, type Block } from './articleBody';
import { STANDARD_DOCUMENT, STANDARD_PUBLICATION, WHTWND_ENTRY } from '../nsid';

interface BlobRef {
  ref?: { $link?: string };
  mimeType?: string;
}

export interface StandardDocumentValue {
  site?: string;
  path?: string;
  title?: string;
  description?: string;
  coverImage?: BlobRef;
  content?: unknown;
  textContent?: string;
  tags?: string[];
  publishedAt?: string;
  updatedAt?: string;
}

export interface StandardPublicationValue {
  url?: string;
  name?: string;
  description?: string;
}

export interface WhtwndEntryValue {
  content?: string;
  title?: string;
  subtitle?: string;
  createdAt?: string;
  visibility?: 'public' | 'url' | 'author' | string;
  isDraft?: boolean;
}

export interface ArticleSummary {
  uri: string;
  cid: string;
  title: string;
  description?: string;
  /** Where to read it on the web, when that can be worked out. */
  url?: string;
  /** The publication's name, or the site's host. */
  site?: string;
  cover?: string;
  publishedAt?: string;
  /** The text, one entry per paragraph, heading or list item. Plain text only; for search and reading time. */
  paragraphs: string[];
  /** The text with its structure and styling, for the card. */
  blocks: Block[];
  /**
   * When the record keeps its content in a blob (a long pckt post, say), where
   * to fetch it and how to read it. The card loads it; `blocks` is empty until then.
   */
  body?: { url: string; format: 'pckt' | 'markdown' | 'leaflet'; pds?: string; did: string };
  words: number;
  /** A WhiteWind entry only its author can see in WhiteWind. */
  draft?: boolean;
  /** For a Lichen note (lichen.ts), its wiki, and which edit of the note this is. `publishedAt` is when that was made. */
  wiki?: { uri: string; name: string; revision: string };
}

export interface Publication {
  name?: string;
  url?: string;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Limits, so one enormous record can't stall the canvas or the library. */
const MAX_PARAGRAPHS = 2000;
const MAX_CHARS = 200_000;
const MAX_TITLE = 300;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** At most MAX_PARAGRAPHS paragraphs and MAX_CHARS characters, cutting the last one short. */
function capParagraphs(ps: string[]): string[] {
  const out: string[] = [];
  let left = MAX_CHARS;
  for (const p of ps) {
    if (out.length >= MAX_PARAGRAPHS || left <= 0) break;
    out.push(clip(p, left));
    left -= p.length;
  }
  return out;
}

/** Only http(s) links are made clickable. */
function webUrl(url: string | undefined) {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** A document's address on the web: the publication's (or loose site's) url plus its path. */
export function documentUrl(base: string | undefined, path: string | undefined): string | undefined {
  const root = webUrl(base);
  if (!root) return undefined;
  const p = str(path);
  if (!p) return root;
  const u = new URL(root);
  u.search = '';
  u.hash = '';
  try {
    // The path may carry its own query or fragment.
    const rel = new URL((p.startsWith('/') ? p : `/${p}`), 'https://x.invalid');
    u.pathname = u.pathname.replace(/\/+$/, '') + rel.pathname;
    u.search = rel.search;
    u.hash = rel.hash;
  } catch {
    return root;
  }
  return u.href;
}

/**
 * Text from a standard.site `content` union we don't otherwise know. Leaflet
 * (pub.leaflet.content) and others keep each block's text in a `plaintext`
 * field, so those are collected in document order. Capped so a huge record
 * can't stall the canvas.
 */
export function plaintextBlocks(content: unknown, max = 2000): string[] {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (out.length >= max || depth > 40 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const t = str(o.plaintext);
    if (t) out.push(t);
    for (const [k, x] of Object.entries(o)) if (k !== 'plaintext' && k !== 'facets') walk(x, depth + 1);
  };
  walk(content, 0);
  return out;
}

/** Plain text into paragraphs: blank lines split them, single line breaks are kept within one. */
export function textParagraphs(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

const countWords = (ps: string[]) => ps.reduce((n, p) => n + (p.match(/\S+/g)?.length ?? 0), 0);

function blobUrl(pds: string | undefined, did: string, blob: BlobRef | undefined) {
  const cid = str(blob?.ref?.$link);
  const type = str(blob?.mimeType);
  if (!pds || !cid || !type?.startsWith('image/')) return undefined;
  return `${pds}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid })}`;
}

export function summarizeDocument(
  rec: PublicRecord<StandardDocumentValue>,
  pub: Publication | undefined,
  pds?: string,
): ArticleSummary {
  const v = rec.value;
  const did = parseAtUri(rec.uri)?.repo ?? '';
  const looseSite = str(v.site)?.startsWith('http') ? str(v.site) : undefined;
  const base = pub?.url ?? looseSite;
  const blobs = blobUrls(pds, did);
  const inBlob = contentBlob(v.content);
  const bodyUrl = inBlob && blobs(inBlob.cid);
  let blocks = bodyUrl ? [] : tidyBlocks(fromContent(v.content, blobs) ?? []);
  let paragraphs = textParagraphs(v.textContent);
  if (!paragraphs.length && blocks.length) paragraphs = blockText(blocks);
  if (!paragraphs.length) paragraphs = plaintextBlocks(v.content);
  paragraphs = capParagraphs(paragraphs);
  // A content type with no renderer here (or none at all), or content still to fetch: the plain text.
  if (!blocks.length) blocks = paragraphs.map((t) => ({ t: 'p', spans: [{ text: t }] }));
  const url = documentUrl(base, v.path);
  return {
    uri: rec.uri,
    cid: rec.cid,
    title: clip(str(v.title) ?? 'Untitled', MAX_TITLE),
    description: clip(str(v.description) ?? '', 2000) || undefined,
    url,
    site: clip(str(pub?.name) ?? hostOf(base) ?? '', MAX_TITLE) || undefined,
    cover: blobUrl(pds, did, v.coverImage),
    publishedAt: str(v.publishedAt),
    paragraphs,
    blocks,
    body: bodyUrl && inBlob ? { url: bodyUrl, format: inBlob.format, pds, did } : undefined,
    words: countWords(paragraphs),
  };
}

export function summarizeWhtwnd(rec: PublicRecord<WhtwndEntryValue>): ArticleSummary {
  const v = rec.value;
  const p = parseAtUri(rec.uri);
  const blocks = tidyBlocks(fromMarkdown(typeof v.content === 'string' ? v.content.slice(0, 200_000) : undefined));
  const paragraphs = capParagraphs(blockText(blocks));
  return {
    uri: rec.uri,
    cid: rec.cid,
    title: clip(str(v.title) ?? paragraphs[0] ?? 'Untitled', str(v.title) ? MAX_TITLE : 120),
    description: clip(str(v.subtitle) ?? '', 2000) || undefined,
    url: p ? `https://whtwnd.com/${p.repo}/${p.rkey}` : undefined,
    site: 'WhiteWind',
    publishedAt: str(v.createdAt),
    paragraphs,
    blocks,
    words: countWords(paragraphs),
    draft: v.visibility === 'author' || v.isDraft === true || undefined,
  };
}

const MAX_BODY_BYTES = 5_000_000;

/** A post's content kept in a blob, fetched and turned into blocks. */
export async function fetchArticleBody(body: NonNullable<ArticleSummary['body']>): Promise<Block[]> {
  const ctrl = new AbortController();
  const res = await fetch(body.url, { signal: ctrl.signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    ctrl.abort();
    throw new Error('Too long to show');
  }
  // Read with a byte count, since the PDS needn't say how long it is.
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        ctrl.abort();
        throw new Error('Too long to show');
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  const text = reader ? new TextDecoder().decode(bytes) : await res.text();
  const blocks = tidyBlocks(fromContentBlob(body.format, text, blobUrls(body.pds, body.did)));
  if (!blocks.length) throw new Error('The post’s content is empty');
  return blocks;
}

const pubCache = new Map<string, Promise<Publication | undefined>>();

/** A publication by at:// URI, read once per session. Undefined when it's gone. */
export function publication(uri: string): Promise<Publication | undefined> {
  let hit = pubCache.get(uri);
  if (!hit) {
    hit = getPublicRecord<StandardPublicationValue>(uri).then(
      (r) => ({ name: str(r.value?.name), url: webUrl(str(r.value?.url)) }),
      () => {
        pubCache.delete(uri);
        return undefined;
      },
    );
    pubCache.set(uri, hit);
  }
  return hit;
}

const ok = <T>(records: T[]) => ({ records });
const fail = (error: unknown) => ({ error });

async function pdsOf(did: string) {
  try {
    return await resolvePds(did);
  } catch {
    return undefined;
  }
}

/**
 * The publication a document names, if it's in the document's own repo.
 * Anyone can point `site` at someone else's publication; that one isn't
 * trusted for the name or link.
 */
function ownPublicationUri(docUri: string, site: unknown): string | undefined {
  const s = str(site);
  if (!s?.startsWith('at://')) return undefined;
  const pub = parseAtUri(s);
  const doc = parseAtUri(docUri);
  return pub && doc && pub.repo === doc.repo && pub.collection === STANDARD_PUBLICATION ? s : undefined;
}

/** One standard.site document or WhiteWind entry, for a card. */
export async function getArticle(uri: string): Promise<ArticleSummary> {
  const p = parseAtUri(uri);
  if (p?.collection === WHTWND_ENTRY) return summarizeWhtwnd(await getPublicRecord<WhtwndEntryValue>(uri));
  const rec = await getPublicRecord<StandardDocumentValue>(uri);
  const site = ownPublicationUri(rec.uri, rec.value?.site);
  const did = parseAtUri(rec.uri)?.repo ?? '';
  const [pub, pds] = await Promise.all([site ? publication(site) : undefined, pdsOf(did)]);
  return summarizeDocument(rec, pub, pds);
}

/** Everything you've published as long-form writing, newest first. */
export async function loadArticles(did: string): Promise<ArticleSummary[]> {
  // One source failing shouldn't hide the other; fail only when both do.
  const [docList, pubs, wwList, pds] = await Promise.all([
    listPublicRecords<StandardDocumentValue>(did, STANDARD_DOCUMENT).then(ok, fail),
    listPublicRecords<StandardPublicationValue>(did, STANDARD_PUBLICATION).catch(() => []),
    listPublicRecords<WhtwndEntryValue>(did, WHTWND_ENTRY).then(ok, fail),
    pdsOf(did),
  ]);
  if ('error' in docList && 'error' in wwList) throw docList.error;
  const docs = 'error' in docList ? [] : docList.records;
  const whtwnd = 'error' in wwList ? [] : wwList.records;
  const mine = new Map<string, Publication>();
  for (const r of pubs) {
    const pub = { name: str(r.value?.name), url: webUrl(str(r.value?.url)) };
    mine.set(r.uri, pub);
    pubCache.set(r.uri, Promise.resolve(pub));
  }
  // A malformed record is skipped, not the whole list.
  const docsOut = await Promise.all(
    docs.map(async (r) => {
      try {
        const site = ownPublicationUri(r.uri, r.value?.site);
        const pub = site ? (mine.get(site) ?? (await publication(site))) : undefined;
        return [summarizeDocument(r, pub, pds)];
      } catch {
        return [];
      }
    }),
  );
  const out = docsOut.flat();
  for (const r of whtwnd) {
    try {
      out.push(summarizeWhtwnd(r));
    } catch {
      // skip it
    }
  }
  const time = (a: ArticleSummary) => Date.parse(a.publishedAt ?? '') || 0;
  return out.sort((a, b) => time(b) - time(a));
}
