import { describe, it, expect } from 'vitest';
import {
  MIN_SAVES,
  readDismissState,
  siteCandidates,
  writeDismissState,
} from './saveSiteSuggestions';
import type { SavedItem, Subscription } from '$lib/types';

function save(url: string, savedAt: string, fields: Partial<SavedItem> = {}): SavedItem {
  return {
    rkey: url,
    uri: `at://did:plc:me/app.skyreader.feed.saved/${encodeURIComponent(url)}`,
    url,
    title: null,
    author: null,
    description: null,
    content: null,
    contentType: 'article',
    domain: null,
    image: null,
    wordCount: null,
    publishedAt: null,
    savedAt,
    source: 'url',
    ...fields,
  };
}

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

const three = (host: string, day = 1) =>
  [1, 2, 3].map((i) => save(`https://${host}/post-${i}`, `2026-11-0${day + i}T00:00:00Z`));

describe('siteCandidates', () => {
  it('offers a site saved from three times, with its newest page to look at', () => {
    const [c] = siteCandidates(three('www.essays.example'), [], new Set());
    expect(c).toMatchObject({
      key: 'essays.example',
      domain: 'essays.example',
      count: 3,
      sampleUrl: 'https://www.essays.example/post-3',
    });
  });

  it('needs MIN_SAVES saves', () => {
    expect(siteCandidates(three('a.example').slice(0, MIN_SAVES - 1), [], new Set())).toEqual([]);
  });

  it('puts the most saved first, then the most recent', () => {
    const saves = [
      ...three('old.example', 1),
      ...three('new.example', 5),
      save('https://more.example/1', '2026-10-01T00:00:00Z'),
      ...three('more.example', 1),
    ];
    expect(siteCandidates(saves, [], new Set()).map((c) => c.key)).toEqual([
      'more.example',
      'new.example',
      'old.example',
    ]);
  });

  it('leaves out sites followed, dismissed, or shared by everyone', () => {
    const subs = [{ id: 1, rkey: 'a', title: 'F', siteUrl: 'https://followed.example' }];
    const saves = [
      ...three('followed.example'),
      ...three('dismissed.example'),
      ...[1, 2, 3].map((i) => save(`https://www.youtube.com/watch?v=${i}`, '2026-11-01T00:00:00Z')),
    ];
    expect(siteCandidates(saves, subs as Subscription[], new Set(['dismissed.example']))).toEqual(
      []
    );
  });

  it('names a writer on a platform by their path, and skips newsletter tracking links', () => {
    const saves = [
      ...[1, 2, 3].map((i) => save(`https://substack.com/@ada/p-${i}`, '2026-11-01T00:00:00Z')),
      ...[1, 2, 3].map((i) =>
        save(`https://link.mail.beehiiv.com/ss/c/u00${i}/x`, '2026-11-01T00:00:00Z')
      ),
      ...[1, 2, 3].map((i) =>
        save(`https://substack.com/redirect/2/token-${i}`, '2026-11-01T00:00:00Z')
      ),
    ];
    expect(siteCandidates(saves, [], new Set())).toEqual([
      expect.objectContaining({ key: 'substack.com/@ada', domain: 'substack.com/@ada', count: 3 }),
    ]);
  });

  it('counts Substack share links toward the publication, and looks at the publication', () => {
    const saves = [1, 2, 3].map((i) =>
      save(`https://open.substack.com/pub/ada/p/post-${i}?r=x`, `2026-11-0${i}T00:00:00Z`)
    );
    expect(siteCandidates(saves, [], new Set())).toEqual([
      expect.objectContaining({ key: 'ada.substack.com', sampleUrl: 'https://ada.substack.com/' }),
    ]);
  });

  it("doesn't count uploads, PDFs, books or URL-less saves", () => {
    const saves = [
      save('https://docs.example/a.pdf', '2026-11-01T00:00:00Z', { contentType: 'pdf' }),
      save('https://docs.example/b', '2026-11-01T00:00:00Z', { contentType: 'book' }),
      save('https://docs.example/c', '2026-11-01T00:00:00Z', { source: 'upload' }),
      save('', '2026-11-01T00:00:00Z'),
    ];
    expect(siteCandidates(saves, [], new Set(), 1)).toEqual([]);
  });
});

describe('dismiss state', () => {
  it('round-trips, and reads junk as nothing dismissed', () => {
    const storage = memoryStorage();
    expect(readDismissState('did:plc:me', storage)).toEqual({ dismissed: [], snoozedUntil: 0 });
    writeDismissState('did:plc:me', { dismissed: ['a.example'], snoozedUntil: 5 }, storage);
    expect(readDismissState('did:plc:me', storage)).toEqual({
      dismissed: ['a.example'],
      snoozedUntil: 5,
    });
    // Another account on the device has its own.
    expect(readDismissState('did:plc:other', storage)).toEqual({ dismissed: [], snoozedUntil: 0 });
    storage.setItem(
      'skyreader-site-suggestions:v1:did:plc:me',
      '{"dismissed": [1, "b"], "snoozedUntil": "x"}'
    );
    expect(readDismissState('did:plc:me', storage)).toEqual({ dismissed: ['b'], snoozedUntil: 0 });
    expect(readDismissState('did:plc:me', null)).toEqual({ dismissed: [], snoozedUntil: 0 });
  });
});
