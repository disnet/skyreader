/**
 * A note's Markdown as a ProseMirror document and back. Notes are stored as
 * Markdown text; the editor works on this document. Parsing uses marked with
 * the same settings as the note's view (GFM, every newline kept), so what the
 * editor shows matches what the card shows. Anything the editor doesn't model
 * (tables, images, raw HTML lines, link definitions) is kept as a `raw` block
 * of the Markdown exactly as typed, so editing a note never loses it.
 */

import { Lexer, type Token, type Tokens } from 'marked';
import { Schema, type Mark, type Node as PMNode } from 'prosemirror-model';
import { MarkdownSerializer, type MarkdownSerializerState } from 'prosemirror-markdown';
import { decodeEntities, isMentionHref } from '../sources/articleBody';

export { isMentionHref };


/** Only these are put in an `href` in the editor; anything else is kept but inert. */
const safeEditorHref = (href: string) => (/^(https?:|mailto:)/i.test(href) ? href : null);

export const noteSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      content: 'inline*',
      group: 'block',
      parseDOM: [{ tag: 'p' }],
      toDOM: () => ['p', 0],
    },
    heading: {
      attrs: { level: { default: 1 } },
      content: 'inline*',
      group: 'block',
      defining: true,
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
      toDOM: (n) => [`h${n.attrs.level}`, 0],
    },
    blockquote: {
      content: 'block+',
      group: 'block',
      defining: true,
      parseDOM: [{ tag: 'blockquote' }],
      toDOM: () => ['blockquote', 0],
    },
    code_block: {
      attrs: { params: { default: '' } },
      content: 'text*',
      marks: '',
      group: 'block',
      code: true,
      defining: true,
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
      toDOM: () => ['pre', ['code', 0]],
    },
    /** Markdown the editor doesn't model, kept and edited as typed. */
    raw: {
      content: 'text*',
      marks: '',
      group: 'block',
      code: true,
      defining: true,
      parseDOM: [{ tag: 'div.md-raw', preserveWhitespace: 'full' }],
      toDOM: () => ['div', { class: 'md-raw', title: 'Markdown the editor shows as typed' }, 0],
    },
    horizontal_rule: {
      group: 'block',
      parseDOM: [{ tag: 'hr' }],
      toDOM: () => ['hr'],
    },
    bullet_list: {
      attrs: { tight: { default: true }, bullet: { default: '-' } },
      content: 'list_item+',
      group: 'block',
      parseDOM: [{ tag: 'ul' }],
      toDOM: () => ['ul', 0],
    },
    ordered_list: {
      attrs: { order: { default: 1 }, tight: { default: true } },
      content: 'list_item+',
      group: 'block',
      parseDOM: [{ tag: 'ol', getAttrs: (d) => ({ order: Number((d as HTMLElement).getAttribute('start') ?? 1) || 1 }) }],
      toDOM: (n) => ['ol', n.attrs.order === 1 ? {} : { start: n.attrs.order }, 0],
    },
    list_item: {
      /** null: a plain item; true/false: a task item, done or not. */
      attrs: { checked: { default: null } },
      content: 'block+',
      defining: true,
      parseDOM: [{ tag: 'li' }],
      toDOM: (n) => (n.attrs.checked == null ? ['li', 0] : ['li', { class: 'task', 'data-checked': String(n.attrs.checked) }, 0]),
    },
    /** `@` a card: shown as a chip, stored as `[label](target)`. */
    mention: {
      attrs: { href: {}, label: { default: '' } },
      inline: true,
      group: 'inline',
      atom: true,
      selectable: true,
      parseDOM: [
        {
          tag: 'span[data-mention]',
          getAttrs: (d) => ({ href: (d as HTMLElement).dataset.mention, label: (d as HTMLElement).textContent ?? '' }),
        },
      ],
      toDOM: (n) => ['span', { class: 'mention', 'data-mention': n.attrs.href }, n.attrs.label || 'card'],
    },
    text: { group: 'inline' },
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
    },
  },
  marks: {
    link: {
      attrs: { href: {}, title: { default: null } },
      inclusive: false,
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs: (d) => ({ href: (d as HTMLElement).getAttribute('href'), title: (d as HTMLElement).getAttribute('title') }),
        },
      ],
      toDOM: (m) => {
        const href = safeEditorHref(m.attrs.href);
        return ['a', href ? { href, title: m.attrs.title ?? href, rel: 'noreferrer' } : { title: m.attrs.href }, 0];
      },
    },
    em: {
      parseDOM: [{ tag: 'i' }, { tag: 'em' }, { style: 'font-style=italic' }],
      toDOM: () => ['em', 0],
    },
    strong: {
      parseDOM: [{ tag: 'strong' }, { tag: 'b', getAttrs: (d) => (d as HTMLElement).style.fontWeight !== 'normal' && null }],
      toDOM: () => ['strong', 0],
    },
    strike: {
      parseDOM: [{ tag: 's' }, { tag: 'del' }, { style: 'text-decoration=line-through' }],
      toDOM: () => ['s', 0],
    },
    code: {
      excludes: '_',
      parseDOM: [{ tag: 'code' }],
      toDOM: () => ['code', 0],
    },
  },
});

