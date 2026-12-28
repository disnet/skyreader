/**
 * Article bodies. Each blogging app stores a post's content in its own shape
 * (Leaflet blocks, pckt blocks, Offprint blocks, markdown); they're all turned
 * into one small block model here, and that model into DOM nodes. Nothing from
 * a record is ever parsed as HTML: text goes into text nodes, links must be
 * http(s), and raw HTML blocks and embeds are dropped or shown as links.
 *
 * Content types (checked 2026-12-17 against the published lexicons):
 * - pub.leaflet.content { pages: [pub.leaflet.pages.linearDocument | canvas] }
 * - blog.pckt.content { items: [blog.pckt.block.*] } or { blob } when > 20 KB
 * - app.offprint.content { items: [app.offprint.block.*] }
 * - at.markpub.markdown { text: { markdown, textBlob? } }
 * - WhiteWind entries are markdown too.
 */

import { Lexer, type Token, type Tokens } from 'marked';

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  underline?: boolean;
  strike?: boolean;
  mark?: boolean;
  href?: string;
  /** In a note: a mention of a card or record (see isMentionHref), followed in the app rather than opened. */
  mention?: string;
}

/** A note's mention target: a record (`at://…`, `at:space/…`) or a card on the same canvas (`#card-<id>`). */
export function isMentionHref(href: string): boolean {
  return /^at:(\/\/|space\/)\S+$/.test(href) || /^#card-[\w-]+$/.test(href);
}

export type Block =
  | { t: 'p'; spans: Span[] }
  | { t: 'h'; level: number; spans: Span[] }
  | { t: 'quote'; blocks: Block[] }
  /** With `blocks`, `spans` is its title. */
  | { t: 'callout'; emoji?: string; spans: Span[]; blocks?: Block[] }
  | { t: 'code'; text: string; lang?: string }
  | { t: 'math'; tex: string }
  | { t: 'hr' }
  | { t: 'list'; ordered: boolean; start?: number; items: ListItem[] }
  | { t: 'image'; src?: string; alt?: string; caption?: string }
  | { t: 'link'; href: string; title?: string; description?: string }
  | { t: 'table'; rows: { header?: boolean; cells: Span[][] }[] };

export interface ListItem {
  checked?: boolean;
  blocks: Block[];
}

/** Turns a blob's CID into a URL to fetch it from the author's PDS. */
export type BlobUrl = (cid: string) => string | undefined;

