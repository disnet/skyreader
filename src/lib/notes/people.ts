/**
 * People in notes: a mention of an account is a link to its DID,
 * `[@handle](at://did:…)`, so it survives handle changes. A layer of a canvas
 * also lists the accounts its text mentions (`mentions`), so the network's
 * backlink index can tell someone they were mentioned on a public canvas.
 *
 * Pure functions only.
 */

const DID = 'did:[a-z]+:[A-Za-z0-9._:%-]+';
const PERSON = new RegExp(`^at://(${DID})$`);
/** A Markdown link to an account, anywhere in a text. */
const PERSON_LINK = new RegExp(`\\]\\(at://(${DID})\\)`, 'g');

export const personHref = (did: string) => `at://${did}`;
export const personDid = (href: string): string | null => PERSON.exec(href)?.[1] ?? null;
export const isPersonHref = (href: string) => PERSON.test(href);

/** The accounts a note's Markdown mentions, in order, once each. */
export function mentionedIn(text: string | undefined): string[] {
  if (!text) return [];
  return [...new Set([...text.matchAll(PERSON_LINK)].map((m) => m[1]))];
}

/** A note's Markdown as plain words for a short preview: mentions and links become their labels. */
export function plainText(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1')
    .replace(/[*_~`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One piece of text in a layer, with where it is and when its author last changed it. */
export interface LayerText {
  /** Unique in the layer: the kind of item and its key. */
  key: string;
  text: string;
  /** The node to go to for it, when there is one. */
  target?: string;
  /** When its author last stamped it (record.ts), if they have since making it. */
  at?: number;
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : null);
const list = (x: unknown): Obj[] => (Array.isArray(x) ? x.map(obj).filter((o): o is Obj => !!o) : []);
const str = (x: unknown) => (typeof x === 'string' ? x : undefined);
const stamp = (x: Obj, group: string) => {
  const v = obj(x.stamps)?.[group];
  return typeof v === 'number' ? v : undefined;
};

/**
 * Every bit of written text in one member's layer of a canvas (a stored
 * com.disnetdev.epsilon.canvas record): note cards, comments clipped to cards,
 * connection notes, and what they wrote over other members' notes and
 * connections. Read defensively: it's someone else's record.
 */
export function layerTexts(layer: unknown): LayerText[] {
  const l = obj(layer);
  if (!l) return [];
  const out: LayerText[] = [];
  for (const n of list(l.nodes)) {
    const key = str(n.key);
    const text = str(obj(n.content)?.text);
    if (key && text) out.push({ key: `node:${key}`, text, target: key, at: stamp(n, 'content') });
  }
  for (const c of list(l.comments)) {
    const key = str(c.key);
    const text = str(c.text);
    if (key && text) out.push({ key: `comment:${key}`, text, target: str(c.target), at: stamp(c, 'content') });
  }
  for (const e of list(l.edges)) {
    const key = str(e.key);
    const text = str(e.note);
    if (key && text) out.push({ key: `edge:${key}`, text, target: str(e.from), at: stamp(e, 'meaning') });
  }
  for (const p of list(l.patches)) {
    const target = str(p.target);
    if (!target) continue;
    const text = str(obj(p.content)?.text);
    if (p.of === 'node' && text) out.push({ key: `patch:node:${target}`, text, target, at: stamp(p, 'content') });
    const note = str(p.note);
    if (p.of === 'edge' && note) out.push({ key: `patch:edge:${target}`, text: note, at: stamp(p, 'meaning') });
  }
  return out;
}

/** The longest list of mentioned accounts a layer carries (lexicon maxLength). */
export const MENTIONS_MAX = 1000;

/** Every account a layer's text mentions, for its `mentions` list. */
export function layerMentions(layer: unknown): string[] {
  return [...new Set(layerTexts(layer).flatMap((t) => mentionedIn(t.text)))].slice(0, MENTIONS_MAX);
}
