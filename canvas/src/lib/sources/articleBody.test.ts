// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  applyFacets,
  blockText,
  contentBlob,
  fromContent,
  fromContentBlob,
  fromMarkdown,
  renderBlocks,
  tidyBlocks,
  type Block,
} from './articleBody';

const blob = (cid: string) => `https://pds.test/blob/${cid}`;
const facet = (byteStart: number, byteEnd: number, ...features: object[]) => ({ index: { byteStart, byteEnd }, features });
const html = (blocks: Block[]) => {
  const div = document.createElement('div');
  div.appendChild(renderBlocks(blocks));
  return div.innerHTML;
};

describe('applyFacets', () => {
  it('styles byte ranges, counting UTF-8 bytes', () => {
    // "é" is two bytes, so "bold" starts at byte 3.
    const spans = applyFacets('é bold link', [
      facet(3, 7, { $type: 'pub.leaflet.richtext.facet#bold' }),
      facet(8, 12, { $type: 'pub.leaflet.richtext.facet#link', uri: 'https://x.test/' }),
    ]);
    expect(spans).toEqual([{ text: 'é ' }, { text: 'bold', bold: true }, { text: ' ' }, { text: 'link', href: 'https://x.test/' }]);
  });
  it('ignores unsafe links and broken ranges', () => {
    const spans = applyFacets('click', [
      facet(0, 5, { $type: 'blog.pckt.richtext.facet#link', uri: 'javascript:alert(1)' }),
      facet(3, 99, { $type: 'blog.pckt.richtext.facet#bold' }),
    ]);
    expect(spans).toEqual([{ text: 'click' }]);
  });
});

describe('limits', () => {
  it('snaps facet cuts to character boundaries', () => {
    expect(applyFacets('héllo', [facet(2, 4, { $type: 'x#bold' })]).map((x) => x.text)).toEqual(['h', 'él', 'lo']);
  });
  it('caps nested lists, not just top-level blocks', () => {
    const items = Array.from({ length: 10_000 }, (_, i) => ({ $type: 'blog.pckt.block.listItem', content: [{ $type: 'blog.pckt.block.text', plaintext: `item ${i}` }] }));
    const blocks = tidyBlocks(fromContent({ $type: 'blog.pckt.content', items: [{ $type: 'blog.pckt.block.bulletList', content: items }] }, blob)!);
    expect(blockText(blocks).length).toBeLessThan(2000);
  });
  it('uses Leaflet blobPages over stub pages', () => {
    expect(
      contentBlob({ $type: 'pub.leaflet.content', pages: [{ blocks: [{ block: { $type: 'pub.leaflet.blocks.text', plaintext: 'stub' } }] }], blobPages: { ref: { $link: 'bafyp' } } }),
    ).toEqual({ cid: 'bafyp', format: 'leaflet' });
  });
  it('reads blocks grouped inside a Leaflet canvas page', () => {
    const blocks = fromContent(
      {
        $type: 'pub.leaflet.content',
        pages: [{ $type: 'pub.leaflet.pages.canvas', blocks: [{ x: 0, y: 0, block: { $type: 'pub.leaflet.pages.linearDocument', blocks: [{ block: { $type: 'pub.leaflet.blocks.text', plaintext: 'inside' } }] } }] }],
      },
      blob,
    )!;
    expect(blockText(blocks)).toEqual(['inside']);
  });
  it('fails loudly on an unreadable content blob', () => {
    expect(() => fromContentBlob('pckt', '{not json', blob)).toThrow();
  });
});