/** Blob URLs for one repo on its PDS. */
export function blobUrls(pds: string | undefined, did: string): BlobUrl {
  return (cid) => (pds && did ? `${pds}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid })}` : undefined);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** The last part of a $type: `pub.leaflet.blocks.text` → `text`, `...facet#bold` → `bold`. */
const kind = (v: unknown) => (isObj(v) ? s(v.$type).split(/[.#]/).pop() ?? '' : '');

/** Limits, so one enormous record can't stall the canvas. */
const MAX_BLOCKS = 3000;
const MAX_CHARS = 200_000;
const MAX_DEPTH = 12;
const MAX_FACETS = 500;
/** Markdown past this is cut before parsing. */
const MAX_MARKDOWN = 200_000;

/** Only http(s) links are kept. */
export function safeHref(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** A picture written into the text itself. No SVG. */
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/;

function blobCid(b: unknown): string | undefined {
  if (!isObj(b)) return undefined;
  const ref = b.ref;
  if (isObj(ref) && typeof ref.$link === 'string') return ref.$link;
  // Older blob form.
  return typeof b.cid === 'string' ? b.cid : undefined;
}

// --- rich text ------------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Plain text plus facets (byte ranges with features, as Bluesky, Leaflet,
 * pckt and Offprint all write them) into styled spans.
 */
export function applyFacets(text: string, facets: unknown): Span[] {
  // Past this many facets on one block the rest are ignored, so a hostile record can't stall the canvas.
  const list = arr(facets).filter(isObj).slice(0, MAX_FACETS);
  if (!text) return [];
  if (!list.length) return [{ text }];
  const bytes = enc.encode(text);
  // A cut inside a multi-byte character moves to the character's start.
  const snap = (i: number) => {
    while (i > 0 && i < bytes.length && (bytes[i] & 0xc0) === 0x80) i--;
    return i;
  };
  // Every boundary, then each piece between two gets the features covering it.
  const cuts = new Set([0, bytes.length]);
  const ranges: { start: number; end: number; features: Obj[] }[] = [];
  for (const f of list) {
    const idx = isObj(f.index) ? f.index : {};
    const rawStart = num(idx.byteStart);
    const rawEnd = num(idx.byteEnd);
    if (!Number.isInteger(rawStart) || !Number.isInteger(rawEnd)) continue;
    const start = snap(rawStart!);
    const end = snap(rawEnd!);
    if (start < 0 || end > bytes.length || start >= end) continue;
    ranges.push({ start, end, features: arr(f.features).filter(isObj) });
    cuts.add(start);
    cuts.add(end);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const out: Span[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b] = [points[i], points[i + 1]];
    const span: Span = { text: dec.decode(bytes.slice(a, b)) };
    for (const r of ranges) {
      if (r.start > a || r.end < b) continue;
      for (const feat of r.features) {
        switch (kind(feat)) {
          case 'bold':
            span.bold = true;
            break;
          case 'italic':
            span.italic = true;
            break;
          case 'code':
            span.code = true;
            break;
          case 'underline':
            span.underline = true;
            break;
          case 'strikethrough':
            span.strike = true;
            break;
          case 'highlight':
            span.mark = true;
            break;
          case 'link':
          case 'webMention':
            span.href = safeHref(feat.uri) ?? span.href;
            break;
          case 'atMention':
            span.href = safeHref(feat.href) ?? span.href;
            break;
          case 'didMention':
          case 'mention':
            if (typeof feat.did === 'string' && feat.did.startsWith('did:')) span.href = `https://bsky.app/profile/${feat.did}`;
            break;
        }
      }
    }
    if (span.text) out.push(span);
  }
  return out;
}

const textOf = (b: Obj) => applyFacets(s(b.plaintext), b.facets);
const level = (v: unknown) => Math.min(6, Math.max(1, num(v) ?? 2));

// --- Leaflet --------------------------------------------------------------------

function leafletBlock(b: Obj, blob: BlobUrl, depth: number): Block[] {
  if (depth > MAX_DEPTH) return [];
  switch (kind(b)) {
    case 'text':
      return [{ t: 'p', spans: textOf(b) }];
    case 'header':
      return [{ t: 'h', level: level(b.level), spans: textOf(b) }];
    case 'blockquote':
      return [{ t: 'quote', blocks: [{ t: 'p', spans: textOf(b) }] }];
    case 'code':
      return [{ t: 'code', text: s(b.plaintext), lang: s(b.language) || undefined }];
    case 'math':
      return [{ t: 'math', tex: s(b.tex) }];
    case 'horizontalRule':
      return [{ t: 'hr' }];
    case 'image': {
      const cid = blobCid(b.image);
      return [{ t: 'image', src: cid ? blob(cid) : undefined, alt: s(b.alt) || undefined }];
    }
    case 'imageGallery':
      return arr(b.images)
        .filter(isObj)
        .map((i) => {
          const cid = blobCid(i.image);
          return { t: 'image' as const, src: cid ? blob(cid) : undefined, alt: s(i.alt) || undefined };
        });
    case 'unorderedList':
    case 'orderedList':
      return [leafletList(b, blob, depth)];
    case 'website': {
      const href = safeHref(b.src);
      return href ? [{ t: 'link', href, title: s(b.title) || undefined, description: s(b.description) || undefined }] : [];
    }
    case 'iframe': {
      const href = safeHref(b.url);
      return href ? [{ t: 'link', href }] : [];
    }
    case 'table':
      return [
        {
          t: 'table',
          rows: arr(b.rows)
            .filter(isObj)
            .map((r, i) => ({ header: i === 0 && b.headerRow === true, cells: arr(r.cells).filter(isObj).map(textOf) })),
        },
      ];
    case 'bskyPost':
      return postLink(isObj(b.postRef) ? b.postRef.uri : undefined);
    case 'linearDocument':
      // A canvas page can group blocks in reading order.
      return arr(b.blocks)
        .filter(isObj)
        .flatMap((w) => (isObj(w.block) ? leafletBlock(w.block, blob, depth + 1) : []));
    default:
      // html, polls, signups, subpage links and the like: nothing safe or useful to show.
      return [];
  }
}

function leafletList(b: Obj, blob: BlobUrl, depth: number, ordered = kind(b) === 'orderedList'): Block {
  const items = arr(b.children)
    .filter(isObj)
    .map((li): ListItem => {
      const blocks = isObj(li.content) ? leafletBlock(li.content, blob, depth + 1) : [];
      if (depth < MAX_DEPTH) {
        // Nested items of the same kind, or a list of the other kind.
        // `children` wins over a list of the other kind, as the lexicon says.
        if (arr(li.children).length) blocks.push(leafletList({ children: li.children }, blob, depth + 1, ordered));
        else if (isObj(li.orderedListChildren)) blocks.push(leafletList(li.orderedListChildren, blob, depth + 1, true));
        else if (isObj(li.unorderedListChildren)) blocks.push(leafletList(li.unorderedListChildren, blob, depth + 1, false));
      }
      return { checked: typeof li.checked === 'boolean' ? li.checked : undefined, blocks };
    });
  return { t: 'list', ordered, start: num(b.startIndex), items };
}

/** A Leaflet document's pages, in order; a canvas page's blocks top to bottom. */
export function fromLeaflet(content: unknown, blob: BlobUrl): Block[] {
  const out: Block[] = [];
  const pages = arr(isObj(content) ? content.pages : undefined).filter(isObj);
  pages.forEach((page, i) => {
    if (i > 0 && out.length) out.push({ t: 'hr' });
    let blocks = arr(page.blocks).filter(isObj);
    if (kind(page) === 'canvas') blocks = [...blocks].sort((a, b) => (num(a.y) ?? 0) - (num(b.y) ?? 0) || (num(a.x) ?? 0) - (num(b.x) ?? 0));
    for (const wrap of blocks) if (isObj(wrap.block)) out.push(...leafletBlock(wrap.block, blob, 0));
  });
  return out;
}

// --- pckt -----------------------------------------------------------------------

function pcktBlocks(items: unknown, blob: BlobUrl, depth: number): Block[] {
  if (depth > MAX_DEPTH) return [];
  return arr(items)
    .filter(isObj)
    .flatMap((b) => pcktBlock(b, blob, depth));
}

function pcktBlock(b: Obj, blob: BlobUrl, depth: number): Block[] {
  switch (kind(b)) {
    case 'text':
      return [{ t: 'p', spans: textOf(b) }];
    case 'heading':
      return [{ t: 'h', level: level(b.level), spans: textOf(b) }];
    case 'blockquote':
      return [{ t: 'quote', blocks: pcktBlocks(b.content, blob, depth + 1) }];
    case 'codeBlock':
      return [{ t: 'code', text: s(b.plaintext), lang: s(b.language) || undefined }];
    case 'horizontalRule':
      return [{ t: 'hr' }];
    case 'image': {
      const a = isObj(b.attrs) ? b.attrs : {};
      const cid = blobCid(a.blob);
      const src = cid ? blob(cid) : undefined;
      return src ? [{ t: 'image', src, alt: s(a.alt) || undefined, caption: s(a.title) || undefined }] : outsideImage(a.src, s(a.alt));
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return [
        {
          t: 'list',
          ordered: kind(b) === 'orderedList',
          start: num(b.start),
          items: arr(b.content)
            .filter(isObj)
            .map((li) => ({
              checked: kind(li) === 'taskItem' && typeof li.checked === 'boolean' ? li.checked : undefined,
              blocks: pcktBlocks(li.content, blob, depth + 1),
            })),
        },
      ];
    case 'columns':
    case 'column':
      return pcktBlocks(b.content, blob, depth + 1);
    case 'table':
      return [
        {
          t: 'table',
          rows: arr(b.content)
            .filter(isObj)
            .map((row) => {
              const cells = arr(row.content).filter(isObj);
              return {
                header: cells.length > 0 && cells.every((c) => kind(c) === 'tableHeader'),
                cells: cells.map((c) => pcktBlocks(c.content, blob, depth + 1).flatMap((x) => ('spans' in x ? x.spans : []))),
              };
            }),
        },
      ];
    case 'website': {
      const href = safeHref(b.src);
      return href ? [{ t: 'link', href, title: s(b.title) || undefined, description: s(b.description) || undefined }] : [];
    }
    case 'iframe': {
      const href = safeHref(b.url);
      return href ? [{ t: 'link', href }] : [];
    }
    case 'blueskyEmbed':
      return postLink(isObj(b.postRef) ? b.postRef.uri : undefined);
    default:
      return [];
  }
}

/** pckt content inline (`items`). Large posts keep it in a blob instead; see contentBlob. */
export function fromPckt(content: unknown, blob: BlobUrl): Block[] {
  return pcktBlocks(isObj(content) ? content.items : undefined, blob, 0);
}

// --- Offprint -------------------------------------------------------------------

function offprintList(b: Obj, ordered: boolean, depth: number): Block {
  return {
    t: 'list',
    ordered,
    start: num(b.start),
    items: arr(b.children)
      .filter(isObj)
      .map((li) => {
        const blocks: Block[] = isObj(li.content) ? [{ t: 'p', spans: textOf(li.content) }] : [];
        if (arr(li.children).length && depth < MAX_DEPTH) blocks.push(offprintList(li, ordered, depth + 1));
        return { checked: typeof li.checked === 'boolean' ? li.checked : undefined, blocks };
      }),
  };
}

function offprintBlock(b: Obj, blob: BlobUrl, depth: number): Block[] {
  if (depth > MAX_DEPTH) return [];
  switch (kind(b)) {
    case 'text':
      return [{ t: 'p', spans: textOf(b) }];
    case 'heading':
      return [{ t: 'h', level: level(b.level), spans: textOf(b) }];
    case 'blockquote':
      return [{ t: 'quote', blocks: arr(b.content).filter(isObj).flatMap((c) => offprintBlock(c, blob, depth + 1)) }];
    case 'callout':
      return [{ t: 'callout', emoji: s(b.emoji).slice(0, 8) || undefined, spans: textOf(b) }];
    case 'codeBlock':
      return [{ t: 'code', text: s(b.code), lang: s(b.language) || undefined }];
    case 'mathBlock':
      return [{ t: 'math', tex: s(b.tex) }];
    case 'horizontalRule':
      return [{ t: 'hr' }];
    case 'bulletList':
    case 'taskList':
      return [offprintList(b, false, depth)];
    case 'orderedList':
      return [offprintList(b, true, depth)];
    case 'image': {
      const cid = blobCid(b.image);
      return [{ t: 'image', src: cid ? blob(cid) : undefined, alt: s(b.alt) || undefined, caption: s(b.caption) || undefined }];
    }
    case 'imageGrid':
    case 'imageCarousel':
      return arr(b.images)
        .filter(isObj)
        .map((i) => {
          const cid = blobCid(i.blob);
          return { t: 'image' as const, src: cid ? blob(cid) : undefined, alt: s(i.alt) || undefined };
        });
    case 'webBookmark':
    case 'webEmbed': {
      const href = safeHref(b.href);
      return href ? [{ t: 'link', href, title: s(b.title) || undefined, description: s(b.description) || s(b.siteName) || undefined }] : [];
    }
    case 'button': {
      const href = safeHref(b.href);
      return href ? [{ t: 'link', href, title: s(b.text) || undefined }] : [];
    }
    case 'blueskyPost':
      return postLink(isObj(b.post) ? b.post.uri : undefined);
    default:
      return [];
  }
}

export function fromOffprint(content: unknown, blob: BlobUrl): Block[] {
  return arr(isObj(content) ? content.items : undefined)
    .filter(isObj)
    .flatMap((b) => offprintBlock(b, blob, 0));
}

// --- Markdown -------------------------------------------------------------------

function mdInline(tokens: Token[] | undefined, style: Omit<Span, 'text'> = {}, out: Span[] = [], lit = false): Span[] {
  for (const tok of tokens ?? []) {
    switch (tok.type) {
      case 'strong':
        mdInline((tok as Tokens.Strong).tokens, { ...style, bold: true }, out, lit);
        break;
      case 'em':
        mdInline((tok as Tokens.Em).tokens, { ...style, italic: true }, out, lit);
        break;
      case 'del':
        mdInline((tok as Tokens.Del).tokens, { ...style, strike: true }, out, lit);
        break;
      case 'mark':
        mdInline((tok as Tokens.Generic).tokens, { ...style, mark: true }, out, lit);
        break;
      case 'codespan':
        out.push({ ...style, code: true, text: (tok as Tokens.Codespan).text });
        break;
      case 'link': {
        const href = (tok as Tokens.Link).href;
        if (lit && isMentionHref(href)) mdInline((tok as Tokens.Link).tokens, { ...style, mention: href }, out, lit);
        else mdInline((tok as Tokens.Link).tokens, { ...style, href: safeHref(href) }, out, lit);
        break;
      }
      case 'image':
        // Inline images become their alt text; block-level ones are pulled out in mdBlocks.
        if ((tok as Tokens.Image).text) out.push({ ...style, text: (tok as Tokens.Image).text });
        break;
      case 'br':
        out.push({ ...style, text: '\n' });
        break;
      case 'html':
        // Raw HTML is never rendered: an article's tags are dropped, a note's
        // `List<T>` or `<tab>` is text someone typed and is shown as typed.
        if (lit) out.push({ ...style, text: tok.raw });
        break;
      case 'text':
      case 'escape': {
        const t = tok as Tokens.Text;
        if (t.tokens?.length) mdInline(t.tokens, style, out, lit);
        // A line break inside a paragraph is a soft wrap; hard breaks come as `br`.
        else out.push({ ...style, text: decodeEntities(t.text).replace(/\n/g, ' ') });
        break;
      }
      default:
        if ('text' in tok && typeof tok.text === 'string') out.push({ ...style, text: decodeEntities(tok.text) });
    }
  }
  return out;
}

/** marked leaves `&amp;` and friends escaped in text tokens; text nodes want them plain. */
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '—', ndash: '–', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', times: '×',
};

export function decodeEntities(t: string) {
  return t.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
  });
}

function mdBlocks(tokens: Token[], depth: number, lit = false): Block[] {
  if (depth > MAX_DEPTH) return [];
  const out: Block[] = [];
  for (const tok of tokens) {
    switch (tok.type) {
      case 'paragraph': {
        const p = tok as Tokens.Paragraph;
        // A paragraph that is only an image shows the image.
        const only = p.tokens?.filter((x) => !(x.type === 'text' && !x.raw.trim()));
        if (only?.length === 1 && only[0].type === 'image') {
          const img = only[0] as Tokens.Image;
          // `own`: found to be somewhere it can be loaded from (lichenMarkdown.ts).
          if ('own' in img) out.push({ t: 'image', src: img.href, alt: img.text || undefined });
          else out.push(...outsideImage(img.href, img.text));
        } else out.push({ t: 'p', spans: mdInline(p.tokens, {}, [], lit) });
        break;
      }
      case 'text': {
        const t = tok as Tokens.Text;
        out.push({ t: 'p', spans: t.tokens ? mdInline(t.tokens, {}, [], lit) : [{ text: decodeEntities(t.text) }] });
        break;
      }
      case 'heading':
        out.push({ t: 'h', level: (tok as Tokens.Heading).depth, spans: mdInline((tok as Tokens.Heading).tokens, {}, [], lit) });
        break;
      case 'blockquote':
        out.push({ t: 'quote', blocks: mdBlocks((tok as Tokens.Blockquote).tokens, depth + 1, lit) });
        break;
      case 'callout':
        out.push({ t: 'callout', spans: mdInline((tok as Tokens.Generic).title, { bold: true }, [], lit), blocks: mdBlocks((tok as Tokens.Generic).tokens ?? [], depth + 1, lit) });
        break;
      case 'math':
        out.push({ t: 'math', tex: tok.text });
        break;
      case 'code':
        out.push({ t: 'code', text: (tok as Tokens.Code).text, lang: (tok as Tokens.Code).lang || undefined });
        break;
      case 'hr':
        out.push({ t: 'hr' });
        break;
      case 'list': {
        const l = tok as Tokens.List;
        out.push({
          t: 'list',
          ordered: l.ordered,
          start: typeof l.start === 'number' ? l.start : undefined,
          items: l.items.map((it) => ({
            checked: it.task ? !!it.checked : undefined,
            blocks: mdBlocks(it.tokens.filter((x) => x.type !== 'checkbox'), depth + 1, lit),
          })),
        });
        break;
      }
      case 'table': {
        const t = tok as Tokens.Table;
        out.push({
          t: 'table',
          rows: [
            { header: true, cells: t.header.map((c) => mdInline(c.tokens, {}, [], lit)) },
            ...t.rows.map((r) => ({ cells: r.map((c) => mdInline(c.tokens, {}, [], lit)) })),
          ],
        });
        break;
      }
      case 'html': {
        if (lit) {
          // A note's line that starts like a tag is text, shown as typed.
          out.push({ t: 'p', spans: [{ text: (tok as Tokens.HTML).text.replace(/\n+$/, '') }] });
          break;
        }
        // Never rendered as HTML, but the words inside a block of it are kept.
        const text = decodeEntities((tok as Tokens.HTML).text
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<(script|style|noscript|template|iframe|svg|math)\b[\s\S]*?(<\/\1\s*>|$)/gi, '').replace(/<[^>]*>/g, ' '))
          .replace(/\s+/g, ' ')
          .trim();
        if (text) out.push({ t: 'p', spans: [{ text }] });
        break;
      }
      case 'def':
        // A note's `[1]: https://…` line stays visible (links to it still work).
        if (lit) out.push({ t: 'p', spans: [{ text: tok.raw.replace(/\n+$/, '') }] });
        break;
      default:
        // space: nothing to show.
        break;
    }
  }
  return out;
}

/**
 * Markdown as blocks. With `note`, it's a note typed on the canvas: every line
 * break is kept, and text that looks like HTML or a link definition is shown as
 * typed rather than dropped. Articles treat a single newline as a soft wrap.
 */
export function fromMarkdown(md: unknown, { note = false }: { note?: boolean } = {}): Block[] {
  if (typeof md !== 'string' || !md.trim()) return [];
  try {
    return mdBlocks(new Lexer({ gfm: true, breaks: note }).lex(md.slice(0, MAX_MARKDOWN)), 0, note);
  } catch {
    return [{ t: 'p', spans: [{ text: md }] }];
  }
}

/** Blocks from tokens read elsewhere: marked's own, and the `mark`, `callout` and `math` ones of lichenMarkdown.ts. */
export const fromTokens = (tokens: Token[]): Block[] => mdBlocks(tokens, 0);

// --- dispatch -------------------------------------------------------------------

/**
 * An image hosted somewhere other than the author's PDS is shown as a link,
 * not loaded: loading it would tell that server who is looking and when.
 */
function outsideImage(src: unknown, alt: string): Block[] {
  const href = safeHref(src);
  if (href) return [{ t: 'link', href, title: alt ? `Image: ${alt}` : 'Image' }];
  return alt ? [{ t: 'image', alt }] : [];
}

function postLink(uri: unknown): Block[] {
  const m = typeof uri === 'string' ? /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri) : null;
  return m ? [{ t: 'link', href: `https://bsky.app/profile/${m[1]}/post/${m[2]}`, title: 'Bluesky post' }] : [];
}