const s = noteSchema;
type Marks = readonly Mark[];

// --- Markdown → document ------------------------------------------------------

function inline(tokens: Token[] | undefined, marks: Marks, out: PMNode[]) {
  for (const tok of tokens ?? []) {
    switch (tok.type) {
      case 'strong':
        inline((tok as Tokens.Strong).tokens, s.marks.strong.create().addToSet(marks), out);
        break;
      case 'em':
        inline((tok as Tokens.Em).tokens, s.marks.em.create().addToSet(marks), out);
        break;
      case 'del':
        inline((tok as Tokens.Del).tokens, s.marks.strike.create().addToSet(marks), out);
        break;
      case 'codespan': {
        const t = (tok as Tokens.Codespan).text;
        if (t) out.push(s.text(decodeEntities(t), s.marks.code.create().addToSet(marks)));
        break;
      }
      case 'link': {
        const l = tok as Tokens.Link;
        if (isMentionHref(l.href)) {
          out.push(s.nodes.mention.create({ href: l.href, label: plain(l.tokens) }));
          break;
        }
        inline(l.tokens, s.marks.link.create({ href: l.href, title: l.title || null }).addToSet(marks), out);
        break;
      }
      case 'br':
        out.push(s.nodes.hard_break.create(null, null, marks));
        break;
      case 'html':
        // A note's `List<T>` is text, as the note's view shows it.
        if (tok.raw) out.push(s.text(tok.raw, marks));
        break;
      case 'text':
      case 'escape': {
        const t = tok as Tokens.Text;
        if (t.tokens?.length) inline(t.tokens, marks, out);
        else if (t.text) {
          // A newline inside a text token is a soft wrap; with breaks on, they come as `br`.
          const text = decodeEntities(t.text).replace(/\n/g, ' ');
          if (text) out.push(s.text(text, marks));
        }
        break;
      }
      default:
        if ('text' in tok && typeof tok.text === 'string' && tok.text) out.push(s.text(decodeEntities(tok.text), marks));
    }
  }
  return out;
}

/** A token list's text with its styling dropped, for a mention's label. */
function plain(tokens: Token[] | undefined): string {
  return (tokens ?? [])
    .map((t) => ('tokens' in t && t.tokens ? plain(t.tokens) : 'text' in t && typeof t.text === 'string' ? decodeEntities(t.text) : ''))
    .join('');
}

const rawBlock = (raw: string) => {
  const text = raw.replace(/^\n+|\n+$/g, '');
  return text ? s.nodes.raw.create(null, s.text(text)) : null;
};

/** Whether a paragraph's inline tokens hold something the editor can't show (an image). */
const hasImage = (tokens: Token[] | undefined): boolean =>
  (tokens ?? []).some((t) => t.type === 'image' || ('tokens' in t && hasImage(t.tokens)));

