/**
 * Lichen (lichen.wiki), shared wikis of Markdown notes on atproto.
 *
 * - `wiki.lichen.wiki`: a wiki's name and description, in its owner's repo.
 * - `wiki.lichen.note`: a note's title and slug, in the repo of whoever made it.
 *   Its text isn't there: every edit is a diff (`wiki.lichen.noteRevision`) in
 *   the repo of whoever made that.
 *
 * So notes are read from Lichen's public API (https://lichen.wiki/llms.txt),
 * which puts the diffs together. It's asked with no sign-in, so it answers only
 * for public wikis: a private one is "not found". Nothing here falls back to
 * the records, as one marked private can sit in a public repo.
 */

import { resolveHandle } from '../atproto/identity';
import { atUri, parseAtUri } from '../atproto/uri';
import { blockText, type Block } from './articleBody';
import { LICHEN_WEB, noteUrl, wikiUrl } from './lichenUrl';
import type { ArticleSummary } from './longform';

export interface LichenWiki {
  uri: string;
  name: string;
  description?: string;
  url: string;
  noteCount: number;
  /** You own it, rather than write in it. Only in your own list. */
  yours?: boolean;
}

/** A note as its wiki lists it: no text. */
export interface LichenNoteEntry {
  uri: string;
  title: string;
  url: string;
  /** Its latest edit, to tell when a card's text is out of date. */
  revision: string;
}

/** A wiki as Lichen's API gives it. */
interface WikiView {
  uri: string;
  did: string;
  ownerHandle?: string;
  slug: string;
  name: string;
  description?: string;
  noteCount?: number;
  homeSlug?: string;
  role?: string;
}

interface NoteView {
  uri: string;
  wiki: string;
  slug: string;
  title: string;
  content: string;
  latestRevisionUri: string;
  updatedAt?: string;
}

const READ_MS = 20_000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Calls in flight, and until when Lichen has asked everyone to wait. */
const line = { active: 0, waiting: [] as (() => void)[], until: 0 };

/**
 * One call to Lichen. It allows 120 a minute from one address, so a canvas of
 * many notes is told to wait: every call then waits, and they go on a few at a
 * time. Notes' texts let the rest go first, as each needs its wiki too.
 */
async function ask<T>(method: string, params: Record<string, string>): Promise<T> {
  if (line.active >= 6) await new Promise<void>((go) => (method === 'getNote' ? line.waiting.push(go) : line.waiting.unshift(go)));
  else line.active++;
  try {
    return await call<T>(method, params);
  } finally {
    // The place in line is handed on, or given up.
    const go = line.waiting.shift();
    if (go) go();
    else line.active--;
  }
}