describe('Leaflet', () => {
  it('reads headers, text, lists, images and code across pages', () => {
    const blocks = fromContent(
      {
        $type: 'pub.leaflet.content',
        pages: [
          {
            $type: 'pub.leaflet.pages.linearDocument',
            blocks: [
              { block: { $type: 'pub.leaflet.blocks.header', level: 2, plaintext: 'Intro' } },
              { block: { $type: 'pub.leaflet.blocks.text', plaintext: 'Hello' } },
              {
                block: {
                  $type: 'pub.leaflet.blocks.unorderedList',
                  children: [
                    {
                      content: { $type: 'pub.leaflet.blocks.text', plaintext: 'one' },
                      children: [{ content: { $type: 'pub.leaflet.blocks.text', plaintext: 'nested' } }],
                    },
                  ],
                },
              },
              { block: { $type: 'pub.leaflet.blocks.image', image: { ref: { $link: 'bafyimg' } }, alt: 'pic', aspectRatio: { width: 1, height: 1 } } },
              { block: { $type: 'pub.leaflet.blocks.code', plaintext: 'x = 1', language: 'py' } },
              { block: { $type: 'pub.leaflet.blocks.html', html: '<script>alert(1)</script>' } },
            ],
          },
          { $type: 'pub.leaflet.pages.linearDocument', blocks: [{ block: { $type: 'pub.leaflet.blocks.text', plaintext: 'Page two' } }] },
        ],
      },
      blob,
    )!;
    expect(html(blocks)).toBe(
      '<h2>Intro</h2><p>Hello</p><ul><li>one<ul><li>nested</li></ul></li></ul>' +
        '<figure><img src="https://pds.test/blob/bafyimg" alt="pic" loading="lazy" draggable="false" referrerpolicy="no-referrer"></figure>' +
        '<pre><code>x = 1</code></pre><hr><p>Page two</p>',
    );
    expect(blockText(blocks)).toEqual(['Intro', 'Hello', 'one', 'nested', 'x = 1', 'Page two']);
  });
});

describe('pckt', () => {
  it('reads inline items, task lists and tables', () => {
    const blocks = fromContent(
      {
        $type: 'blog.pckt.content',
        items: [
          { $type: 'blog.pckt.block.heading', level: 1, plaintext: 'Title' },
          { $type: 'blog.pckt.block.blockquote', content: [{ $type: 'blog.pckt.block.text', plaintext: 'quoted' }] },
          { $type: 'blog.pckt.block.taskList', content: [{ $type: 'blog.pckt.block.taskItem', checked: true, content: [{ $type: 'blog.pckt.block.text', plaintext: 'done' }] }] },
          {
            $type: 'blog.pckt.block.table',
            content: [
              { $type: 'blog.pckt.block.tableRow', content: [{ $type: 'blog.pckt.block.tableHeader', content: [{ $type: 'blog.pckt.block.text', plaintext: 'A' }] }] },
              { $type: 'blog.pckt.block.tableRow', content: [{ $type: 'blog.pckt.block.tableCell', content: [{ $type: 'blog.pckt.block.text', plaintext: '1' }] }] },
            ],
          },
          { $type: 'blog.pckt.block.image', attrs: { src: 'javascript:alert(1)', alt: 'x' } },
        ],
      },
      blob,
    )!;
    expect(html(blocks)).toBe(
      '<h1>Title</h1><blockquote><p>quoted</p></blockquote><ul><li class="task">☑ done</li></ul>' +
        '<table><tr><th>A</th></tr><tr><td>1</td></tr></table><p class="img-alt">[x]</p>',
    );
  });
  it('finds content kept in a blob and reads it', () => {
    expect(contentBlob({ $type: 'blog.pckt.content', blob: { ref: { $link: 'bafyc' } } })).toEqual({ cid: 'bafyc', format: 'pckt' });
    expect(contentBlob({ $type: 'blog.pckt.content', items: [{}], blob: { ref: { $link: 'bafyc' } } })).toBeUndefined();
    const body = JSON.stringify({ items: [{ $type: 'blog.pckt.block.text', plaintext: 'from blob' }] });
    expect(blockText(fromContentBlob('pckt', body, blob))).toEqual(['from blob']);
  });
});