/** Content kept in a blob instead of inline: where it is and how to read it. */
export type ContentBlob = { cid: string; format: 'pckt' | 'markdown' | 'leaflet' };

/** A content blob to fetch before rendering, when the record keeps it out of line. */
export function contentBlob(content: unknown): ContentBlob | undefined {
  if (!isObj(content)) return undefined;
  switch (content.$type) {
    case 'blog.pckt.content': {
      const cid = blobCid(content.blob);
      return cid && !arr(content.items).length ? { cid, format: 'pckt' } : undefined;
    }
    case 'at.markpub.markdown': {
      const text = isObj(content.text) ? content.text : {};
      const cid = blobCid(text.textBlob);
      return cid && !s(text.markdown).trim() ? { cid, format: 'markdown' } : undefined;
    }
    case 'pub.leaflet.content': {
      // With blobPages set, `pages` is only a stub and must be ignored.
      const cid = blobCid(content.blobPages);
      return cid ? { cid, format: 'leaflet' } : undefined;
    }
  }
  return undefined;
}

/** Blocks from a fetched content blob. */
export function fromContentBlob(format: ContentBlob['format'], body: string, blob: BlobUrl): Block[] {
  if (format === 'markdown') return fromMarkdown(body);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('The post’s content isn’t readable');
  }
  if (format === 'pckt') return fromPckt(Array.isArray(parsed) ? { items: parsed } : parsed, blob);
  return fromLeaflet(Array.isArray(parsed) ? { pages: parsed } : parsed, blob);
}

