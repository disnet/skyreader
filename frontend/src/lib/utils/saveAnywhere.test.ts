import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/constants/docs', () => ({
  docsUrl: (page: string) =>
    page === 'siteBlocksSaving'
      ? 'https://docs.skyreader.app/guide/saving-and-highlights/#when-a-site-wont-let-skyreader-read-it'
      : 'https://docs.skyreader.app/',
}));
import {
  CHROME_EXTENSION_URL,
  FIREFOX_EXTENSION_URL,
  SAVE_ANYWHERE_LABEL,
  SAVE_ANYWHERE_SETTINGS_URL,
  saveAnywhereHint,
  saveAnywhereLabel,
  saveAnywhereUrl,
  extensionCanHelp,
  firstSaveTip,
  failedSaveBody,
  failedSaveLine,
  hasReadableContent,
  isFailedSaveBody,
  linkTitle,
  saveAnywhereOffer,
} from './saveAnywhere';

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';
const FIREFOX_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0';

describe('saveAnywhereOffer', () => {
  const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15';

  it("offers the browser's own extension", () => {
    expect(saveAnywhereOffer(CHROME_USER_AGENT)).toMatchObject({
      way: 'extension',
      action: 'Add to Chrome',
    });
    expect(saveAnywhereOffer(FIREFOX_USER_AGENT).action).toBe('Add to Firefox');
  });

  it('offers the bookmarks-bar button elsewhere on a computer, and the share menu on an iPad', () => {
    expect(saveAnywhereOffer(SAFARI).way).toBe('bookmark');
    expect(saveAnywhereOffer(SAFARI, 5).way).toBe('share');
  });

  it('offers the share menu on a phone, whatever its browser', () => {
    expect(saveAnywhereOffer('Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari')).toEqual(
      {
        way: 'share',
        action: 'Set it up',
        href: '/settings/save-anywhere',
      }
    );
  });
});

describe('saveAnywhereUrl', () => {
  it('routes desktop Chrome to the Chrome Web Store', () => {
    expect(saveAnywhereUrl(CHROME_USER_AGENT)).toBe(CHROME_EXTENSION_URL);
  });

  it('routes desktop Firefox to Firefox Add-ons', () => {
    expect(saveAnywhereUrl(FIREFOX_USER_AGENT)).toBe(FIREFOX_EXTENSION_URL);
  });

  it.each([
    'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/140.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
  ])('routes mobile browsers to the iOS/Android instructions', (userAgent) => {
    expect(saveAnywhereUrl(userAgent)).toBe(SAVE_ANYWHERE_SETTINGS_URL);
  });

  it.each([
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  ])('routes other desktop browsers to the settings instructions', (userAgent) => {
    expect(saveAnywhereUrl(userAgent)).toBe(SAVE_ANYWHERE_SETTINGS_URL);
  });
});

describe('saveAnywhereLabel', () => {
  it('names the Chrome extension action', () => {
    expect(saveAnywhereLabel(CHROME_USER_AGENT)).toBe('Install Chrome extension');
  });

  it('names the Firefox extension action', () => {
    expect(saveAnywhereLabel(FIREFOX_USER_AGENT)).toBe('Install Firefox extension');
  });

  it('keeps the general label when the action opens setup instructions', () => {
    expect(
      saveAnywhereLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
      )
    ).toBe(SAVE_ANYWHERE_LABEL);
  });
});

describe('saveAnywhereHint', () => {
  it.each([CHROME_USER_AGENT, FIREFOX_USER_AGENT])(
    'promises the extension only where there is one to install',
    (userAgent) => {
      expect(saveAnywhereHint(userAgent)).toContain('extension');
    }
  );

  // Phones can't install the extension, but it's still the way to the full
  // text, so the hint names both and says they run on a computer.
  it.each([
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36',
  ])('still points phones at the extensions', (userAgent) => {
    expect(saveAnywhereUrl(userAgent)).toBe(SAVE_ANYWHERE_SETTINGS_URL);
    const hint = saveAnywhereHint(userAgent);
    expect(hint).toContain('Chrome or Firefox extension');
    expect(hint).toContain('computer');
  });

  // Desktop browsers with no listing of ours are sent to the instructions, and
  // the sentence must not promise an extension they can install.
  it('drops the extension promise on desktop browsers without a listing', () => {
    const edge =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';
    expect(saveAnywhereUrl(edge)).toBe(SAVE_ANYWHERE_SETTINGS_URL);
    expect(saveAnywhereHint(edge)).not.toContain('extension');
  });
});

