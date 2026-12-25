// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { readerFragment } from './readerHtml';

function render(html: string): string {
  const div = document.createElement('div');
  div.appendChild(readerFragment(html));
  return div.innerHTML;
}

describe('readerFragment', () => {
  it('keeps text and simple structure', () => {
    expect(render('<article><h2>Hi</h2><p>One <em>two</em></p><ul><li>a</li></ul></article>')).toBe(
      '<h2>Hi</h2><p>One <em>two</em></p><ul><li>a</li></ul>',
    );
  });

  it('drops scripts, images, embeds and handlers', () => {
    const out = render(
      '<p onclick="x()" style="color:red">ok</p><script>alert(1)</script><img src="https://t.example/p.gif" onerror="x()"><object data="x.swf"></object><svg><a href="javascript:x()">s</a></svg>',
    );
    expect(out).toBe('<p>ok</p>');
  });

  it('keeps only http(s) links, opening in a new tab', () => {
    expect(render('<a href="https://example.com/a">a</a><a href="javascript:alert(1)">b</a><a href="/rel">c</a>')).toBe(
      '<a href="https://example.com/a" target="_blank" rel="noreferrer noopener">a</a><a>b</a><a>c</a>',
    );
  });

  it('escapes text rather than parsing it twice', () => {
    expect(render('<p>&lt;img src=x onerror=alert(1)&gt;</p>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  });

  it('makes a paragraph of a wrapper with text of its own, and unwraps the rest', () => {
    expect(render('<div><div>Name</div><div>Title <b>here</b></div><section><p>Text</p></section></div>')).toBe(
      '<p>Name</p><p>Title <b>here</b></p><p>Text</p>',
    );
    expect(render('<ul><li><div>a</div></li></ul>')).toBe('<ul><li>a</li></ul>');
  });
});