function blocks(tokens: Token[], out: PMNode[] = []): PMNode[] {
  for (const tok of tokens) {
    switch (tok.type) {
      case 'paragraph':
      case 'text': {
        const p = tok as Tokens.Paragraph | Tokens.Text;
        if (hasImage(p.tokens)) {
          const r = rawBlock(p.raw);
          if (r) out.push(r);
        } else if (p.tokens) out.push(s.nodes.paragraph.create(null, inline(p.tokens, [], [])));
        else out.push(s.nodes.paragraph.create(null, p.text ? s.text(decodeEntities(p.text)) : null));
        break;
      }
      case 'heading': {
        const h = tok as Tokens.Heading;
        out.push(s.nodes.heading.create({ level: h.depth }, inline(h.tokens, [], [])));
        break;
      }
      case 'blockquote': {
        const inner = blocks((tok as Tokens.Blockquote).tokens);
        out.push(s.nodes.blockquote.create(null, inner.length ? inner : s.nodes.paragraph.create()));
        break;
      }
      case 'code': {
        const c = tok as Tokens.Code;
        // An indented code block has no fence; it's written back fenced.
        out.push(s.nodes.code_block.create({ params: c.lang ?? '' }, c.text ? s.text(c.text) : null));
        break;
      }
      case 'hr':
        out.push(s.nodes.horizontal_rule.create());
        break;
      case 'list': {
        const l = tok as Tokens.List;
        const items = l.items.map((it) => {
          const inner = blocks(it.tokens.filter((x) => x.type !== 'checkbox'));
          return s.nodes.list_item.create({ checked: it.task ? !!it.checked : null }, inner.length ? inner : s.nodes.paragraph.create());
        });
        if (l.ordered) out.push(s.nodes.ordered_list.create({ order: typeof l.start === 'number' ? l.start : 1, tight: !l.loose }, items));
        else {
          const bullet = /^\s*([-*+])/.exec(l.raw)?.[1] ?? '-';
          out.push(s.nodes.bullet_list.create({ tight: !l.loose, bullet }, items));
        }
        break;
      }
      case 'space':
        break;
      default: {
        // Tables, HTML lines, link definitions: kept as typed.
        const r = rawBlock(tok.raw);
        if (r) out.push(r);
      }
    }
  }
  return out;
}

/** A note's Markdown as an editor document. */
export function parseNote(md: string): PMNode {
  let content: PMNode[] = [];
  try {
    content = blocks(new Lexer({ gfm: true, breaks: true }).lex(md));
  } catch {
    content = md.trim() ? [s.nodes.raw.create(null, s.text(md))] : [];
  }
  return s.nodes.doc.create(null, content.length ? content : s.nodes.paragraph.create());
}

// --- document → Markdown ------------------------------------------------------

