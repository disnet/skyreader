// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createSelector, findTextInDOM } from '../../../../shared/reader/textSelector';
import { XrpcError } from '../atproto/xrpc';
import { CANVAS_GENERATOR, highlightNoteRecord, HighlightWriteError, isWebUrl, publishHighlight, unpublishHighlight, withMarginLink, withNote, writeHighlight } from './highlightWrite';
import { readerFragment } from './readerHtml';

const selector = { type: 'TextQuoteSelector' as const, exact: 'the passage', prefix: 'before ', suffix: ' after' };
const at = new Date('2026-12-20T18:00:00.000Z');

describe('highlightNoteRecord', () => {
  it('is a plain highlight without a note, shaped as Skyreader shapes its own', () => {
    expect(highlightNoteRecord({ url: 'https://example.com/a', title: ' A title ', selector, createdAt: at })).toEqual({
      $type: 'at.margin.note',
      motivation: 'highlighting',
      target: { source: 'https://example.com/a', title: 'A title', selector },
      generator: { name: 'Skyreader Canvas', homepage: 'https://canvas.skyreader.app' },
      createdAt: '2026-12-20T18:00:00.000Z',
    });
  });

  it('carries a note as its body, and comments', () => {
    const r = highlightNoteRecord({ url: 'https://example.com/a', selector, note: '  why this matters ', createdAt: at }) as Record<string, unknown>;
    expect(r.motivation).toBe('commenting');
    expect(r.body).toEqual({ value: 'why this matters', format: 'text/plain' });
  });

  it('leaves out an empty note, empty context and a missing title', () => {
    const r = highlightNoteRecord({ url: 'https://example.com/a', selector: { type: 'TextQuoteSelector', exact: 'x', prefix: '' }, note: '  ', createdAt: at }) as Record<string, unknown>;
    expect(r.body).toBeUndefined();
    expect(r.motivation).toBe('highlighting');
    expect(r.target).toEqual({ source: 'https://example.com/a', selector: { type: 'TextQuoteSelector', exact: 'x' } });
  });

  it('cuts a long title to Margin’s 500 bytes between characters', () => {
    const r = highlightNoteRecord({ url: 'https://example.com/a', title: 'é'.repeat(400), selector, createdAt: at });
    expect(new TextEncoder().encode(r.target!.title!).length).toBe(500);
  });
});

describe('isWebUrl', () => {
  it('takes http(s) only', () => {
    expect(isWebUrl('https://example.com')).toBe(true);
    expect(isWebUrl('http://example.com')).toBe(true);
    expect(isWebUrl('at://did:plc:x/a/b')).toBe(false);
    expect(isWebUrl('not a url')).toBe(false);
    expect(isWebUrl(undefined)).toBe(false);
  });
});

describe('writeHighlight', () => {
  const ok = () => new Response(JSON.stringify({ cid: 'bafy' }), { status: 200 });

  it('puts the note in your highlights space under a TID', async () => {
    const fetchHandler = vi.fn(async (_path: string, _init?: RequestInit) => ok());
    const record = highlightNoteRecord({ url: 'https://example.com/a', selector, createdAt: at });
    const out = await writeHighlight({ fetchHandler }, 'did:plc:me', record);
    const [path, init] = fetchHandler.mock.calls[0];
    expect(path).toBe('/xrpc/com.atproto.space.putRecord');
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({
      space: 'at:space/did:plc:me/app.skyreader.space.highlights/self',
      repo: 'did:plc:me',
      collection: 'at.margin.note',
      record,
    });
    expect(body.rkey).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/);
    expect(out.uri).toBe(`at:space/did:plc:me/app.skyreader.space.highlights/self/did:plc:me/at.margin.note/${body.rkey}`);
  });

  it('says what to do when the space isn’t there yet', async () => {
    const fetchHandler = async () => new Response(JSON.stringify({ error: 'SpaceNotFound' }), { status: 400 });
    await expect(writeHighlight({ fetchHandler }, 'did:plc:me', highlightNoteRecord({ url: 'https://e.com', selector, createdAt: at }))).rejects.toBeInstanceOf(HighlightWriteError);
  });

  it('passes other failures on', async () => {
    const fetchHandler = async () => new Response(JSON.stringify({ error: 'InsufficientScope' }), { status: 403 });
    await expect(writeHighlight({ fetchHandler }, 'did:plc:me', highlightNoteRecord({ url: 'https://e.com', selector, createdAt: at }))).rejects.toBeInstanceOf(XrpcError);
  });
});

