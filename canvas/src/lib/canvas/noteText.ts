/**
 * Note text that merges when two members edit the same note at once.
 *
 * Everything else on a canvas is last-writer-wins per field group (record.ts);
 * for a note's words that would throw one person's whole edit away. So on a
 * shared canvas each layer also keeps, per note it has typed in, its own Yjs
 * update (`texts`): everything its author has done to that note's text. The
 * note's text is all members' updates applied together, which comes out the
 * same whatever order they arrive in. `content.text` is still written beside
 * it, so older builds, search and export keep reading plain Markdown.
 *
 * Text that existed before anyone's Yjs edits (a note written on a private
 * canvas, or by an older build) is put in as a "seed" by whoever edits it
 * first, under a client id worked out from the note and its text: two members
 * seeding the same words produce the very same update, so it isn't doubled.
 */

import * as Y from 'yjs';

/** The Y.Text in each note's doc. */
const FIELD = 't';

/** This tab's Yjs client id: random, so two tabs of the same account never clash. */
export const LOCAL_CLIENT = 1 + Math.floor(Math.random() * 0x7ffffffe);

/** An update as stored in a record: atproto bytes, `{ $bytes: base64 }` in JSON. */
export function storedBytes(u: Uint8Array): { $bytes: string } {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return { $bytes: btoa(s).replace(/=+$/, '') };
}

/** Bytes as read off a record, or null for anything else. */
export function readBytes(v: unknown): Uint8Array | null {
  if (v instanceof Uint8Array) return v;
  const b = (v as { $bytes?: unknown } | null)?.$bytes;
  if (typeof b !== 'string') return null;
  try {
    const s = atob(b.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function docOf(updates: (Uint8Array | undefined)[], clientID?: number): Y.Doc {
  const doc = new Y.Doc();
  if (clientID !== undefined) doc.clientID = clientID;
  for (const u of updates) if (u?.length) Y.applyUpdate(doc, u);
  return doc;
}

/** Whether everything applied: edits that build on others' not read here wait, unseen. */
const complete = (doc: Y.Doc) => !doc.store.pendingStructs && !doc.store.pendingDs;

/** Several updates as one (they're idempotent: the same edit twice counts once). */
export function mergeUpdates(updates: (Uint8Array | undefined)[]): Uint8Array | undefined {
  const all = updates.filter((u): u is Uint8Array => !!u?.length);
  if (!all.length) return undefined;
  return all.length === 1 ? all[0] : Y.mergeUpdates(all);
}

/** The text all these updates make, or null when there are none (or they're unreadable). */
export function textOf(updates: (Uint8Array | undefined)[]): string | null {
  if (!updates.some((u) => u?.length)) return null;
  try {
    return docOf(updates).getText(FIELD).toString();
  } catch {
    return null;
  }
}

/** A quick fingerprint of some bytes (FNV-1a), for the cache below. */
function fingerprint(u: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < u.length; i++) {
    h ^= u[i];
    h = Math.imul(h, 0x01000193);
  }
  return `${u.length}.${(h >>> 0).toString(36)}`;
}

const merged = new Map<string, { state: Uint8Array; text: string } | null>();

/**
 * A note's text from every layer's update for it, and the merged state (deleted
 * text collected). An update that won't parse is skipped, so one bad layer
 * can't take the canvas down. Null when there's nothing usable, or when some
 * edits build on others that aren't here (a layer not read, a member gone):
 * the text would be partial, so the note keeps its plain text instead.
 * Remembered, since polling merges the same updates over and over.
 */
export function mergedText(updates: Uint8Array[]): { state: Uint8Array; text: string } | null {
  if (!updates.length) return null;
  const key = updates.map(fingerprint).sort().join('|');
  if (merged.has(key)) return merged.get(key)!;
  const doc = new Y.Doc();
  let any = false;
  for (const u of updates) {
    try {
      Y.applyUpdate(doc, u);
      any = true;
    } catch (err) {
      console.warn('skipping an unreadable note edit', err);
    }
  }
  const out = any && complete(doc) ? { state: Y.encodeStateAsUpdate(doc), text: doc.getText(FIELD).toString() } : null;
  if (merged.size > 5000) merged.clear();
  merged.set(key, out);
  return out;
}

/** A 31-bit, non-zero id from a string (FNV-1a), for seeds. */
function hashId(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 1) % 0x7ffffffe) + 1;
}

/** `text` put into an empty note as everyone who seeds it would: the same bytes for the same words. */
function seed(key: string, text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = hashId(`${key}\n${text}`);
  doc.getText(FIELD).insert(0, text);
  return Y.encodeStateAsUpdate(doc);
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;

/**
 * This layer's update for note `key` after its text became `text`, or
 * undefined when the note should have none (nothing typed yet, or it can't
 * be kept: the note then merges as plain text, last writer wins).
 *
 * `known` is the note's merged state as last seen; `own` this layer's update
 * as last written; `before` the note's text before this edit, used as the
 * seed when nobody has Yjs edits for it yet (absent for a new note). The
 * change is the smallest single splice from what the updates say to `text`.
 */
export function editText(
  key: string,
  text: string,
  known: (Uint8Array | undefined)[],
  own: Uint8Array | undefined,
  before: string | undefined,
  clientID = LOCAL_CLIENT,
): Uint8Array | undefined {
  try {
    let doc = docOf([...known, own]);
    let seeded: Uint8Array | undefined;
    let current = doc.getText(FIELD).toString();
    if (!known.some((u) => u?.length) && !own?.length) {
      // A note that's new here is typed in whole by this layer.
      before ??= '';
      if (before === text) return own;
      if (before) seeded = seed(key, before);
      current = before;
    } else if (!complete(doc)) {
      // Built on edits not here: carry on as plain text rather than guess.
      return undefined;
    }
    if (current === text) return own;
    doc = docOf([...known, own, seeded], clientID);
    const from = Y.encodeStateVector(doc);
    const y = doc.getText(FIELD);
    let start = 0;
    while (start < current.length && start < text.length && current[start] === text[start]) start++;
    let end = 0;
    while (end < current.length - start && end < text.length - start && current[current.length - 1 - end] === text[text.length - 1 - end]) end++;
    // Never split an emoji (or any surrogate pair) between kept and changed text.
    if (start > 0 && isHigh(current.charCodeAt(start - 1))) start--;
    if (end > 0 && isHigh(current.charCodeAt(current.length - end - 1))) end--;
    const removed = current.length - start - end;
    doc.transact(() => {
      if (removed > 0) y.delete(start, removed);
      if (text.length - start - end > 0) y.insert(start, text.slice(start, text.length - end));
    });
    let next = mergeUpdates([own, seeded, Y.encodeStateAsUpdate(doc, from)]);
    // Merged updates keep deleted text (readable by every member). After a deletion, or once
    // it grows, write the note as a doc holds it instead, deleted text collected. That includes
    // others' edits too, which is harmless: an edit applied twice counts once.
    if (next && (removed > 0 || next.length > COMPACT_AT)) next = Y.encodeStateAsUpdate(docOf([...known, next]));
    // Too big for the record: this note goes back to plain text.
    return next && next.length <= MAX_UPDATE ? next : undefined;
  } catch (err) {
    console.warn('could not record a note edit', err);
    return undefined;
  }
}

/** Bytes past which this layer's update for a note is rewritten compactly. */
const COMPACT_AT = 8000;
/** The lexicon's limit for one update. */
const MAX_UPDATE = 20000;
