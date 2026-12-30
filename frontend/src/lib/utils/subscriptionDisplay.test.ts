import { describe, expect, it } from 'vitest';
import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import type { Subscription } from '$lib/types';
import { siteOf } from './subscriptionDisplay';

const sub = (id: number, over: Partial<Subscription>) =>
  ({ id, rkey: `r${id}`, title: `Site ${id}`, tags: [], ...over }) as Subscription;
const item = (type: string, over: object) => ({ type, item: over }) as unknown as FeedDisplayItem;

const gazette = sub(1, { siteUrl: 'https://www.gazette.example/blog' });
const publication = sub(2, {
  sourceType: 'atproto.documents',
  subjectDid: 'did:plc:writer',
  feedUrl: 'at://did:plc:writer/site.standard.publication/a',
});
const other = sub(3, {
  sourceType: 'atproto.documents',
  subjectDid: 'did:plc:writer',
  feedUrl: 'at://did:plc:writer/site.standard.publication/b',
});

describe('siteOf', () => {
  it("is an article's own subscription", () => {
    expect(siteOf(item('article', { subscriptionId: 1 }), [publication, gazette])).toBe(gazette);
  });

  it("is a document's publication, or else its writer's", () => {
    const from = (siteUri: string) => item('document', { siteUri, authorDid: 'did:plc:writer' });
    expect(siteOf(from(other.feedUrl!), [publication, other])).toBe(other);
    expect(siteOf(from('https://elsewhere.example'), [publication])).toBe(publication);
  });

  it("is the one site followed at a save's address", () => {
    const save = item('saved', { url: 'https://gazette.example/post' });
    expect(siteOf(save, [publication, gazette])).toBe(gazette);
    expect(siteOf(save, [gazette, sub(4, { siteUrl: 'https://gazette.example' })])).toBeUndefined();
    expect(siteOf(item('saved', { url: '' }), [sub(5, {})])).toBeUndefined();
  });
});
