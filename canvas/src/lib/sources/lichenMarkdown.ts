/**
 * A Lichen note's Markdown as blocks. Lichen writes Obsidian's Markdown, so on
 * top of the plain kind there are properties at the top, `[[wikilinks]]`,
 * callouts, ==highlights==, %%comments%%, $math$, footnotes, `^block-ids` and
 * images by a path on lichen.wiki. What each means follows Lichen's own
 * renderer (src/render/markdown in tangled.org/juprodh.me/lichen.wiki); what
 * can't be drawn here (diagrams) shows as its source.
 *
 * Import it with `import()` only: slugify needs newer browsers than the rest of
 * Canvas does (older versions of it make different slugs).
 */

import slugify from '@sindresorhus/slugify';
import { Marked, type Token, type Tokens, type TokensList } from 'marked';
import { parseAtUri } from '../atproto/uri';
import { BSKY_POST } from '../nsid';
import { fromTokens, tidyBlocks, type Block } from './articleBody';
import { recordBrowserUrl } from './generic';
import { LICHEN_WEB, noteUrl, wikiUrl } from './lichenUrl';

/** Where a note is, for what its links and images are relative to. */
export interface NotePlace {
  /** The wiki's record, and its owner's handle (or DID) and slug, as its address names them. */
  wikiUri: string;
  owner: string;
  wikiSlug: string;
  slug: string;
  title: string;
  /** Pictures written into the text as `data:`, taken out before it's cut and parsed: they're most of its length. */
  pictures?: string[];
}

/** Text past this is cut before parsing, as for articles. */
const MAX_MARKDOWN = 200_000;
/** How far ahead a line is searched for its next mark at a time. */
const LOOK_AHEAD = 300;
/** Blocks nested deeper than this aren't drawn (articleBody.ts), so they aren't worked on. */
const MAX_DEPTH = 12;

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
  const picture = /^picture:(\d+)$/.exec(href);
  if (picture) return place.pictures?.[Number(picture[1])];
  return href.startsWith('https://cdn.bsky.app/') ? href : undefined;
}

/** A link as written, from the note's own page: `./Other note.md`, `/privacy`, `#a-section`. */
function resolveHref(href: string, place: NotePlace): string {
  if (/^at:/i.test(href)) return atHref(href) ?? '';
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
  try {
    return new URL(href, noteUrl(place.owner, place.wikiSlug, place.slug)).href;
  } catch {
    return '';
  }
}

