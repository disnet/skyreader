import { describe, it, expect } from 'vitest';
import {
  isClickTrackingUrl,
  realTitle,
  saveDescription,
  saveDomain,
  unwrapLink,
  withoutTrackingParams,
} from '../src/utils/saved-cleanup';

const strip = (url: string) => withoutTrackingParams(new URL(url)).href;

describe('withoutTrackingParams', () => {
  it('drops tracking and keeps the rest of the query as written', () => {
    expect(strip('https://a.com/p?utm_source=x&q=a%20b&UTM_Medium=y&mc_eid=1')).toBe(
      'https://a.com/p?q=a%20b'
    );
    expect(strip('https://a.com/p?utm_source=x#frag')).toBe('https://a.com/p#frag');
    expect(strip('https://a.com/p?flag&ref=home')).toBe('https://a.com/p?flag&ref=home');
    expect(strip('https://a.com/p?&utm_source=x')).toBe('https://a.com/p');
    expect(strip('https://a.com/p?a=1&&utm_source=x')).toBe('https://a.com/p?a=1');
    expect(strip('https://a.com/p?utm_source=x;id=5')).toBe('https://a.com/p?utm_source=x;id=5');
    expect(strip('https://a.com/p?view_token=abc&utm_medium=gift-link')).toBe(
      'https://a.com/p?view_token=abc'
    );
  });
});

describe('isClickTrackingUrl', () => {
  it('knows newsletter click links from article links', () => {
    expect(isClickTrackingUrl('https://link.mail.beehiiv.com/ss/c/u001.abc/4s4/x')).toBe(true);
    expect(isClickTrackingUrl('https://elink835.www.garbageday.email/ss/c/u001.x')).toBe(true);
    expect(isClickTrackingUrl('https://substack.com/redirect/2/eyJ1')).toBe(true);
    expect(isClickTrackingUrl('https://x.us1.list-manage.com/track/click?u=1')).toBe(true);
    expect(isClickTrackingUrl('https://example.substack.com/p/post')).toBe(false);
    expect(isClickTrackingUrl('https://example.com/ss/cats')).toBe(false);
    expect(isClickTrackingUrl('not a url')).toBe(false);
  });

  it('knows shorteners, app links and senders’ own tracking hosts', () => {
    expect(isClickTrackingUrl('https://bit.ly/3abc')).toBe(true);
    expect(isClickTrackingUrl('https://t.co/xyz')).toBe(true);
    expect(isClickTrackingUrl('https://open.substack.com/pub/name/p/post')).toBe(true);
    expect(isClickTrackingUrl('https://substack.com/app-link/post?publication_id=1')).toBe(true);
    expect(isClickTrackingUrl('https://click.example.com/abc')).toBe(true);
    expect(isClickTrackingUrl('https://email.mg1.substack.com/c/abc')).toBe(true);
    expect(isClickTrackingUrl('https://r20.rs6.net/tn.jsp?f=1')).toBe(true);
    expect(isClickTrackingUrl('https://x.createsend1.com/t/y')).toBe(true);
    // Real sites with plain first labels.
    expect(isClickTrackingUrl('https://link.springer.com/article/10.1/x')).toBe(false);
    expect(isClickTrackingUrl('https://email.co.uk/story')).toBe(false);
    expect(isClickTrackingUrl('https://substack.com/@writer')).toBe(false);
    expect(isClickTrackingUrl('https://link.example.co.uk/story')).toBe(false);
    expect(isClickTrackingUrl('https://url.spec.whatwg.org/')).toBe(false);
    expect(isClickTrackingUrl('https://track.github.io/post')).toBe(false);
    expect(isClickTrackingUrl('https://tracking.substack.com/p/x')).toBe(false);
    expect(isClickTrackingUrl('https://mailchi.mp/example/issue-12')).toBe(false);
    expect(isClickTrackingUrl('https://example.us1.list-manage.com/subscribe?u=1')).toBe(false);
  });
});

describe('unwrapLink', () => {
  const target = 'https://example.com/a?b=1';
  it('takes off mail client and exit-link wrappers', () => {
    expect(unwrapLink(`https://www.google.com/url?q=${encodeURIComponent(target)}`)).toBe(target);
    expect(
      unwrapLink(
        `https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(target)}`
      )
    ).toBe(target);
    expect(unwrapLink(`https://l.facebook.com/l.php?u=${encodeURIComponent(target)}`)).toBe(target);
    expect(unwrapLink(`https://www.google.co.uk/url?q=${encodeURIComponent(target)}`)).toBe(target);
    // Wrapped twice.
    const inner = `https://www.google.com/url?q=${encodeURIComponent(target)}`;
    expect(
      unwrapLink(`https://x.safelinks.protection.outlook.com/?url=${encodeURIComponent(inner)}`)
    ).toBe(target);
  });

  it('leaves anything else as it came', () => {
    expect(unwrapLink(target)).toBe(target);
    expect(unwrapLink('https://www.google.com/search?q=x')).toBe(
      'https://www.google.com/search?q=x'
    );
    expect(unwrapLink('https://www.google.com/url?q=javascript:alert(1)')).toBe(
      'https://www.google.com/url?q=javascript:alert(1)'
    );
  });
});

describe('realTitle and saveDescription', () => {
  it('drops placeholder titles', () => {
    expect(realTitle(' Unnamed Document ')).toBeNull();
    expect(realTitle('Untitled')).toBeNull();
    expect(realTitle('Attention Is All You Need')).toBe('Attention Is All You Need');
  });

  it('keeps a body-less save’s description as it came', () => {
    const html = '<p>The <em>whole</em> post.</p>';
    expect(saveDescription(html, false)).toBe(html);
    expect(saveDescription(html, true)).toBe('The whole post.');
    expect(saveDescription('x < y', true)).toBe('x < y');
    expect(saveDescription('<p> </p>', true)).toBeNull();
  });
});

describe('saveDomain', () => {
  it("keeps the extractor's domain unless it's missing or a DOI resolver", () => {
    expect(saveDomain('https://academic.oup.com/p', 'dx.doi.org')).toBe('academic.oup.com');
    expect(saveDomain('https://www.todayintabs.com/p/x', null)).toBe('todayintabs.com');
    expect(saveDomain('https://feedproxy.google.com/~r/x', 'example.com')).toBe('example.com');
    expect(saveDomain('https://link.mail.beehiiv.com/ss/c/u001.x', null)).toBeNull();
    expect(saveDomain('', 'newsletter.example')).toBe('newsletter.example');
  });
});
