// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderBlocks } from './articleBody';
import { getNote, loadLichenLibrary, readWiki } from './lichen';
import { lichenBlocks, noteSlug, wikilink, type NotePlace } from './lichenMarkdown';

const WIKI = 'at://did:plc:a/wiki.lichen.wiki/lichens';
const place: NotePlace = { wikiUri: WIKI, owner: 'alice.test', wikiSlug: 'lichens', slug: 'home', title: 'Home' };
const HERE = 'https://lichen.wiki/@alice.test/lichens';
const html = (md: string) => {
  const div = document.createElement('div');
  div.appendChild(renderBlocks(lichenBlocks(md, place)));
  return div.innerHTML.replace(/ target="_blank" rel="noreferrer"/g, '');
};

describe('noteSlug', () => {
  it('names notes as Lichen does, in any script', () => {
    expect(noteSlug('Getting here and getting around')).toBe('getting-here-and-getting-around');
    expect(noteSlug("Dos and don'ts")).toBe('dos-and-don-ts');
    expect(noteSlug('Sǎrat Alliance')).toBe('sarat-alliance');
    expect(noteSlug('日本語 ノート#1')).toBe('日本語-ノート1');
  });
});

describe('wikilink', () => {
  it('goes to a note here, a section, or someone else’s wiki', () => {
    expect(wikilink('Tree bark', place)).toEqual({ href: `${HERE}/tree-bark`, label: 'Tree bark' });
    expect(wikilink('Tree bark#On oaks|oaks', place)).toEqual({ href: `${HERE}/tree-bark#on-oaks`, label: 'oaks' });
    expect(wikilink('#Habitat', place)).toEqual({ href: `${HERE}/home#habitat`, label: 'Habitat' });
    expect(wikilink('Bark#^one', place)?.href).toBe(`${HERE}/bark#%5Eone`);
    expect(wikilink('@bob.test/moss/On Rocks', place)?.href).toBe('https://lichen.wiki/@bob.test/moss/on-rocks');
    expect(wikilink('@bob.test/moss', place)).toEqual({ href: 'https://lichen.wiki/@bob.test/moss', label: '@bob.test/moss' });
    expect(wikilink('at://did:plc:b/app.bsky.feed.post/1', place)?.href).toBe('https://bsky.app/profile/did:plc:b/post/1');
    expect(wikilink('a/b', place)).toBeNull();
    expect(wikilink(' ', place)).toBeNull();
  });
});

