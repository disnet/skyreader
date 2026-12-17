import { describe, expect, it } from 'vitest';
import { decodeEntities, displayHost, parseMeta } from './meta';

const page = `<!doctype html><html><head>
<meta charset="utf-8">
<title>Plain &amp; simple</title>
<meta name="description" content="The plain description">
<meta property="og:title" content="Open &quot;Graph&quot; title">
<meta property='og:image' content='/img/card.png'>
<meta property="og:site_name" content="Example">
<link rel="icon" href="/favicon.svg">
<link rel="canonical" href="https://example.com/post">
<link rel="site.standard.document" href="at://did:plc:abc/site.standard.document/3d">
<!-- <meta property="og:description" content="commented out"> -->
<script>var x = '<meta property="og:description" content="in a script">';</script>
</head><body><meta property="og:description" content="in the body"></body></html>`;

describe('parseMeta', () => {
  it('prefers Open Graph, resolves relative addresses and finds the record link', () => {
    expect(parseMeta(page, 'https://example.com/post?ref=x')).toEqual({
      url: 'https://example.com/post',
      title: 'Open "Graph" title',
      description: 'The plain description',
      image: 'https://example.com/img/card.png',
      siteName: 'Example',
      icon: 'https://example.com/favicon.svg',
      atUri: 'at://did:plc:abc/site.standard.document/3d',
    });
  });

  it('falls back to the plain title and /favicon.ico', () => {
    const m = parseMeta('<title>\n  Just a  title </title>', 'https://example.com/a');
    expect(m).toEqual({ url: 'https://example.com/a', title: 'Just a title', icon: 'https://example.com/favicon.ico' });
  });

  it('reads rel=alternate at:// links, and ignores non-web images', () => {
    const m = parseMeta(
      '<link rel="alternate" href="at://did:plc:a/app.bsky.feed.post/3k"><meta property="og:image" content="javascript:x">',
      'https://bsky.app/x',
    );
    expect(m.atUri).toBe('at://did:plc:a/app.bsky.feed.post/3k');
    expect(m.image).toBeUndefined();
  });

  it('caps long text', () => {
    const m = parseMeta(`<meta name="description" content="${'a'.repeat(900)}">`, 'https://e.com');
    expect(m.description?.length).toBe(500);
  });
});

describe('at-tags', () => {
  it('prefers at:canonical over link tags, and ignores at:alternate', () => {
    const m = parseMeta(
      `<meta name="at:alternate" content="at://did:plc:a/site.standard.publication/self">
       <link rel="alternate" href="at://did:plc:a/app.bsky.feed.post/old">
       <meta name="at:canonical" content="at://did:plc:a/site.standard.document/3d">
       <meta name="at:canonical" content="at://did:plc:a/site.standard.document/second">`,
      'https://blog.test/p',
    );
    expect(m.atUri).toBe('at://did:plc:a/site.standard.document/3d');
  });

  it('skips a malformed at:canonical', () => {
    const m = parseMeta('<meta name="at:canonical" content="https://x.test"><link rel="alternate" href="at://did:plc:a/app.bsky.feed.post/3k">', 'https://x.test');
    expect(m.atUri).toBe('at://did:plc:a/app.bsky.feed.post/3k');
  });

  it('ignores a page that only references records', () => {
    expect(parseMeta('<meta name="at:alternate" content="at://did:plc:a/app.bsky.feed.post/3k">', 'https://x.test').atUri).toBeUndefined();
  });
});

describe('hostile HTML', () => {
  it('keeps a > inside a quoted value', () => {
    expect(parseMeta('<meta name="description" content="Home > Shop > Shoes">', 'https://x.test').description).toBe('Home > Shop > Shoes');
  });

  it('stays fast on unclosed tags, comments and titles', () => {
    for (const bad of ['<meta '.repeat(90_000), '<!--'.repeat(130_000), '<title>'.repeat(75_000), '<meta content="'.repeat(40_000)]) {
      const t = performance.now();
      parseMeta(bad, 'https://x.test');
      expect(performance.now() - t).toBeLessThan(500);
    }
  });
});

describe('helpers', () => {
  it('decodes entities', () => {
    expect(decodeEntities('a &amp; b &#39;c&#x27; &lt;d&gt; &unknown;')).toBe("a & b 'c' <d> &unknown;");
    expect(decodeEntities('It&rsquo;s here &mdash; finally&hellip;')).toBe('It’s here — finally…');
  });
  it('shows a host without www', () => {
    expect(displayHost('https://www.example.com/x')).toBe('example.com');
  });
});