/**
 * Blocks for a standard.site `content` union, by its $type. Undefined for a
 * type with no renderer here (the caller falls back to textContent).
 */
export function fromContent(content: unknown, blob: BlobUrl): Block[] | undefined {
  if (!isObj(content)) return undefined;
  switch (content.$type) {
    case 'pub.leaflet.content':
      return fromLeaflet(content, blob);
    case 'blog.pckt.content':
      return fromPckt(content, blob);
    case 'app.offprint.content':
      return fromOffprint(content, blob);
    case 'at.markpub.markdown':
      return fromMarkdown(isObj(content.text) ? content.text.markdown : undefined);
  }
  return undefined;
}

/**
 * Drop empty paragraphs, and cut the article short once it passes a budget of
 * blocks and characters counted through nested lists, quotes and tables, so
 * one enormous post can't stall the canvas.
 */
export function tidyBlocks(blocks: Block[]): Block[] {
  let nodes = MAX_BLOCKS;
  let chars = MAX_CHARS;
  const spend = (n: number) => {
    nodes--;
    chars -= n;
    return nodes >= 0 && chars >= 0;
  };
  const spansLen = (spans: Span[]) => spans.reduce((n, x) => n + x.text.length, 0);
  const walk = (bs: Block[]): Block[] => {
    const out: Block[] = [];
    for (const b of bs) {
      if (nodes <= 0 || chars <= 0) break;
      switch (b.t) {
        case 'p':
          if (!b.spans.some((x) => x.text.trim())) continue;
          if (spend(spansLen(b.spans))) out.push(b);
          break;
        case 'h':
          if (spend(spansLen(b.spans))) out.push(b);
          break;
        case 'callout':
          if (spend(spansLen(b.spans))) out.push(b.blocks ? { ...b, blocks: walk(b.blocks) } : b);
          break;
        case 'code':
          if (spend(b.text.length)) out.push(b);
          break;
        case 'math':
          if (spend(b.tex.length)) out.push(b);
          break;
        case 'quote':
          if (spend(0)) out.push({ ...b, blocks: walk(b.blocks) });
          break;
        case 'list': {
          if (!spend(0)) break;
          const items: ListItem[] = [];
          for (const it of b.items) {
            if (!spend(0)) break;
            items.push({ ...it, blocks: walk(it.blocks) });
          }
          out.push({ ...b, items });
          break;
        }
        case 'table': {
          if (!spend(0)) break;
          const rows: typeof b.rows = [];
          for (const r of b.rows) {
            if (!spend(r.cells.reduce((n, c) => n + spansLen(c), 0))) break;
            rows.push(r);
          }
          out.push({ ...b, rows });
          break;
        }
        default:
          if (spend(0)) out.push(b);
      }
    }
    return out;
  };
  return walk(blocks);
}