describe('Offprint', () => {
  it('reads callouts, ordered lists and bookmarks', () => {
    const blocks = fromContent(
      {
        $type: 'app.offprint.content',
        items: [
          { $type: 'app.offprint.block.callout', emoji: '💡', plaintext: 'Tip' },
          { $type: 'app.offprint.block.orderedList', start: 3, children: [{ content: { $type: 'app.offprint.block.text', plaintext: 'third' } }] },
          { $type: 'app.offprint.block.webBookmark', href: 'https://x.test/a', title: 'A site' },
          { $type: 'app.offprint.block.codeBlock', code: 'let a' },
        ],
      },
      blob,
    )!;
    expect(html(blocks)).toBe(
      '<aside class="callout">💡 Tip</aside><ol start="3"><li>third</li></ol>' +
        '<a class="bookmark" href="https://x.test/a" target="_blank" rel="noreferrer"><strong>A site</strong></a><pre><code>let a</code></pre>',
    );
  });
});

describe('markdown', () => {
  it('renders structure and styling but never raw HTML or unsafe links', () => {
    const blocks = fromMarkdown(
      '# Hi\n\nSome **bold**, _it_, `code` & [a link](https://x.test) and [bad](javascript:alert(1)).\n\n<img src=x onerror=alert(1)>\n\n- [x] done\n- todo\n\n> quote\n\n![cat](https://img.test/cat.png)',
    );
    expect(html(blocks)).toBe(
      '<h1>Hi</h1><p>Some <strong>bold</strong>, <em>it</em>, <code>code</code> &amp; <a href="https://x.test/" target="_blank" rel="noreferrer">a link</a> and bad.</p>' +
        '<ul><li class="task">☑ done</li><li>todo</li></ul><blockquote><p>quote</p></blockquote>' +
        '<a class="bookmark" href="https://img.test/cat.png" target="_blank" rel="noreferrer"><strong>Image: cat</strong></a>',
    );
  });
  it('joins soft wraps, keeps text from HTML blocks and decodes entities', () => {
    expect(blockText(fromMarkdown('one line\nwrapped here &mdash; &#x263A;\n\n<div align="center">\nCentered intro\n</div>\n\n<script>alert(1)</script>'))).toEqual([
      'one line wrapped here — ☺',
      'Centered intro',
    ]);
  });
  it('reads at.markpub.markdown content', () => {
    expect(blockText(fromContent({ $type: 'at.markpub.markdown', text: { markdown: 'Hello *there*' } }, blob)!)).toEqual(['Hello there']);
  });
});

describe('markdown with breaks (notes)', () => {
  it('keeps single line breaks as breaks', () => {
    expect(fromMarkdown('one\ntwo', { note: true })).toEqual([{ t: 'p', spans: [{ text: 'one' }, { text: '\n' }, { text: 'two' }] }]);
    expect(fromMarkdown('one\ntwo')).toEqual([{ t: 'p', spans: [{ text: 'one two' }] }]);
  });
  it('still reads lists, emphasis and links', () => {
    const b = fromMarkdown('- **a**\n- [x] [b](https://example.com)\n- [c](javascript:alert(1))', { note: true });
    expect(b).toEqual([
      {
        t: 'list',
        ordered: false,
        start: undefined,
        items: [
          { checked: undefined, blocks: [{ t: 'p', spans: [{ bold: true, text: 'a' }] }] },
          { checked: true, blocks: [{ t: 'p', spans: [{ href: 'https://example.com/', text: 'b' }] }] },
          { checked: undefined, blocks: [{ t: 'p', spans: [{ href: undefined, text: 'c' }] }] },
        ],
      },
    ]);
  });
});

describe('markdown in notes', () => {
  it('shows HTML-looking text and link definitions as typed', () => {
    expect(fromMarkdown('use List<T> and <tab>', { note: true })).toEqual([
      { t: 'p', spans: [{ text: 'use List' }, { text: '<T>' }, { text: ' and ' }, { text: '<tab>' }] },
    ]);
    expect(html(fromMarkdown('<div>hi</div>', { note: true }))).toBe('<p>&lt;div&gt;hi&lt;/div&gt;</p>');
    expect(html(fromMarkdown('[1]: https://x.test', { note: true }))).toBe('<p>[1]: https://x.test</p>');
    // Articles still drop them.
    expect(fromMarkdown('use List<T>')).toEqual([{ t: 'p', spans: [{ text: 'use List' }] }]);
  });
});
