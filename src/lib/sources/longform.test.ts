import { describe, expect, it } from 'vitest';
import {
  documentUrl,
  markdownParagraphs,
  plaintextBlocks,
  summarizeDocument,
  summarizeWhtwnd,
  textParagraphs,
} from './longform';

const DID = 'did:plc:abc';

describe('documentUrl', () => {
  it('joins the base and path with one slash', () => {
    expect(documentUrl('https://blog.example/', '/posts/one')).toBe('https://blog.example/posts/one');
    expect(documentUrl('https://blog.example', 'posts/one')).toBe('https://blog.example/posts/one');
  });
  it('keeps the base’s query and fragment out of the path', () => {
    expect(documentUrl('https://x.com/?ref=1', '/post')).toBe('https://x.com/post');
    expect(documentUrl('https://x.com/#/', '/post?a=1')).toBe('https://x.com/post?a=1');
  });
  it('falls back to the base, and refuses non-web urls', () => {
    expect(documentUrl('https://blog.example', undefined)).toBe('https://blog.example/');
    expect(documentUrl('javascript:alert(1)', '/x')).toBeUndefined();
    expect(documentUrl(undefined, '/x')).toBeUndefined();
  });
});

describe('text', () => {
  it('splits plain text on blank lines', () => {
    expect(textParagraphs('One\nstill one\n\n\nTwo')).toEqual(['One\nstill one', 'Two']);
  });
  it('collects Leaflet plaintext blocks in order, skipping facets', () => {
    const content = {
      $type: 'pub.leaflet.content',
      pages: [
        {
          blocks: [
            { block: { $type: 'pub.leaflet.blocks.header', plaintext: 'Heading', level: 1 } },
            { block: { $type: 'pub.leaflet.blocks.text', plaintext: 'Body', facets: [{ plaintext: 'no' }] } },
            { block: { $type: 'pub.leaflet.blocks.unorderedList', children: [{ content: { plaintext: 'Item' } }] } },
          ],
        },
      ],
    };
    expect(plaintextBlocks(content)).toEqual(['Heading', 'Body', 'Item']);
  });
  it('leaves snake_case, arithmetic, comparisons and parenthesised links alone', () => {
    expect(markdownParagraphs('use my_var_name and 2 * 3 * 4, if x<3 and y>2 ok')).toEqual(['use my_var_name and 2 * 3 * 4, if x<3 and y>2 ok']);
    expect(markdownParagraphs('[wiki](https://en.wikipedia.org/wiki/Foo_(bar)) end, _yes_')).toEqual(['wiki end, yes']);
  });
  it('ignores fields of the wrong type', () => {
    expect(textParagraphs(5)).toEqual([]);
    expect(markdownParagraphs({})).toEqual([]);
  });
  it('turns markdown into plain paragraphs', () => {
    const md = '# Title\n\nSome **bold** and a [link](https://x.y).\nSame para.\n\n- a\n- b\n\n```\ncode\nmore\n```\n\n> quoted\n\n![alt](img.png)';
    expect(markdownParagraphs(md)).toEqual(['Title', 'Some bold and a link. Same para.', 'a', 'b', 'code\nmore', 'quoted', 'alt']);
  });
});

describe('summaries', () => {
  it('summarizes a standard.site document with its publication', () => {
    const a = summarizeDocument(
      {
        uri: `at://${DID}/site.standard.document/3k`,
        cid: 'c1',
        value: {
          site: `at://${DID}/site.standard.publication/p`,
          path: '/hello',
          title: 'Hello',
          description: 'Intro',
          textContent: 'One two three.\n\nFour.',
          coverImage: { ref: { $link: 'bafy' }, mimeType: 'image/jpeg' },
          publishedAt: '2026-01-01T00:00:00Z',
        },
      },
      { name: 'My Blog', url: 'https://me.leaflet.pub' },
      'https://pds.example',
    );
    expect(a).toMatchObject({
      title: 'Hello',
      site: 'My Blog',
      url: 'https://me.leaflet.pub/hello',
      paragraphs: ['One two three.', 'Four.'],
      words: 4,
    });
    expect(a.cover).toBe('https://pds.example/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Aabc&cid=bafy');
  });
  it('uses a loose document’s https site as its base', () => {
    const a = summarizeDocument(
      { uri: `at://${DID}/site.standard.document/3k`, cid: 'c', value: { site: 'https://www.example.com', path: '/p', title: 'T' } },
      undefined,
    );
    expect(a.url).toBe('https://www.example.com/p');
    expect(a.site).toBe('example.com');
  });
  it('survives malformed fields', () => {
    const a = summarizeDocument(
      { uri: `at://${DID}/site.standard.document/3k`, cid: 'c', value: { site: {} as never, textContent: 5 as never, coverImage: { mimeType: 1 as never } as never, title: 'x'.repeat(1000) } },
      undefined,
      'https://pds.example',
    );
    expect(a.title.length).toBe(300);
    expect(a.cover).toBeUndefined();
    expect(a.paragraphs).toEqual([]);
  });
  it('summarizes a WhiteWind entry and marks author-only ones as drafts', () => {
    const a = summarizeWhtwnd({
      uri: `at://${DID}/com.whtwnd.blog.entry/3x`,
      cid: 'c',
      value: { content: 'Hello *there*', title: 'Old post', visibility: 'author' },
    });
    expect(a).toMatchObject({ title: 'Old post', url: `https://whtwnd.com/${DID}/3x`, site: 'WhiteWind', draft: true, paragraphs: ['Hello there'] });
  });
});