// --- plain text, for search and reading time ---------------------------------------

const spanText = (spans: Span[]) => spans.map((x) => x.text).join('');

/** One string per paragraph, heading, list item or cell. */
export function blockText(blocks: Block[]): string[] {
  const out: string[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      switch (b.t) {
        case 'p':
        case 'h':
          out.push(spanText(b.spans));
          break;
        case 'callout':
          out.push(spanText(b.spans));
          walk(b.blocks ?? []);
          break;
        case 'quote':
          walk(b.blocks);
          break;
        case 'code':
          out.push(b.text);
          break;
        case 'list':
          for (const it of b.items) walk(it.blocks);
          break;
        case 'table':
          for (const r of b.rows) out.push(r.cells.map(spanText).join(' · '));
          break;
        case 'image':
          if (b.caption) out.push(b.caption);
          break;
        case 'link':
          out.push(b.title ?? b.href);
          break;
      }
    }
  };
  walk(blocks);
  return out.map((t) => t.trim()).filter(Boolean);
}

// --- DOM ------------------------------------------------------------------------

function spansInto(el: Node, spans: Span[], doc: Document) {
  for (const sp of spans) {
    let node: Node = doc.createTextNode(sp.text);
    const wrap = (tag: string) => {
      const w = doc.createElement(tag);
      w.appendChild(node);
      node = w;
    };
    if (sp.code) wrap('code');
    if (sp.bold) wrap('strong');
    if (sp.italic) wrap('em');
    if (sp.underline) wrap('u');
    if (sp.strike) wrap('s');
    if (sp.mark) wrap('mark');
    if (sp.mention) {
      // No href: the note follows it (to the card, or puts it on the canvas).
      const a = doc.createElement('a');
      a.className = 'mention';
      a.dataset.mention = sp.mention;
      a.appendChild(node);
      node = a;
    } else if (sp.href) {
      const a = doc.createElement('a');
      a.href = sp.href;
      a.target = '_blank';
      a.rel = 'noreferrer';
      a.appendChild(node);
      node = a;
    }
    el.appendChild(node);
  }
}

