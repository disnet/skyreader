import { describe, expect, it } from 'vitest';
import { postWebUrl, summarize } from './bluesky';

const DOC = 'at://did:plc:a/site.standard.document/3n4vfs2wwis2p';
const PUB = 'at://did:plc:a/site.standard.publication/3m4vqsa4nyc2z';

const post = (embed: Record<string, unknown>) =>
  summarize({ uri: 'at://did:plc:b/app.bsky.feed.post/3k', cid: 'c', author: { did: 'did:plc:b', handle: 'b.test' }, record: { text: 'hi' }, embed });
const external = (associatedRefs?: { uri: string }[]) => ({ uri: 'https://a.test/post', title: 'A post', description: '', associatedRefs });

describe('summarize', () => {
  it('names the standard.site article a link is to', () => {
    const p = post({ $type: 'app.bsky.embed.external#view', external: external([{ uri: PUB }, { uri: DOC }]) });
    expect(p.external).toMatchObject({ uri: 'https://a.test/post', document: DOC });
  });

  it('names none for a publication’s home page or a plain link', () => {
    expect(post({ external: external([{ uri: PUB }]) }).external?.document).toBeUndefined();
    expect(post({ external: external() }).external?.document).toBeUndefined();
  });

  it('reads both the link and the quoted post', () => {
    const quoted = { uri: 'at://did:plc:c/app.bsky.feed.post/3q', value: { text: 'quoted' }, author: { handle: 'c.test' } };
    const p = post({
      $type: 'app.bsky.embed.recordWithMedia#view',
      media: { $type: 'app.bsky.embed.external#view', external: external([{ uri: DOC }]) },
      record: { record: quoted },
    });
    expect(p.external?.document).toBe(DOC);
    expect(p.quote).toEqual({ uri: quoted.uri, text: 'quoted', handle: 'c.test' });
  });

  it('survives a reference that can’t be read', () => {
    expect(post({ external: external([{ uri: 'at://did:web:%zz/site.standard.document/3k' }]) }).external?.document).toBeUndefined();
  });
});

it('links a post by its author’s DID when their handle doesn’t verify', () => {
  expect(postWebUrl('at://did:plc:b/app.bsky.feed.post/3k', 'handle.invalid')).toBe('https://bsky.app/profile/did:plc:b/post/3k');
});
