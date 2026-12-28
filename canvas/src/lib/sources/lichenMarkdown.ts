/**
 * A Lichen note's Markdown as blocks. Lichen writes Obsidian's Markdown, so on
 * top of the plain kind there are properties at the top, `[[wikilinks]]`,
 * callouts, ==highlights==, %%comments%%, $math$, footnotes, `^block-ids` and
 * images by a path on lichen.wiki. What each means follows Lichen's own
 * renderer (src/render/markdown in tangled.org/juprodh.me/lichen.wiki); what
 * can't be drawn here (diagrams) shows as its source.
 */

import slugify from '@sindresorhus/slugify';
import { Marked, type Token, type Tokens } from 'marked';
import { parseAtUri } from '../atproto/uri';
import { BSKY_POST } from '../nsid';
import { fromTokens, tidyBlocks, type Block } from './articleBody';
import { recordBrowserUrl } from './generic';

export const LICHEN_WEB = 'https://lichen.wiki';

/** Where a note is, for what its links and images are relative to. */
export interface NotePlace {
  /** The wiki's record, and its owner's handle (or DID) and slug, as its address names them. */
  wikiUri: string;
  owner: string;
  wikiSlug: string;
  slug: string;
  title: string;
}

/** Text past this is cut before parsing, as for articles. */
const MAX_MARKDOWN = 200_000;
const LOOK_AHEAD = 1000;
/** Blocks nested deeper than this aren't drawn (articleBody.ts), so they aren't worked on. */
const MAX_DEPTH = 12;

const segment = (s: string) => encodeURIComponent(s).replace(/%3A/gi, ':');

export function wikiUrl(owner: string, wikiSlug: string): string {
  return `${LICHEN_WEB}/@${segment(owner)}/${segment(wikiSlug)}`;
}
export function noteUrl(owner: string, wikiSlug: string, slug: string): string {
  return `${wikiUrl(owner, wikiSlug)}/${segment(slug)}`;
}

/**
 * The slug Lichen gives a title, which is all a wikilink says: ASCII where the
 * script survives it, else the text itself (toNoteSlug in @lichen-wiki/client).
 */