/** The blocks as DOM nodes: text nodes and a fixed set of plain elements only. */
export function renderBlocks(blocks: Block[], doc: Document = document): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const el = (tag: string, cls?: string) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    return e;
  };
  const put = (into: Node, bs: Block[]) => {
    for (const b of bs) {
      switch (b.t) {
        case 'p': {
          const p = el('p');
          spansInto(p, b.spans, doc);
          into.appendChild(p);
          break;
        }
        case 'h': {
          const h = el(`h${Math.min(6, Math.max(1, b.level))}`);
          spansInto(h, b.spans, doc);
          into.appendChild(h);
          break;
        }
        case 'callout': {
          const d = el('aside', 'callout');
          if (b.emoji) d.appendChild(doc.createTextNode(`${b.emoji} `));
          if (b.blocks) put(d, [{ t: 'p', spans: b.spans }, ...b.blocks]);
          else spansInto(d, b.spans, doc);
          into.appendChild(d);
          break;
        }
        case 'quote': {
          const q = el('blockquote');
          put(q, b.blocks);
          into.appendChild(q);
          break;
        }
        case 'code': {
          const pre = el('pre');
          const code = el('code');
          code.textContent = b.text;
          pre.appendChild(code);
          into.appendChild(pre);
          break;
        }
        case 'math': {
          const pre = el('pre', 'math');
          pre.textContent = b.tex;
          into.appendChild(pre);
          break;
        }
        case 'hr':
          into.appendChild(el('hr'));
          break;
        case 'list': {
          const list = el(b.ordered ? 'ol' : 'ul');
          if (b.ordered && b.start !== undefined && b.start !== 1) list.setAttribute('start', String(Math.trunc(b.start)));
          for (const it of b.items) {
            const li = el('li');
            if (it.checked !== undefined) {
              li.className = 'task';
              li.appendChild(doc.createTextNode(it.checked ? '☑ ' : '☐ '));
            }
            // A lone paragraph sits in the item directly, without a paragraph's margins.
            if (it.blocks.length >= 1 && it.blocks[0].t === 'p') {
              spansInto(li, it.blocks[0].spans, doc);
              put(li, it.blocks.slice(1));
            } else put(li, it.blocks);
            list.appendChild(li);
          }
          into.appendChild(list);
          break;
        }
        case 'image': {
          // Lichen notes can hold small pictures in their text (lichenMarkdown.ts).
          const src = b.src && DATA_IMAGE.test(b.src) ? b.src : safeHref(b.src);
          if (!src) {
            if (b.alt) {
              const p = el('p', 'img-alt');
              p.textContent = `[${b.alt}]`;
              into.appendChild(p);
            }
            break;
          }
          const fig = el('figure');
          const img = el('img') as HTMLImageElement;
          img.src = src;
          img.alt = b.alt ?? '';
          img.loading = 'lazy';
          img.setAttribute('draggable', 'false');
          img.referrerPolicy = 'no-referrer';
          fig.appendChild(img);
          if (b.caption) {
            const cap = el('figcaption');
            cap.textContent = b.caption;
            fig.appendChild(cap);
          }
          into.appendChild(fig);
          break;
        }
        case 'link': {
          const href = safeHref(b.href);
          if (!href) break;
          const a = el('a', 'bookmark') as HTMLAnchorElement;
          a.href = href;
          a.target = '_blank';
          a.rel = 'noreferrer';
          const t = el('strong');
          t.textContent = b.title || href;
          a.appendChild(t);
          if (b.description) {
            const d = el('span');
            d.textContent = b.description;
            a.appendChild(d);
          }
          into.appendChild(a);
          break;
        }
        case 'table': {
          const table = el('table');
          for (const r of b.rows) {
            const tr = el('tr');
            for (const c of r.cells) {
              const td = el(r.header ? 'th' : 'td');
              spansInto(td, c, doc);
              tr.appendChild(td);
            }
            table.appendChild(tr);
          }
          into.appendChild(table);
          break;
        }
      }
    }
  };
  put(frag, blocks);
  return frag;
}