describe('failedSaveBody', () => {
  it('links the page, both extensions and the docs, escaping the URL', () => {
    const body = failedSaveBody('https://www.example.com/a?b=1&c="2"', 'blocked');
    expect(body).toContain('blocks automated readers');
    expect(body).toContain('href="https://www.example.com/a?b=1&amp;c=&quot;2&quot;"');
    expect(body).toContain('Read it on example.com');
    expect(body).toContain(`href="${CHROME_EXTENSION_URL}"`);
    expect(body).toContain(`href="${FIREFOX_EXTENSION_URL}"`);
    expect(body).toContain('#when-a-site-wont-let-skyreader-read-it');
  });

  it('does not blame a bot filter for a generic failure', () => {
    expect(failedSaveBody('https://example.com/a', 'failed')).not.toContain('automated');
  });

  // The extension sends a PDF tab through the same server extraction, so
  // pointing a reader at it would be a dead end.
  it('does not offer the extension for a PDF it could not read', () => {
    const body = failedSaveBody('https://example.com/paper.pdf', 'pdf');
    expect(body).toContain('this PDF');
    expect(body).toContain('href="https://example.com/paper.pdf"');
    expect(body).not.toContain('extension');
    expect(isFailedSaveBody(body)).toBe(true);
  });
});

describe('a PDF left unread for the plan', () => {
  it('says why and points at becoming a Supporter, not the extension', () => {
    const body = failedSaveBody('https://example.com/paper.pdf', 'pdfUpgrade');
    expect(body).toContain('Supporter feature');
    expect(body).toContain('href="/supporter"');
    expect(body).not.toContain('extension');
    expect(isFailedSaveBody(body)).toBe(true);
    expect(extensionCanHelp('pdfUpgrade')).toBe(false);
    expect(failedSaveLine('pdfUpgrade')).toContain('Supporter');
  });
});

describe('an EPUB left unread', () => {
  it('names the EPUB, and offers the plan rather than the extension', () => {
    const unread = failedSaveBody('https://example.com/book.epub', 'epub');
    expect(unread).toContain('this EPUB');
    expect(unread).not.toContain('extension');
    expect(extensionCanHelp('epub')).toBe(false);
    expect(failedSaveLine('epub')).toBe("Saved the link only. Skyreader couldn't read this EPUB.");

    const upsell = failedSaveBody('https://example.com/book.epub', 'epubUpgrade');
    expect(upsell).toContain('Reading EPUBs in Skyreader is a Supporter feature.');
    expect(upsell).toContain('highlight EPUBs here');
    expect(failedSaveLine('epubUpgrade')).toContain('Reading EPUBs is a Supporter feature');
  });
});

describe('isFailedSaveBody', () => {
  it('recognizes the note and nothing else', () => {
    expect(isFailedSaveBody(failedSaveBody('https://example.com/a', 'blocked'))).toBe(true);
    expect(isFailedSaveBody(failedSaveBody('https://example.com/a', 'failed'))).toBe(true);
    expect(isFailedSaveBody('<p>Skyreader couldn&#039;t fetch this article.</p>')).toBe(false);
    expect(isFailedSaveBody(null)).toBe(false);
  });
});

describe('hasReadableContent', () => {
  it('finds nothing to read in an empty extraction', () => {
    expect(hasReadableContent(null)).toBe(false);
    expect(hasReadableContent('')).toBe(false);
    expect(hasReadableContent('<body></body>')).toBe(false);
    expect(hasReadableContent('<div> &nbsp; </div><script>render()</script>')).toBe(false);
  });

  it('counts text, or media standing in for it', () => {
    expect(hasReadableContent('<p>Words.</p>')).toBe(true);
    expect(hasReadableContent('<p><img src="a.png"></p>')).toBe(true);
  });
});

describe("failedSaveBody 'empty'", () => {
  it('says the text was not found, and offers the extension', () => {
    const body = failedSaveBody('https://attie.ai/@a/pages/x', 'empty');
    expect(body).toContain("couldn't find the article text");
    expect(body).toContain('Save this page');
    expect(isFailedSaveBody(body)).toBe(true);
  });
});

describe('linkTitle', () => {
  it('drops the scheme, www, query and fragment', () => {
    expect(linkTitle('https://www.example.com/2026/10/a-piece/?utm_source=x#top')).toBe(
      'example.com/2026/10/a-piece'
    );
  });

  it('is just the host for a site root', () => {
    expect(linkTitle('https://example.com/')).toBe('example.com');
  });

  it('decodes escapes and cuts a long path to a line', () => {
    expect(linkTitle('https://example.com/caf%C3%A9')).toBe('example.com/café');
    const long = linkTitle(`https://example.com/${'a'.repeat(200)}`);
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('firstSaveTip', () => {
  it('offers the extension on a desktop browser that has one', () => {
    expect(firstSaveTip(CHROME_USER_AGENT)).toEqual({
      message: 'Saved. Next time, save straight from the page.',
      label: 'Get the Chrome extension',
      href: CHROME_EXTENSION_URL,
    });
    expect(firstSaveTip(FIREFOX_USER_AGENT).label).toBe('Get the Firefox extension');
  });

  it('offers the share menu on a phone, and the list anywhere else', () => {
    const phone = firstSaveTip(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
    );
    expect(phone.message).toContain('share menu');
    expect(phone.href).toBe(SAVE_ANYWHERE_SETTINGS_URL);
    const safari = firstSaveTip(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'
    );
    expect(safari).toMatchObject({ label: 'See how', href: SAVE_ANYWHERE_SETTINGS_URL });
  });
});
