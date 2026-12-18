/**
 * The note editor: ProseMirror over a note's Markdown (see markdown.ts).
 * Typing Markdown shortcuts turns into formatting (`# `, `- `, `**bold**`…),
 * and `@` opens a picker of cards to mention.
 */

import { EditorState, Plugin, PluginKey, TextSelection, type Command } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView, type NodeView } from 'prosemirror-view';
import { Fragment, Slice, type Node as PMNode, type MarkType } from 'prosemirror-model';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap, chainCommands, exitCode, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { liftListItem, sinkListItem, splitListItem } from 'prosemirror-schema-list';
import { noteSchema as s, parseNote, serializeNote } from './markdown';
import { editorViews } from './refocus';
import { iconElement, mentionIcon } from './mentions';

/** `**x**`, `*x*`, `` `x` ``, `~~x~~` typed: the text gets the mark and the markers go. */
function markRule(re: RegExp, type: MarkType) {
  return new InputRule(re, (state, match, start, end) => {
    const inner = match[2];
    const lead = match[1].length;
    const from = start + lead;
    const tr = state.tr.delete(from, end).insertText(inner, from);
    tr.addMark(from, from + inner.length, type.create()).removeStoredMark(type);
    return tr;
  });
}

const rules = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,6})\s$/, s.nodes.heading, (m) => ({ level: m[1].length })),
    wrappingInputRule(/^\s*>\s$/, s.nodes.blockquote),
    wrappingInputRule(/^\s*([-+*])\s$/, s.nodes.bullet_list, (m) => ({ bullet: m[1] === '*' ? '*' : '-' })),
    wrappingInputRule(
      /^(\d+)\.\s$/,
      s.nodes.ordered_list,
      (m) => ({ order: +m[1] }),
      (m, node) => node.childCount + node.attrs.order === +m[1],
    ),
    textblockTypeInputRule(/^```([\w-]*)\s$/, s.nodes.code_block, (m) => ({ params: m[1] })),
    new InputRule(/^---$/, (state, _m, start) => {
      const $start = state.doc.resolve(start);
      if ($start.parent.type !== s.nodes.paragraph || $start.parent.textContent !== '--') return null;
      return state.tr.replaceRangeWith($start.before(), $start.after(), s.nodes.horizontal_rule.create()).scrollIntoView();
    }),
    // `[ ] ` or `[x] ` at the start of a list item makes it a task.
    new InputRule(/^\[([ xX])\]\s$/, (state, m, start, end) => {
      const $start = state.doc.resolve(start);
      const item = $start.depth >= 2 ? $start.node(-1) : null;
      if (!item || item.type !== s.nodes.list_item || $start.index(-1) !== 0) return null;
      return state.tr.delete(start, end).setNodeAttribute($start.before(-1), 'checked', m[1] !== ' ');
    }),
    markRule(/(^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, s.marks.strong),
    markRule(/(^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, s.marks.em),
    markRule(/(^|[^_\w])_([^_\s](?:[^_]*[^_\s])?)_$/, s.marks.em),
    markRule(/(^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, s.marks.strike),
    markRule(/(^|[^`])`([^`]+)`$/, s.marks.code),
  ],
});

const hardBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(s.nodes.hard_break.create()).scrollIntoView());
  return true;
});

const keys = keymap({
  'Mod-z': undo,
  'Shift-Mod-z': redo,
  'Mod-y': redo,
  'Mod-b': toggleMark(s.marks.strong),
  'Mod-i': toggleMark(s.marks.em),
  'Mod-e': toggleMark(s.marks.code),
  'Mod-Shift-x': toggleMark(s.marks.strike),
  'Shift-Enter': hardBreak,
  Enter: splitListItem(s.nodes.list_item),
  Tab: sinkListItem(s.nodes.list_item),
  'Shift-Tab': liftListItem(s.nodes.list_item),
  'Mod-Shift-8': wrapIn(s.nodes.bullet_list),
  'Mod-Alt-0': setBlockType(s.nodes.paragraph),
});

/** Grey hint text while the note is empty. */
function placeholder(text: string) {
  return new Plugin({
    props: {
      decorations(state) {
        const d = state.doc;
        if (d.childCount !== 1 || d.firstChild!.type !== s.nodes.paragraph || d.firstChild!.content.size) return null;
        return DecorationSet.create(d, [Decoration.node(0, d.firstChild!.nodeSize, { class: 'empty', 'data-placeholder': text })]);
      },
    },
  });
}

/** A task item's box, which ticks it without taking focus from the text. */
class TaskItemView implements NodeView {
  dom: HTMLLIElement;
  contentDOM: HTMLDivElement;
  box: HTMLInputElement;
  constructor(
    private node: PMNode,
    view: EditorView,
    getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('li');
    this.box = document.createElement('input');
    this.box.type = 'checkbox';
    this.box.contentEditable = 'false';
    this.box.addEventListener('mousedown', (e) => e.preventDefault());
    this.box.addEventListener('click', (e) => {
      e.preventDefault();
      // A note only being shown is read-only, its boxes too.
      if (!view.editable) return;
      const pos = getPos();
      if (pos == null) return;
      view.dispatch(view.state.tr.setNodeAttribute(pos, 'checked', !this.node.attrs.checked));
    });
    this.contentDOM = document.createElement('div');
    this.dom.append(this.box, this.contentDOM);
    this.sync();
  }
  sync() {
    const task = this.node.attrs.checked != null;
    this.dom.className = task ? 'task' : '';
    this.box.hidden = !task;
    this.box.checked = !!this.node.attrs.checked;
    this.contentDOM.className = task ? 'task-body' : 'item-body';
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }
  stopEvent(e: Event) {
    return e.target === this.box;
  }
  ignoreMutation(m: MutationRecord | { type: 'selection'; target: Node }) {
    return m.target === this.box;
  }
}

// --- @ mentions ---------------------------------------------------------------

/** An `@` being typed: where it starts and what follows it so far. */
export interface MentionQuery {
  from: number;
  to: number;
  query: string;
}

const mentionKey = new PluginKey<MentionQuery | null>('mention');
/** `@` at the start of a line or after a space, then up to 40 characters of a name (no line break, no second `@`). */
const TRIGGER = /(?:^|[\s([{"'“‘])@([^\s@][^@\n]{0,39}|)$/;

function findQuery(state: EditorState): MentionQuery | null {
  const sel = state.selection;
  if (!(sel instanceof TextSelection) || !sel.empty) return null;
  const $pos = sel.$from;
  if (!$pos.parent.isTextblock || $pos.parent.type.spec.code) return null;
  if (s.marks.code.isInSet($pos.marks())) return null;
  // Text before the cursor in this block, with anything that isn't text as a stop.
  const before = $pos.parent.textBetween(Math.max(0, $pos.parentOffset - 60), $pos.parentOffset, '\n', '\n');
  const m = TRIGGER.exec(before);
  if (!m) return null;
  const query = m[1];
  return { from: $pos.pos - query.length - 1, to: $pos.pos, query };
}

export interface MentionHandlers {
  /** The `@` query changed (null: no picker). */
  onQuery(q: MentionQuery | null, view: EditorView): void;
  /** A key pressed while the picker is open: true if the picker took it. */
  onKey(e: KeyboardEvent): boolean;
  /** Whether the picker is on screen (an `@` with no matches shows none). */
  showing(): boolean;
}

function mentions(h: MentionHandlers) {
  // Set by Escape: the picker stays shut for this `@` until it's gone.
  let dismissedAt: number | null = null;
  return new Plugin<MentionQuery | null>({
    key: mentionKey,
    state: {
      init: () => null,
      apply(tr, _old, _o, state) {
        if (tr.getMeta(mentionKey) === 'dismiss') {
          dismissedAt = findQuery(state)?.from ?? null;
          return null;
        }
        const q = findQuery(state);
        if (q && dismissedAt != null && q.from === tr.mapping.map(dismissedAt)) {
          dismissedAt = q.from;
          return null;
        }
        if (!q) dismissedAt = null;
        return q;
      },
    },
    view: () => {
      let last: MentionQuery | null = null;
      return {
        update(view) {
          const q = mentionKey.getState(view.state) ?? null;
          if (q?.from === last?.from && q?.query === last?.query) return;
          last = q;
          h.onQuery(q, view);
        },
        destroy() {
          h.onQuery(null, null as unknown as EditorView);
        },
      };
    },
    props: {
      handleKeyDown(view, e) {
        if (!mentionKey.getState(view.state)) return false;
        // Escape closes a picker that shows; with none showing, it finishes writing as usual.
        if (e.key === 'Escape') {
          if (!h.showing()) return false;
          view.dispatch(view.state.tr.setMeta(mentionKey, 'dismiss'));
          return true;
        }
        return h.onKey(e);
      },
    },
  });
}

/** Put a mention in place of the `@query` being typed. */
export function insertMention(view: EditorView, q: MentionQuery, href: string, label: string) {
  const node = s.nodes.mention.create({ href, label });
  const tr = view.state.tr.replaceWith(q.from, q.to, [node, s.text(' ')]);
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

// --- the editor ---------------------------------------------------------------

export interface NoteEditorOptions {
  text: string;
  placeholder?: string;
  /** The note's Markdown, after each change. */
  onChange(text: string): void;
  /** The longest the note may be, in characters of its Markdown: typing past it does nothing. */
  maxLength?: number;
  /** Focus left the editor. */
  onBlur?(text: string): void;
  mention?: MentionHandlers;
  /** Keys for the page around the editor, before the editor's own (Alt+↑ moves an attached note). */
  onKey?(e: KeyboardEvent, view: EditorView): boolean;
  /** Whether the text can be changed now; read-only (just showing the note) when false. Defaults to always. */
  editable?(): boolean;
}

/** Each editor's Markdown as last saved, so a change from outside (undo) can replace the text. */
const lastText = new WeakMap<EditorView, { text: string }>();

/** Show different text, from outside the editor (undo, another device). It isn't reported back through onChange. */
export function setNoteText(view: EditorView, text: string) {
  const last = lastText.get(view);
  if (!last || last.text === text) return;
  last.text = text;
  view.updateState(EditorState.create({ doc: parseNote(text), plugins: view.state.plugins }));
}

/** Pasted plain text is read as Markdown, so a pasted note keeps its formatting. */
function clipboardTextParser(text: string, $context: { parent: PMNode }) {
  if ($context.parent.type.spec.code) return text ? new Slice(Fragment.from(s.text(text)), 0, 0) : Slice.empty;
  return Slice.maxOpen(parseNote(text).content);
}

/** A URL pasted over selected text links the text instead of replacing it. */
function pasteLink(view: EditorView, e: ClipboardEvent): boolean {
  const text = e.clipboardData?.getData('text/plain').trim() ?? '';
  const { from, to, empty } = view.state.selection;
  if (empty || !/^https?:\/\/\S+$/.test(text) || view.state.selection.$from.parent.type.spec.code) return false;
  view.dispatch(view.state.tr.addMark(from, to, s.marks.link.create({ href: text })));
  return true;
}

const leave: Command = (_state, _dispatch, view) => {
  view?.dom.blur();
  return true;
};

export function createNoteEditor(place: HTMLElement, o: NoteEditorOptions): EditorView {
  const saved = { text: o.text };
  const state = EditorState.create({
    doc: parseNote(o.text),
    plugins: [
      ...(o.mention ? [mentions(o.mention)] : []),
      new Plugin({ props: { handleKeyDown: (v, e) => o.onKey?.(e, v) ?? false } }),
      // Escape and ⌘↵ finish writing.
      keymap({ Escape: leave, 'Mod-Enter': leave }),
      rules,
      keys,
      keymap(baseKeymap),
      history(),
      placeholder(o.placeholder ?? ''),
      // Past what a record can hold, a change that makes the note longer is refused, rather than cut off when saved.
      new Plugin({
        filterTransaction(tr) {
          if (!o.maxLength || !tr.docChanged) return true;
          const text = serializeNote(tr.doc);
          return text.length <= saved.text.length || [...text].length <= o.maxLength;
        },
      }),
    ],
  });
  const view: EditorView = new EditorView(place, {
    state,
    editable: o.editable,
    attributes: { class: 'md note-editor', spellcheck: 'true' },
    nodeViews: {
      list_item: (node, v, getPos) => new TaskItemView(node, v, getPos),
      // A chip with the icon of the kind of card it points at.
      mention: (node) => {
        const dom = document.createElement('span');
        dom.className = 'mention';
        dom.dataset.mention = node.attrs.href;
        dom.append(iconElement(mentionIcon(node.attrs.href)), node.attrs.label || 'card');
        return { dom };
      },
    },
    clipboardTextParser,
    handlePaste: (v, e) => pasteLink(v, e),
    dispatchTransaction(tr) {
      const next = view.state.apply(tr);
      view.updateState(next);
      if (tr.docChanged) {
        const text = serializeNote(next.doc);
        if (text !== saved.text) {
          saved.text = text;
          o.onChange(text);
        }
      }
    },
    handleDOMEvents: {
      blur: (v, e) => {
        // Focus moving to a part of the editor (a task box) isn't leaving it.
        if (e.relatedTarget instanceof Node && v.dom.contains(e.relatedTarget)) return false;
        o.onBlur?.(saved.text);
        return false;
      },
    },
  });
  editorViews.set(view.dom, view);
  lastText.set(view, saved);
  return view;
}

/** Put the cursor at the end of the note and focus it. */
export function focusAtEnd(view: EditorView) {
  view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
  view.focus();
}

/** Focus with the caret at a point on screen (where a press on the note's text landed), or at the end if it's off the text. */
export function focusAt(view: EditorView, at: { x: number; y: number }) {
  const hit = view.posAtCoords({ left: at.x, top: at.y });
  if (!hit) return focusAtEnd(view);
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))));
  view.focus();
}