describe('lichenBlocks', () => {
  it('leaves out properties, comments, block ids and a repeated title', () => {
    expect(html('---\ntags: [a]\n---\n\n# home\n\nOne %%hidden%%two ^id\n\n%%\nall of\n\nthis\n%%\n\nEnd')).toBe('<p>One two</p><p>End</p>');
    expect(html('One\n\n---\n\nTwo')).toBe('<p>One</p><hr><p>Two</p>');
  });
  it('reads wikilinks and highlights, in tables and around other marks, and not in code', () => {
    expect(html('==a **b**== [[Bark]] `[[x]] ==y== %%z%%`')).toBe(`<p><mark>a </mark><mark><strong>b</strong></mark> <a href="${HERE}/bark">Bark</a> <code>[[x]] ==y== %%z%%</code></p>`);
    expect(html('| A |\n|---|\n| [[Bark\\|the bark]] |')).toContain(`<td><a href="${HERE}/bark">the bark</a></td>`);
    expect(html('![[Bark]] and ![[cover.png|300]]')).toBe(`<p><a href="${HERE}/bark">Bark</a> and cover.png</p>`);
  });
  it('draws callouts with their title and what’s in them, nested too', () => {
    expect(html('> [!tip]- Where to [[look]]\n> Old walls.\n>\n> - bark')).toBe(`<aside class="callout"><p><strong>Where to </strong><a href="${HERE}/look"><strong>look</strong></a></p><p>Old walls.</p><ul><li>bark</li></ul></aside>`);
    expect(html('> [!warning]\n> a\n> > [!note]\n> > b')).toBe('<aside class="callout"><p><strong>Warning</strong></p><p>a</p><aside class="callout"><p><strong>Note</strong></p><p>b</p></aside></aside>');
    expect(html('> plain')).toBe('<blockquote><p>plain</p></blockquote>');
  });
  it('shows math as its source and leaves prices alone', () => {
    expect(html('Is $a_b_c$ so?\n$$\nx_1\n$$\nYes')).toBe('<p>Is <code>a_b_c</code> so?</p><pre class="math">x_1</pre><p>Yes</p>');
    expect(html('From $5 to $10')).toBe('<p>From $5 to $10</p>');
  });
  it('keeps footnotes', () => {
    expect(html('Slow.[^1]\n\n[^1]: A *source*.\n[^b]: Other')).toBe('<p>Slow.[1]</p><p>[1] A <em>source</em>.</p><p>[b] Other</p>');
  });
  it('loads images kept on Lichen or Bluesky, and links to others', () => {
    const src = 'https://lichen.wiki/xrpc/wiki.lichen.getBlob?wiki=at%3A%2F%2Fdid%3Aplc%3Aa%2Fwiki.lichen.wiki%2Flichens&amp;did=did%3Aplc%3Ab&amp;cid=bafy';
    const out = html('Look:\n![Bark|300](/blob/did:plc:b/bafy) ![](https://cdn.bsky.app/img/x@jpeg)\nafter');
    expect(out).toContain(`src="${src}" alt="Bark"`);
    expect(out).toContain('src="https://cdn.bsky.app/img/x@jpeg"');
    expect(out).toMatch(/^<p>Look:\s*<\/p><figure>.*<\/figure><figure>.*<\/figure><p>\s*after<\/p>$/);
    expect(html('![Far](https://other.test/x.png)')).toContain('<strong>Image: Far</strong>');
    expect(html('![Far](https://other.test/x.png)')).not.toContain('<img');
    expect(html('![](https://youtu.be/abc)')).toBe('<p><a href="https://youtu.be/abc">Video</a></p>');
  });
  it('points links written from the note at Lichen, and Reams mentions at the person', () => {
    expect(html('[a](./Other%20Note.md#Top) [b](/privacy) [c](https://x.test/) [Al](at://did:plc:b) [bad](javascript:alert(1))')).toBe(
      `<p><a href="${HERE}/other-note#top">a</a> <a href="https://lichen.wiki/privacy">b</a> <a href="https://x.test/">c</a> <a href="https://bsky.app/profile/did:plc:b">Al</a> bad</p>`,
    );
  });
  it('knows a callout by its other names, and the note’s link definitions in it', () => {
    expect(html('> [!tldr]\n> see [a][1]\n\n[1]: https://x.test/')).toBe('<aside class="callout"><p><strong>Abstract</strong></p><p>see <a href="https://x.test/">a</a></p></aside>');
  });
  it('shows what looks like HTML as typed', () => {
    expect(html('Use List<T> here\n\n<b>**x**</b>')).toBe('<p>Use List&lt;T&gt; here</p><p>&lt;b&gt;<strong>x</strong>&lt;/b&gt;</p>');
  });
  it('keeps images inside links, emphasis and tables, and several on a line', () => {
    expect(html('[![](/blob/did:plc:b/bafy)](https://x.test/)')).toMatch(/^<p><a href="https:\/\/x.test\/">Link<\/a><\/p><figure>.*<\/figure>$/);
    expect(html('**![Bark](/blob/did:plc:b/bafy)**')).toMatch(/^<figure>.*alt="Bark".*<\/figure>$/);
    expect(html('| A |\n|---|\n| ![](/blob/did:plc:b/bafy) |')).toMatch(/<td><a href="https:\/\/lichen.wiki\/xrpc[^"]*">Image<\/a><\/td>/);
    expect(html('![A](https://o.test/x.png) ![](https://o.test/y.png)')).toBe('<p><a href="https://o.test/x.png">Image: A</a> <a href="https://o.test/y.png">Image</a></p>');
  });
  it('draws pictures written into the text, however long, but not SVG', () => {
    const png = `data:image/png;base64,${'A'.repeat(300_000)}`;
    const out = html(`![Shot](${png})\n\nAfter`);
    expect(out).toContain(`src="${png}"`);
    expect(out).toContain('<p>After</p>');
    expect(html('![x](data:image/svg+xml;base64,AAAA)')).not.toContain('src=');
  });
  it('reads the rest of a note with a broken link in it', () => {
    expect(html('# A\n\n[x](\\\\\\\\[a) [s](at:space/x)')).toMatch(/^<h\d>A<\/h\d><p>/);
    expect(html('[s](at:space/x)')).toBe('<p>s</p>');
  });
  it('isn’t stalled by a hostile note', () => {
    const at = performance.now();
    for (const mark of ['[[', '==a ', '%%\n', '$a ', '[^', '$$\n', '> [!a]\n> ', '![[x ', 'a\n\n', '$$a$$b\n', '%%a%%b\n', '\n$$ x', 'a\n# h\n', '**![](picture:0)'])
      lichenBlocks(mark.repeat(Math.ceil(50_000 / mark.length)), place);
    expect(performance.now() - at).toBeLessThan(10_000);
  }, 60_000);

  it('keeps a web address whole wherever a long line is cut', () => {
    for (let n = 250; n < 320; n++) expect(html(`${'a'.repeat(n - 200)} ${'b'.repeat(200)} https://example.com/page ${'c '.repeat(600)}`)).toContain('href="https://example.com/page"');
  });
  it('reads marks far into a long line', () => {
    const far = 'word '.repeat(700);
    const [p] = lichenBlocks(`${far}==here== ${far}[[There]]`, place);
    const spans = p.t === 'p' ? p.spans : [];
    expect(spans.find((s) => s.text === 'here')).toMatchObject({ mark: true });
    expect(spans.find((s) => s.text === 'There')?.href).toContain('/there');
    expect(spans.map((s) => s.text).join('')).toBe(`${far}here ${far}There`);
  });
});