async function call<T>(method: string, params: Record<string, string>): Promise<T> {
  for (let tries = 0; ; tries++) {
    while (Date.now() < line.until) await pause(line.until - Date.now());
    const res = await fetch(`${LICHEN_WEB}/xrpc/wiki.lichen.${method}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(READ_MS) });
    if (res.ok) return (await res.json()) as T;
    if (res.status === 429 && tries < 4) {
      const after = Number(res.headers.get('retry-after'));
      line.until = Math.max(line.until, Date.now() + Math.min(after > 0 ? after : 10, 60) * 1000);
      continue;
    }
    const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
    if (body?.error === 'NotFound') throw new Error(method === 'getNote' ? 'Not on Lichen: this note was deleted, or its wiki is private' : 'Not on Lichen: this wiki was deleted, or it’s private');
    if (body?.error === 'NoteDeleted') throw new Error('This note was deleted');
    throw new Error(res.status === 429 ? 'Lichen is busy. Try again in a minute.' : (body?.message ?? `Lichen: HTTP ${res.status}`));
  }
}

/** A record's address with its owner's DID, as Lichen knows it. */
async function canonical(uri: string): Promise<string> {
  const at = parseAtUri(uri);
  if (!at) throw new Error('Unrecognized address');
  return atUri(await resolveHandle(at.repo), at.collection, at.rkey);
}

const owner = (w: WikiView) => w.ownerHandle ?? w.did;
/** The front page's address is the wiki's own. */
const urlOf = (w: WikiView, slug: string) => (slug === (w.homeSlug ?? 'home') ? wikiUrl(owner(w), w.slug) : noteUrl(owner(w), w.slug, slug));

function summarizeWiki(w: WikiView): LichenWiki {
  return {
    uri: w.uri,
    name: w.name?.trim() || 'Untitled wiki',
    description: w.description?.trim() || undefined,
    url: wikiUrl(owner(w), w.slug),
    noteCount: w.noteCount ?? 0,
    yours: w.role ? w.role === 'owner' : undefined,
  };
}

/** Wikis read this session: every note's card needs its wiki's name and address. */
const wikis = new Map<string, Promise<WikiView>>();
function wikiView(uri: string, fresh = false): Promise<WikiView> {
  let hit = fresh ? undefined : wikis.get(uri);
  if (!hit) {
    hit = ask<WikiView>('getWiki', { uri });
    hit.catch(() => wikis.get(uri) === hit && wikis.delete(uri));
    wikis.set(uri, hit);
  }
  return hit;
}

export async function getWiki(uri: string): Promise<LichenWiki> {
  return summarizeWiki(await wikiView(await canonical(uri)));
}

async function summarizeNote(note: NoteView, wiki: WikiView): Promise<ArticleSummary> {
  const { lichenBlocks } = await import('./lichenMarkdown').catch(() => {
    throw new Error('Couldn’t show this note. Try again, or update your browser.');
  });
  const title = note.title?.trim() || 'Untitled note';
  const blocks: Block[] = lichenBlocks(note.content ?? '', { wikiUri: wiki.uri, owner: owner(wiki), wikiSlug: wiki.slug, slug: note.slug, title });
  const paragraphs = blockText(blocks);
  const { name } = summarizeWiki(wiki);
  return {
    uri: note.uri,
    cid: '',
    title,
    url: urlOf(wiki, note.slug),
    site: name,
    publishedAt: note.updatedAt,
    paragraphs,
    blocks,
    words: paragraphs.reduce((n, p) => n + (p.match(/\S+/g)?.length ?? 0), 0),
    wiki: { uri: wiki.uri, name, revision: note.latestRevisionUri },
  };
}

/** A note with its text, as an article: it's read, highlighted and collected like one. */
export async function getNote(uri: string): Promise<ArticleSummary> {
  const note = await ask<NoteView>('getNote', { uri: await canonical(uri) });
  return summarizeNote(note, await wikiView(note.wiki));
}

/** Pages of 100 notes read of one wiki. */
const MAX_PAGES = 20;
/** The note that holds a wiki's own menu, not a page of it. */
const SIDEBAR = '_sidebar';

/** A wiki and its notes as they are now: its front page first, then by title. */
export async function readWiki(uri: string): Promise<{ wiki: LichenWiki; notes: LichenNoteEntry[]; partial: boolean }> {
  const key = await canonical(uri);
  const view = wikiView(key, true);
  // Awaited below; if the notes fail first, this one failing too isn't news.
  view.catch(() => {});
  const rows: { uri: string; slug: string; title: string; latestRevisionUri: string }[] = [];
  let cursor: string | undefined;
  let page = 0;
  do {
    const got = await ask<{ notes: typeof rows; cursor?: string }>('listNotes', { wiki: key, limit: '100', ...(cursor ? { cursor } : {}) });
    rows.push(...got.notes);
    cursor = got.notes.length ? got.cursor : undefined;
  } while (cursor && ++page < MAX_PAGES);
  const wiki = await view;
  const home = wiki.homeSlug ?? 'home';
  const seen = new Map(rows.filter((n) => n.slug !== SIDEBAR).map((n) => [n.uri, n]));
  const notes = [...seen.values()]
    .sort((a, b) => Number(b.slug === home) - Number(a.slug === home) || a.title.localeCompare(b.title, undefined, { numeric: true }))
    .map((n) => ({ uri: n.uri, title: n.title.trim() || n.slug, url: urlOf(wiki, n.slug), revision: n.latestRevisionUri }));
  return { wiki: summarizeWiki(wiki), notes, partial: !!cursor };
}

/** The public wikis someone owns or writes in, their own first. */
export async function loadLichenLibrary(did: string): Promise<LichenWiki[]> {
  const { wikis: list } = await ask<{ wikis: WikiView[] }>('listWikis', { did });
  return list.map(summarizeWiki).sort((a, b) => Number(b.yours) - Number(a.yours) || a.name.localeCompare(b.name));
}