describe('a selection in a save’s text', () => {
  it('makes a selector the shared code finds again in the same text', () => {
    const el = document.createElement('div');
    el.append(readerFragment('<p>One <em>repeated</em> line.</p><p>Two repeated line, the one we want.</p>'));
    document.body.append(el);
    const text = el.querySelectorAll('p')[1].firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 4);
    range.setEnd(text, 17);
    const sel = createSelector(range, el);
    expect(sel.exact).toBe('repeated line');
    const found = findTextInDOM(sel, el);
    expect(found?.startContainer).toBe(text);
    expect(found?.startOffset).toBe(4);
  });
});

describe('withNote', () => {
  const skyreaders = {
    $type: 'at.margin.note',
    motivation: 'highlighting',
    target: { source: 'https://e.com', selector },
    tags: ['keep'],
    generator: { name: 'Skyreader', homepage: 'https://skyreader.app' },
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  it('adds a note and keeps everything else', () => {
    expect(withNote(skyreaders, ' a thought ')).toEqual({ ...skyreaders, motivation: 'commenting', body: { value: 'a thought', format: 'text/plain' } });
  });

  it('takes an emptied note off', () => {
    const noted = withNote(skyreaders, 'a thought');
    expect(withNote(noted, '  ')).toEqual(skyreaders);
  });

  it('leaves a motivation it doesn’t know alone', () => {
    expect((withNote({ ...skyreaders, motivation: 'bookmarking' }, 'x') as Record<string, unknown>).motivation).toBe('bookmarking');
  });
});

describe('writeHighlight over an existing note', () => {
  it('keeps its key', async () => {
    const fetchHandler = vi.fn(async (_path: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    const out = await writeHighlight({ fetchHandler }, 'did:plc:me', highlightNoteRecord({ url: 'https://e.com', selector, createdAt: at }), '3kold22222222');
    expect(JSON.parse(String(fetchHandler.mock.calls[0][1]!.body)).rkey).toBe('3kold22222222');
    expect(out.rkey).toBe('3kold22222222');
  });
});

describe('making a highlight public', () => {
  it('copies the passage and note to your repo under the same key, written by Canvas, keeping its tags private', async () => {
    const fetchHandler = vi.fn(async (_path: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    const record = { ...highlightNoteRecord({ url: 'https://e.com', selector, note: 'why', createdAt: at }), tags: ['t'], generator: { name: 'Skyreader' } };
    const { uri } = await publishHighlight({ fetchHandler }, 'did:plc:me', { ...record, sidecarish: 1 } as typeof record, '3kold22222222');
    expect(uri).toBe('at://did:plc:me/at.margin.note/3kold22222222');
    const [path, init] = fetchHandler.mock.calls[0];
    expect(path).toContain('com.atproto.repo.putRecord');
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ repo: 'did:plc:me', collection: 'at.margin.note', rkey: '3kold22222222' });
    const { tags: _tags, ...rest } = record;
    expect(body.record).toEqual({ ...rest, generator: CANVAS_GENERATOR });
  });

  it('takes the copy down by its key', async () => {
    const fetchHandler = vi.fn(async (_path: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    await unpublishHighlight({ fetchHandler }, 'did:plc:me', '3kold22222222');
    const [path, init] = fetchHandler.mock.calls[0];
    expect(path).toContain('com.atproto.repo.deleteRecord');
    expect(JSON.parse(String(init!.body))).toEqual({ repo: 'did:plc:me', collection: 'at.margin.note', rkey: '3kold22222222' });
  });

  it('tells Skyreader’s sidecar which note it was published as, and takes that off again', () => {
    const meta = { highlightId: 'h1', subject: { itemKey: 'k', itemType: 'saved' }, pinnedAt: 'x' };
    const linked = withMarginLink(meta, { uri: 'at://did:plc:me/at.margin.note/r', rkey: 'r', note: 'why' });
    expect(linked).toEqual({ ...meta, marginUri: 'at://did:plc:me/at.margin.note/r', marginRkey: 'r', marginNote: 'why' });
    expect(withMarginLink(linked, null)).toEqual(meta);
  });
});