describe('reading from Lichen', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
  const wiki = (over = {}) => ({ uri: WIKI, did: 'did:plc:a', ownerHandle: 'alice.test', slug: 'lichens', name: 'Lichens', noteCount: 3, ...over });
  const note = (slug: string, title = slug) => ({ uri: `at://did:plc:b/wiki.lichen.note/${slug}`, slug, title, latestRevisionUri: `r-${slug}` });
  function serve(on: (method: string, q: URLSearchParams) => Response) {
    const fetch = vi.fn(async (input: string) => {
      const u = new URL(input);
      return on(u.pathname.split('.').pop()!, u.searchParams);
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  it('lists a wiki a page at a time, front page first, without its menu note', async () => {
    serve((m, q) => (m === 'getWiki' ? answer(wiki({ homeSlug: 'start' })) : q.get('cursor') ? answer({ notes: [note('start', 'Start'), note('_sidebar')] }) : answer({ notes: [note('z', 'Zed'), note('b', 'Bark')], cursor: 'c' })));
    const { notes, partial } = await readWiki(WIKI);
    expect(notes.map((n) => n.title)).toEqual(['Start', 'Bark', 'Zed']);
    expect(notes[1].url).toBe(`${HERE}/b`);
    expect(partial).toBe(false);
  });
  it('gives the front page the wiki’s own address', async () => {
    serve((m) => answer(m === 'getWiki' ? wiki() : { ...note('start', 'Start'), wiki: WIKI, content: '' }));
    expect((await getNote('at://did:plc:b/wiki.lichen.note/start')).url).toBe(HERE);
  });
  it('says a private wiki’s note isn’t there', async () => {
    serve(() => answer({ error: 'NotFound', message: 'Note not found' }, 400));
    await expect(getNote('at://did:plc:b/wiki.lichen.note/x')).rejects.toThrow('its wiki is private');
  });
  it('lists your own wikis before the ones you write in', async () => {
    serve(() => answer({ wikis: [wiki({ name: 'A', role: 'contributor' }), wiki({ name: 'B', role: 'owner' })] }));
    expect((await loadLichenLibrary('did:plc:a')).map((w) => [w.name, w.yours])).toEqual([['B', true], ['A', false]]);
  });
  // These two last: they leave Lichen's calls waiting on a clock that has moved on.
  it('gives a note as an article of its wiki, waiting when told to', async () => {
    vi.useFakeTimers();
    let first = true;
    serve((m) => {
      if (m === 'getWiki') return answer(wiki());
      if (first) return (first = false), answer({}, 429, { 'retry-after': '3' });
      return answer({ ...note('bark', 'Bark'), wiki: WIKI, content: 'Two words', updatedAt: '2026-12-01T00:00:00Z' });
    });
    const got = getNote('at://did:plc:b/wiki.lichen.note/bark');
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    expect(await got).toMatchObject({ title: 'Bark', url: `${HERE}/bark`, site: 'Lichens', words: 2, wiki: { uri: WIKI, revision: 'r-bark' } });
  });
  it('gets through more notes than Lichen allows a minute', async () => {
    vi.useFakeTimers();
    let left = 120;
    const minute = setInterval(() => (left = 120), 60_000);
    const fetch = serve((m, q) => {
      if (left-- <= 0) return answer({}, 429, { 'retry-after': '60' });
      return answer(m === 'getWiki' ? wiki() : { ...note(q.get('uri')!.split('/').pop()!), wiki: `${WIKI}-big`, content: 'x' });
    });
    const all = Promise.all(Array.from({ length: 500 }, (_, i) => getNote(`at://did:plc:b/wiki.lichen.note/${i}`)));
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    clearInterval(minute);
    vi.useRealTimers();
    expect(await all).toHaveLength(500);
    expect(fetch.mock.calls.length).toBeLessThan(560);
  });
});
