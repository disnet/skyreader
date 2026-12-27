import { describe, expect, it } from 'vitest';
import {
  groupSites,
  hiddenBy,
  postAge,
  sharedOpening,
  sitesByName,
  titleRule,
  visiblePosts,
  type Site,
  type SitePost,
} from './sites';

const NOW = new Date(2026, 11, 27, 11, 0).getTime();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function post(id: string, over: Partial<SitePost> = {}): SitePost {
  return {
    id,
    url: `https://example.com/${id}`,
    title: id,
    author: null,
    excerpt: '',
    image: null,
    publishedAt: NOW - HOUR,
    words: null,
    read: false,
    hidden: false,
    warning: null,
    ...over,
  };
}

function site(title: string, over: Partial<Site> = {}): Site {
  return {
    rkey: title,
    kind: 'feed',
    title,
    siteUrl: null,
    icon: null,
    folder: null,
    room: 2,
    rules: [],
    posts: [post(`${title} post`)],
    ...over,
  };
}

describe('what a site hides', () => {
  it('goes by words in the title, whatever their case', () => {
    const s = site('a', { rules: [{ title: 'open thread' }] });
    expect(hiddenBy(s, post('1', { title: 'Weekend Open Thread' }))).toEqual({
      title: 'open thread',
    });
    expect(hiddenBy(s, post('2', { title: 'Threads, opened' }))).toBeNull();
  });

  it('goes by length, but never hides one whose length is unknown', () => {
    const s = site('a', { rules: [{ under: 300 }] });
    expect(hiddenBy(s, post('1', { words: 299 }))).not.toBeNull();
    expect(hiddenBy(s, post('2', { words: 300 }))).toBeNull();
    expect(hiddenBy(s, post('3'))).toBeNull();
  });

  it('says a post hidden by hand was, even when a rule would hide it too', () => {
    const s = site('a', { rules: [{ title: 'x' }] });
    expect(hiddenBy(s, post('1', { title: 'x', hidden: true }))).toBe('hand');
  });

  it('makes no rule of blanks', () => {
    expect(titleRule('   ')).toBeNull();
    expect(titleRule(' links ')).toEqual({ title: 'links' });
  });
});

describe('sharedOpening', () => {
  const thread = post('1', { title: 'Open thread: May' });

  it('is how several titles start', () => {
    const s = site('a', { posts: [thread, post('2', { title: 'Open thread: April' })] });
    expect(sharedOpening(s, thread)).toBe('Open thread:');
  });

  it('is nothing when no other starts that way', () => {
    expect(sharedOpening(site('a', { posts: [thread, post('2')] }), thread)).toBeNull();
  });

  it('is nothing when the rule would hide one that has the words further on', () => {
    const s = site('a', {
      posts: [
        thread,
        post('2', { title: 'Open thread: April' }),
        post('3', { title: 'The last open thread: a eulogy' }),
      ],
    });
    expect(sharedOpening(s, thread)).toBeNull();
  });
});

describe('groupSites', () => {
  const fresh = site('fresh', { posts: [post('f', { publishedAt: NOW - HOUR })] });
  const week = site('week', { posts: [post('w', { publishedAt: NOW - 3 * DAY })] });
  const old = site('old', { posts: [post('o', { publishedAt: NOW - 40 * DAY })] });
  const titles = (marker: number | null, sites = [old, week, fresh]) =>
    groupSites(sites, marker, NOW).map((g) => [g.title, ...g.sites.map((s) => s.title)]);

  it('divides them by when the last visit was', () => {
    // 10 last night.
    expect(titles(NOW - 13 * HOUR)).toEqual([
      ['Since last night', 'fresh'],
      ['Earlier this week', 'week'],
      ['A while ago', 'old'],
    ]);
  });

  it('has just the week before a second visit, or when nothing is new', () => {
    const plain = [
      ['This week', 'fresh', 'week'],
      ['A while ago', 'old'],
    ];
    expect(titles(null)).toEqual(plain);
    expect(titles(NOW)).toEqual(plain);
  });

  it('leaves out a site with no room, or with nothing to show', () => {
    const away = site('away', { room: 0 });
    const allHidden = site('hidden', { posts: [post('h', { hidden: true })] });
    expect(titles(null, [away, allHidden, site('empty', { posts: [] })])).toEqual([]);
  });

  it('goes by the newest post that shows', () => {
    const s = site('a', {
      posts: [post('1', { hidden: true }), post('2', { publishedAt: NOW - 40 * DAY })],
    });
    expect(visiblePosts(s).map((p) => p.id)).toEqual(['2']);
    expect(titles(null, [s])).toEqual([['A while ago', 'a']]);
  });
});

it('puts sites in order by name, as on a shelf', () => {
  const names = ['The Zebra', 'apple', 'Banana', 'the cat'].map((t) => site(t));
  expect(sitesByName(names).map((s) => s.title)).toEqual([
    'apple',
    'Banana',
    'the cat',
    'The Zebra',
  ]);
});

it('says how old a post is in as little room as there is', () => {
  const age = (ms: number) => postAge(NOW - ms, NOW);
  expect(age(-5000)).toBe('1m');
  expect(age(5 * 60_000)).toBe('5m');
  expect(age(3 * HOUR)).toBe('3h');
  expect(age(2 * DAY)).toBe('2d');
  expect(age(24 * DAY)).toBe('Dec 3');
  expect(age(400 * DAY)).toBe('Nov 2025');
});
