import { describe, expect, it, vi } from 'vitest';

vi.mock('./atproto/auth.svelte', () => ({ auth: { current: { status: 'signedOut' } }, requireSession: () => ({}) }));

const { mentionsInLayer } = await import('./notifications.svelte');

const ME = 'did:plc:me';
const place = { kind: 'shared' as const, authority: 'did:plc:owner', rkey: 'r1' };

describe('mentions of you in a layer', () => {
  const layer = {
    nodes: [
      { key: 'n1', content: { text: `**Ask** [@me.test](at://${ME}) about [this](https://x.y)` }, stamps: { content: 1000 } },
      { key: 'n2', content: { text: `[@someone](at://did:plc:other)` } },
    ],
    comments: [{ key: 'c1', target: 'n2', text: `cc [@me](at://${ME})` }],
  };

  it('finds each text that names you, with the card to go to and a plain preview', () => {
    const found = mentionsInLayer(layer, 'did:plc:bob', ME, place, 'Plans', 5000);
    expect(found.map((m) => [m.id, m.target, m.snippet, m.at, m.read])).toEqual([
      ['shared:did:plc:owner/r1|did:plc:bob|node:n1', 'n1', 'Ask @me.test about this', 1000, false],
      ['shared:did:plc:owner/r1|did:plc:bob|comment:c1', 'n2', 'cc @me', 5000, false],
    ]);
    expect(found[0].canvasName).toBe('Plans');
  });

  it('doesn’t take a stamp from the far future as when it was written', () => {
    const odd = { nodes: [{ key: 'n', content: { text: `[@me](at://${ME})` }, stamps: { content: 1e300 } }] };
    expect(mentionsInLayer(odd, 'did:plc:bob', ME, place, 'x', 5000)[0].at).toBe(5000);
  });
});