/** Web addresses in plain text, left unescaped so they still autolink (`a_b` in a URL is not emphasis). */
const URLISH = /\b(?:https?:\/\/|www\.)[^\s<>]*[^\s<>.,;:!?'")\]_*~]/g;

/** A link whose text is its own address: written bare, as GFM autolinks it back. */
function isBareLink(mark: Mark, parent: PMNode, index: number): boolean {
  const child = parent.child(index);
  if (!child.isText || !child.text || mark.attrs.title) return false;
  const href: string = mark.attrs.href;
  if (child.text !== href && `http://${child.text}` !== href) return false;
  if (!/^(https?:\/\/|www\.)/.test(child.text)) return false;
  const same = (i: number) => i >= 0 && i < parent.childCount && mark.isInSet(parent.child(i).marks);
  return !same(index - 1) && !same(index + 1);
}

const escLabel = (t: string) => t.replace(/[\\[\]`*_~<]/g, '\\$&').replace(/\n/g, ' ');

const serializer = new MarkdownSerializer(
  {
    blockquote(state, node) {
      state.wrapBlock('> ', null, node, () => state.renderContent(node));
    },
    code_block(state, node) {
      const backticks = node.textContent.match(/`{3,}/gm);
      const fence = backticks ? backticks.sort().slice(-1)[0] + '`' : '```';
      state.write(fence + (node.attrs.params || '') + '\n');
      state.text(node.textContent, false);
      state.write('\n');
      state.write(fence);
      state.closeBlock(node);
    },
    raw(state, node) {
      state.text(node.textContent, false);
      state.closeBlock(node);
    },
    heading(state, node) {
      state.write('#'.repeat(node.attrs.level) + ' ');
      state.renderInline(node, false);
      state.closeBlock(node);
    },
    horizontal_rule(state, node) {
      state.write('---');
      state.closeBlock(node);
    },
    bullet_list(state, node) {
      state.renderList(node, '  ', () => (node.attrs.bullet || '-') + ' ');
    },
    ordered_list(state, node) {
      const start: number = node.attrs.order ?? 1;
      const maxW = String(start + node.childCount - 1).length;
      const space = ' '.repeat(maxW + 2);
      state.renderList(node, space, (i) => {
        const n = String(start + i);
        return ' '.repeat(maxW - n.length) + n + '. ';
      });
    },
    list_item(state, node) {
      if (node.attrs.checked != null) state.write(node.attrs.checked ? '[x] ' : '[ ] ');
      state.renderContent(node);
    },
    paragraph(state, node) {
      state.renderInline(node);
      state.closeBlock(node);
    },
    mention(state, node) {
      const label = escLabel(node.attrs.label || 'card');
      // A mention pasted in with an odd target is kept as its words only.
      state.write(isMentionHref(node.attrs.href) ? `[${label}](${node.attrs.href})` : label);
    },
    hard_break(state, node, parent, index) {
      // Notes keep every newline, so a plain one is a line break. A break at the very end is dropped.
      for (let i = index + 1; i < parent.childCount; i++)
        if (parent.child(i).type !== node.type) {
          state.write('\n');
          return;
        }
    },
    text(state, node, parent, index) {
      const text = node.text ?? '';
      if ((state as MarkdownSerializerState & { inAutolink?: boolean }).inAutolink || node.marks.some((m) => m.type === s.marks.code)) {
        state.text(text, false);
        return;
      }
      // At the start of a line (the block's, or after a line break), `- x` or `# x` would start a block.
      const lineStart = index === 0 || parent.child(index - 1).type === s.nodes.hard_break;
      let last = 0;
      let out = '';
      // `_` or `~` right after a bare link: GFM left it out of the link, and escaping it
      // would pull the backslash into the link next time, one more on every edit.
      const prev = index > 0 ? parent.child(index - 1) : null;
      const link = prev?.marks.find((m) => m.type === s.marks.link);
      if (link && !link.isInSet(node.marks) && isBareLink(link, parent, index - 1)) {
        last = /^[_~]*/.exec(text)![0].length;
        out = text.slice(0, last);
      }
      for (const m of text.matchAll(URLISH)) {
        out += state.esc(text.slice(last, m.index), lineStart && last === 0 && !out) + m[0];
        last = m.index + m[0].length;
      }
      out += state.esc(text.slice(last), lineStart && last === 0);
      state.text(out, false);
    },
  },
  {
    em: { open: '*', close: '*', mixable: true, expelEnclosingWhitespace: true },
    strong: { open: '**', close: '**', mixable: true, expelEnclosingWhitespace: true },
    strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
    link: {
      open(state, mark, parent, index) {
        const bare = isBareLink(mark, parent, index);
        (state as MarkdownSerializerState & { inAutolink?: boolean }).inAutolink = bare;
        return bare ? '' : '[';
      },
      close(state, mark) {
        const st = state as MarkdownSerializerState & { inAutolink?: boolean };
        const bare = st.inAutolink;
        st.inAutolink = undefined;
        if (bare) return '';
        // Balanced parentheses are fine in a link's address (`Dune_(novel)`); others would end it early.
        let href = String(mark.attrs.href).replace(/["\s<>]/g, (c) => encodeURIComponent(c));
        if ((href.match(/\(/g)?.length ?? 0) !== (href.match(/\)/g)?.length ?? 0)) href = href.replace(/\(/g, '%28').replace(/\)/g, '%29');
        return `](${href}${mark.attrs.title ? ` "${String(mark.attrs.title).replace(/"/g, '\\"')}"` : ''})`;
      },
      mixable: true,
    },
    code: {
      open(_state, _mark, parent, index) {
        return backticksFor(parent.child(index), -1);
      },
      close(_state, _mark, parent, index) {
        return backticksFor(parent.child(index - 1), 1);
      },
      escape: false,
    },
  },
);

function backticksFor(node: PMNode, side: number) {
  const ticks = /`+/g;
  let m: RegExpExecArray | null;
  let len = 0;
  if (node.isText) while ((m = ticks.exec(node.text!))) len = Math.max(len, m[0].length);
  let result = len > 0 && side > 0 ? ' `' : '`';
  for (let i = 0; i < len; i++) result += '`';
  if (len > 0 && side < 0) result += ' ';
  return result;
}

/** The document as a note's Markdown. One with no words left (an empty heading or list) is empty. */
export function serializeNote(doc: PMNode): string {
  let solid = false;
  doc.descendants((n) => {
    if (n.isAtom && n.type !== s.nodes.hard_break) solid = true;
    return !solid;
  });
  if (!solid && !doc.textContent.trim()) return '';
  return serializer.serialize(doc).replace(/\s+$/, '');
}