/** A comment alone on its line, or over several. */
const COMMENT_BLOCK = /^%%(?:[^\n]*?%%[ \t]*(?:\n|$)|(?![^\n]*%%)[^\n]*\n[\s\S]*?%%[^\n]*(?:\n|$))/;
const MATH_BLOCK = /^\$\$([\s\S]{1,2000}?)\$\$[ \t]*(?:\n|$)/;
/** Text up to a blank line, or a line that begins another block. */
const PARAGRAPH = /^(?:(?!\n[ \t]*(?:\n|#{1,6} |>|```|[-*+] |\d+[.)] |(?:[-*_][ \t]*){3}))[\s\S]){1,20000}/;

/** marked, reading what Lichen adds. Each pattern has a longest match, so unclosed ones can't stall it. */
function reader(place: NotePlace): Marked {
  const text = (t: string): Tokens.Text => ({ type: 'text', raw: t, text: t, escaped: false });
  /**
   * Where a block that can follow a paragraph's line begins, for ending the
   * paragraph there. Asked for every paragraph, so it looks no further than one
   * goes, and names only what is such a block, as the paragraph is read anew after it.
   */
  const lineStart = (mark: string, block: RegExp) => (src: string) => {
    const para = PARAGRAPH.exec(src)?.[0] ?? '';
    for (let i = para.indexOf(`\n${mark}`); i >= 0; i = para.indexOf(`\n${mark}`, i + 1)) if (block.test(src.slice(i + 1))) return i + 1;
    return undefined;
  };
  /** Where a mark in a line may begin. Asked for each run of text, so it looks a little ahead: with none there, the run ends between two words. */
  const next = (mark: RegExp) => (src: string) => {
    const near = src.slice(0, LOOK_AHEAD);
    const i = near.search(mark);
    if (i >= 0 || src.length <= LOOK_AHEAD) return i;
    const gap = near.search(/\S \S*\S$/);
    return gap < 0 ? LOOK_AHEAD - 2 : gap + 2;
  };
  return new Marked({
    gfm: true,
    // Lichen draws no HTML: `List<T>` and `<tab>` are text, shown as typed.
    tokenizer: { html: () => undefined, tag: () => undefined },
    extensions: [
      {
        name: 'commentBlock',
        level: 'block',
        start: lineStart('%%', COMMENT_BLOCK),
        tokenizer(src) {
          const m = COMMENT_BLOCK.exec(src);
          return m ? { type: 'space', raw: m[0] } : undefined;
        },
      },
      {
        name: 'mathBlock',
        level: 'block',
        start: lineStart('$$', MATH_BLOCK),
        tokenizer(src) {
          const m = MATH_BLOCK.exec(src);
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
          const m = /^(!?)\[\[((?:(?!\]\])[\s\S]){1,300})\]\]/.exec(src);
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
const isOwn = (t: Token) => !!(t as OwnImage).own;

const VIDEO = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i;
/** `![alt|300](…)`, or `![300](…)`: a width, not a description. */
const altOf = (text: string) => text.replace(/(^|\|)\d+(x\d+)?$/, '');
const linkTo = (raw: string, href: string, label: string) => ({ type: 'link', raw, href, text: label, tokens: [{ type: 'text', raw: label, text: label }] }) as Token;

/** Links and images, however deep in a line, pointed at the web. Images become links, except those Canvas can load where it can `draw` them. */
function settleInline(tokens: Token[] | undefined, place: NotePlace, draw = false): Token[] {
  return (tokens ?? []).map((tok) => {
    if (tok.type === 'image') {
      const alt = altOf(tok.text);
      const src = imageSrc(tok.href, place);
      if (src && draw) return { ...tok, text: alt, href: src, own: true } as Token;
      const href = src ?? resolveHref(tok.href, place);
      // Lichen embeds a video written as an image.
      if (VIDEO.test(href)) return linkTo(tok.raw, href, alt || 'Video');
      return linkTo(tok.raw, href, alt ? `Image: ${alt}` : 'Image');
    }
    if (tok.type === 'link') tok.href = resolveHref(tok.href, place);
    if ('tokens' in tok) tok.tokens = settleInline(tok.tokens, place, draw);
    return tok;
  });
}

/** The images inside a link or emphasis, taken out of it. A link of nothing else keeps a name to follow it by. */
function takeImages(tok: Token): Token[] {
  if (isOwn(tok) || !('tokens' in tok) || !tok.tokens) return [];
  const images = tok.tokens.flatMap((t) => (isOwn(t) ? [t] : takeImages(t)));
  if (images.length) {
    tok.tokens = tok.tokens.filter((t) => !isOwn(t));
    if (tok.type === 'link' && !tok.tokens.some((t) => t.raw.trim())) tok.tokens = [{ type: 'text', raw: 'Link', text: (images[0] as OwnImage).text || 'Link' }];
  }
  return images;
}

/** A line of text with images in it, as text and images one after another: a paragraph can only show an image alone. */
function splitImages(tok: Tokens.Paragraph | Tokens.Text): Token[] {
  const runs: Token[][] = [[]];
  for (const t of tok.tokens ?? []) {
    if (isOwn(t)) runs.push([t], []);
    else {
      const images = takeImages(t);
      runs[runs.length - 1].push(t);
      for (const i of images) runs.push([i], []);
    }
  }
  if (runs.length === 1) return [tok];
  const empty = (t: Token): boolean => t.type === 'br' || !t.raw.trim() || (t.type !== 'link' && !isOwn(t) && 'tokens' in t && !!t.tokens && t.tokens.every(empty));
  return runs.filter((r) => !r.every(empty)).map((tokens) => ({ ...tok, type: 'paragraph', tokens }));
}

const CALLOUT = /^\[!(\w+)\][-+]?[ \t]*([^\n]*)(?:\n([\s\S]*))?$/;
/** Other names Lichen knows a kind of callout by. */
const CALLOUT_ALIAS: Record<string, string> = {
  info: 'note', hint: 'tip', caution: 'warning', bug: 'danger', cite: 'quote', summary: 'abstract', tldr: 'abstract',
  check: 'success', done: 'success', help: 'question', faq: 'question', fail: 'failure', missing: 'failure',
};

function settle(tokens: Token[], place: NotePlace, md: Marked, links: TokensList['links'], depth = 0): Token[] {
  if (depth > MAX_DEPTH) return [];
  return tokens.flatMap((tok): Token[] => {
    switch (tok.type) {
      case 'blockquote': {
        const m = CALLOUT.exec(tok.text);
        if (!m) return [{ ...tok, tokens: settle(tok.tokens ?? [], place, md, links, depth + 1) } as Token];
        const kind = m[1].toLowerCase();
        const name = Object.hasOwn(CALLOUT_ALIAS, kind) ? CALLOUT_ALIAS[kind] : kind;
        // Read apart from the note, so told of the note's `[1]: https://…` lines.
        const lexer = new md.Lexer(md.defaults);
        lexer.tokens.links = links;
        const title = settleInline(lexer.inlineTokens(m[2].trim() || name[0].toUpperCase() + name.slice(1)), place);
        return [{ type: 'callout', raw: tok.raw, title, tokens: settle(lexer.lex(m[3] ?? ''), place, md, links, depth + 1) }];
      }
      case 'list':
        for (const item of (tok as Tokens.List).items) item.tokens = settle(item.tokens, place, md, links, depth + 1);
        return [tok];
      case 'table': {
        const t = tok as Tokens.Table;
        for (const cell of [...t.header, ...t.rows.flat()]) cell.tokens = settleInline(cell.tokens, place);
        return [tok];
      }
      case 'paragraph':
      case 'text': {
        const only = tok.tokens?.length === 1 && tok.tokens[0].type === 'image' ? tok.tokens[0] : undefined;
        // An outside image alone is a card that links to it (outsideImage in articleBody.ts).
        if (only && !imageSrc(only.href, place) && !VIDEO.test(only.href)) {
          Object.assign(only, { text: altOf(only.text), href: resolveHref(only.href, place) });
          return [tok];
        }
        if (tok.tokens) tok.tokens = settleInline(tok.tokens, place, true);
        return splitImages(tok as Tokens.Paragraph);
      }
      default:
        if ('tokens' in tok) tok.tokens = settleInline(tok.tokens, place);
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

export function lichenBlocks(content: string, at: NotePlace): Block[] {
  const pictures: string[] = [];
  const place = { ...at, pictures };
  const body = content
    .replace(/(!\[[^\]\n]*\]\()(data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+)/g, (_, open: string, data: string) => `${open}picture:${pictures.push(data) - 1}`)
    .slice(0, MAX_MARKDOWN)
    .replace(/\r\n?/g, '\n')
    .replace(/^---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?:\n|$)/, '');
  try {
    const md = reader(place);
    const read = md.lexer(body);
    const tokens = settle(read, place, md, read.links);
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