export function noteSlug(text: string): string {
  const t = text.normalize('NFC');
  if ([...t].every((ch) => !/[\p{L}\p{N}]/u.test(ch) || slugify(ch))) return slugify(t);
  return t
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(/\s+/gu, '-')
    .replace(/[^\p{L}\p{N}\p{M}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

const anchor = (section: string) => (/^\^[a-z0-9][a-z0-9-]*$/i.test(section) ? section : noteSlug(section));

/** Files an embed can name that aren't notes. */
const ATTACHMENT = /.\.(pdf|canvas|base|png|jpe?g|gif|bmp|svg|webp|avif|mp3|wav|m4a|ogg|3gp|flac|mp4|webm|ogv|mov|mkv)$/i;

/** Where to open an at:// address: a person's profile (how Reams writes a mention), a post, or any record. */
function atHref(uri: string): string | undefined {
  const person = /^at:\/\/([^/\s]+)$/.exec(uri)?.[1];
  if (person) return `https://bsky.app/profile/${person}`;
  const at = parseAtUri(uri);
  if (!at) return undefined;
  return at.collection === BSKY_POST ? `https://bsky.app/profile/${at.repo}/post/${at.rkey}` : recordBrowserUrl(uri);
}

/** What `[[…]]` says and where it goes: a note here, a section, a note or wiki of someone else's, or a record. */
export function wikilink(inner: string, place: NotePlace): { href: string; label: string } | null {
  const bar = inner.indexOf('|');
  const before = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
  const own = bar >= 0 ? inner.slice(bar + 1).trim() : '';
  if (before.startsWith('at://')) {
    const href = atHref(before);
    return href ? { href, label: own || before } : null;
  }
  const hash = before.indexOf('#');
  const target = (hash >= 0 ? before.slice(0, hash) : before).trim();
  const section = hash >= 0 ? before.slice(hash + 1).trim() : '';
  const at = section ? `#${encodeURIComponent(anchor(section))}` : '';
  if (!target) return section ? { href: noteUrl(place.owner, place.wikiSlug, place.slug) + at, label: own || section } : null;
  if (target.startsWith('@')) {
    const [owner, wiki, ...rest] = target.slice(1).split('/');
    if (!owner || !wiki?.trim()) return null;
    const note = noteSlug(rest.join('/'));
    const w = noteSlug(wiki);
    return { href: (note ? noteUrl(owner, w, note) : wikiUrl(owner, w)) + at, label: own || before.replace(/\/$/, '') };
  }
  const slug = noteSlug(target);
  if (target.includes('/') || !slug) return null;
  return { href: noteUrl(place.owner, place.wikiSlug, slug) + at, label: own || before };
}

/** An image Canvas can load itself: one kept in the wiki (from Lichen, as its text is), or on Bluesky's image host, as posts' are. */
function imageSrc(href: string, place: NotePlace): string | undefined {
  const blob = /^(?:https:\/\/lichen\.wiki)?\/blob\/(did:[^/]+)\/([^/?#\s]+)$/.exec(href);
  if (blob) return `${LICHEN_WEB}/xrpc/wiki.lichen.getBlob?${new URLSearchParams({ wiki: place.wikiUri, did: blob[1], cid: blob[2] })}`;
  return href.startsWith('https://cdn.bsky.app/') ? href : undefined;
}

/** A link as written, from the note's own page: `./Other note.md`, `/privacy`, `#a-section`. */
function resolveHref(href: string, place: NotePlace): string {
  if (href.startsWith('at://')) return atHref(href) ?? href;
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return href;
  const md = /^([^#]*)\.(?:md|markdown)(?:#(.*))?$/i.exec(href);
  if (md && !href.startsWith('/')) {
    const decoded = (s: string) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    const slug = noteSlug(decoded(md[1].split('/').pop() ?? ''));
    if (slug) return noteUrl(place.owner, place.wikiSlug, slug) + (md[2] ? `#${encodeURIComponent(anchor(decoded(md[2])))}` : '');
  }
  return new URL(href, noteUrl(place.owner, place.wikiSlug, place.slug)).href;
}

/** marked, reading what Lichen adds. Each pattern has a longest match, so unclosed ones can't stall it. */
function reader(place: NotePlace): Marked {
  const text = (t: string): Tokens.Text => ({ type: 'text', raw: t, text: t, escaped: false });
  /** Where a block that can follow a paragraph's line begins, for ending the paragraph there. */
  const lineStart = (mark: string) => (src: string) => {
    const i = src.indexOf(`\n${mark}`);
    return i < 0 ? undefined : i + 1;
  };
  /** Where a mark in a line may begin. It's asked again for each run of text, so it looks only a little ahead: a text that ends there goes on. */
  const next = (mark: RegExp) => (src: string) => {
    const i = src.slice(0, LOOK_AHEAD).search(mark);
    return i < 0 && src.length > LOOK_AHEAD ? LOOK_AHEAD - 2 : i;
  };
  return new Marked({
    gfm: true,
    extensions: [
      {
        name: 'commentBlock',
        level: 'block',
        start: lineStart('%%'),
        tokenizer(src) {
          const m = /^%%[^\n]*?%%[ \t]*(?:\n|$)/.exec(src) ?? /^%%(?![^\n]*%%)[^\n]*\n[\s\S]*?%%[^\n]*(?:\n|$)/.exec(src);
          return m ? { type: 'space', raw: m[0] } : undefined;
        },
      },
      {
        name: 'mathBlock',
        level: 'block',
        start: lineStart('$$'),
        tokenizer(src) {
          const m = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src);
          return m ? { type: 'math', raw: m[0], text: m[1].trim() } : undefined;
        },
      },
      {
        name: 'footnote',
        level: 'block',
        tokenizer(src) {
          const m = /^\[\^([^\]\s]{1,100})\]:[ \t]*([^\n]*(?:\n(?![ \t]*(?:\n|$)|\[\^)[^\n]+)*)(?:\n|$)/.exec(src);
          if (!m) return undefined;
          const tokens: Token[] = [text(`[${m[1]}] `)];
          this.lexer.inline(m[2], tokens);
          return { type: 'paragraph', raw: m[0], text: m[2], tokens };
        },
      },
      {
        name: 'comment',
        level: 'inline',
        start: next(/%%/),
        tokenizer(src) {
          const m = /^%%[\s\S]*?%%/.exec(src);
          return m ? { type: 'comment', raw: m[0] } : undefined;
        },
      },
      {
        name: 'wikilink',
        level: 'inline',
        start: next(/!?\[\[/),
        tokenizer(src) {
          const m = /^(!?)\[\[((?:(?!\]\])[\s\S]){1,1000})\]\]/.exec(src);
          if (!m) return undefined;
          const target = m[2].split('|')[0].trim();
          // An embedded file isn't kept by Lichen: its name, as Lichen shows it.
          if (m[1] && ATTACHMENT.test(target)) return { ...text(target), raw: m[0] };
          const to = wikilink(m[2], place);
          return to ? { type: 'link', raw: m[0], href: to.href, text: to.label, tokens: [text(to.label)] } : undefined;
        },
      },
      {
        name: 'mark',
        level: 'inline',
        start: next(/==/),
        tokenizer(src) {
          const m = /^==(?![\s=])([\s\S]{0,2000}?[^\s=])==(?!=)/.exec(src);
          return m ? { type: 'mark', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) } : undefined;
        },
      },
      {
        name: 'mathInline',
        level: 'inline',
        start: next(/\$/),
        tokenizer(src) {
          const m = /^\$(?![\s$])((?:\\[\s\S]|[^\\$]){0,1000}(?:\\[\s\S]|[^\\$\s]))\$(?!\d)/.exec(src);
          return m ? { type: 'codespan', raw: m[0], text: m[1] } : undefined;
        },
      },
      {
        name: 'footnoteRef',
        level: 'inline',
        start: next(/\[\^/),
        tokenizer(src) {
          const m = /^\[\^([^\]\s]{1,100})\]/.exec(src);
          return m ? { ...text(`[${m[1]}]`), raw: m[0] } : undefined;
        },
      },
    ],
  });
}

/** An image drawn as itself rather than as a link (see outsideImage in articleBody.ts). */
type OwnImage = Tokens.Image & { own?: boolean };

/** Links and images, however deep in a line, pointed at the web. */
function settleInline(tokens: Token[] | undefined, place: NotePlace) {
  for (const tok of tokens ?? []) {
    if (tok.type === 'link') tok.href = resolveHref(tok.href, place);
    else if (tok.type === 'image') {
      // `![alt|300](…)`, or `![300](…)`: a width, not a description.
      tok.text = (tok.text as string).replace(/(^|\|)\d+(x\d+)?$/, '');
      const src = imageSrc(tok.href, place);
      tok.href = src ?? resolveHref(tok.href, place);
      if (src) (tok as OwnImage).own = true;
      else if (/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(tok.href)) {
        // Lichen embeds a video written as an image.
        const label = tok.text || 'Video';
        Object.assign(tok, { type: 'link', tokens: [{ type: 'text', raw: label, text: label }] });
      }
    }
    if ('tokens' in tok) settleInline(tok.tokens, place);
  }
}

/** A line of text with images in it, as text and images one after another: a paragraph can only show an image alone. */
function splitImages(tok: Tokens.Paragraph | Tokens.Text): Token[] {
  if (!tok.tokens?.some((t) => (t as OwnImage).own)) return [tok];
  const runs: Token[][] = [[]];
  for (const t of tok.tokens) {
    if ((t as OwnImage).own) runs.push([t], []);
    else runs[runs.length - 1].push(t);
  }
  return runs.filter((r) => r.some((t) => t.type !== 'br' && t.raw.trim())).map((tokens) => ({ ...tok, type: 'paragraph', tokens }));
}

const CALLOUT = /^\[!(\w+)\][-+]?[ \t]*([^\n]*)(?:\n([\s\S]*))?$/;

function settle(tokens: Token[], place: NotePlace, md: Marked, depth = 0): Token[] {
  if (depth > MAX_DEPTH) return [];
  return tokens.flatMap((tok): Token[] => {
    switch (tok.type) {
      case 'blockquote': {
        const m = CALLOUT.exec(tok.text);
        if (!m) return [{ ...tok, tokens: settle(tok.tokens ?? [], place, md, depth + 1) } as Token];
        const title = m[2].trim() || m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
        return [{ type: 'callout', raw: tok.raw, text: title, tokens: settle(md.lexer(m[3] ?? ''), place, md, depth + 1) }];
      }
      case 'list':
        for (const item of (tok as Tokens.List).items) item.tokens = settle(item.tokens, place, md, depth + 1);
        return [tok];
      case 'table': {
        const t = tok as Tokens.Table;
        for (const cell of [...t.header, ...t.rows.flat()]) settleInline(cell.tokens, place);
        return [tok];
      }
      case 'paragraph':
      case 'text':
        settleInline(tok.tokens, place);
        return splitImages(tok as Tokens.Paragraph);
      default:
        if ('tokens' in tok) settleInline(tok.tokens, place);
        return [tok];
    }
  });
}

/** Take off the `^name` that ends a paragraph other notes link to. */
function dropBlockIds(blocks: Block[]) {
  for (const b of blocks) {
    if (b.t === 'p') {
      const last = b.spans[b.spans.length - 1];
      if (last && !last.code) last.text = last.text.replace(/(^|\s)\^[a-z0-9][a-z0-9-]*\s*$/i, '');
    } else if (b.t === 'quote') dropBlockIds(b.blocks);
    else if (b.t === 'callout') dropBlockIds(b.blocks ?? []);
    else if (b.t === 'list') for (const it of b.items) dropBlockIds(it.blocks);
  }
}

/** Case, width and spacing aside, as Lichen compares them. */
const plain = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export function lichenBlocks(content: string, place: NotePlace): Block[] {
  const body = content
    .slice(0, MAX_MARKDOWN)
    .replace(/\r\n?/g, '\n')
    .replace(/^---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?:\n|$)/, '');
  try {
    const md = reader(place);
    const tokens = settle(md.lexer(body), place, md);
    // A note that opens with its own title would say it twice.
    const first = tokens.findIndex((t) => t.type !== 'space');
    const top = tokens[first];
    if (top?.type === 'heading' && top.depth === 1 && plain(top.text) === plain(place.title)) tokens.splice(first, 1);
    const blocks = fromTokens(tokens);
    dropBlockIds(blocks);
    return tidyBlocks(blocks);
  } catch {
    return tidyBlocks([{ t: 'p', spans: [{ text: body }] }]);
  }
}
