import { describe, expect, it } from 'vitest';
import { parseAddInput } from './addInput';

describe('parseAddInput', () => {
  it.each([
    'https://example.com/2026/a-post',
    'https://example.com/?p=12',
    'example.com/a-post',
    'https://www.youtube.com/watch?v=abc',
    'https://bsky.app/profile/ada.example/post/3abc',
    'https://medium.com/@ada/a-post-123',
    'http://localhost:3000/a-post',
  ])('takes %s for a page', (raw) => {
    expect(parseAddInput(raw).kind).toBe('link');
  });

  it.each([
    'example.com',
    ' https://www.example.com/ ',
    'https://example.com/feed.xml',
    'https://example.com/feed/',
    'https://example.com/blog/rss',
    'https://feeds.example.com/show',
    'https://www.youtube.com/@ada',
    'https://www.youtube.com/playlist?list=PL1',
    'https://medium.com/@ada',
    'münchen.de',
    'xn--e1afmkfd.xn--p1ai',
  ])('takes %s for somewhere to follow', (raw) => {
    expect(parseAddInput(raw).kind).toBe('site');
  });

  it.each([
    ['@ada.example', 'ada.example'],
    ['did:plc:abc', 'did:plc:abc'],
    ['ada.bsky.social', 'ada.bsky.social'],
    ['https://bsky.app/profile/ada.example', 'ada.example'],
    ['https://bsky.app/profile/did%3Aplc%3Aabc', 'did:plc:abc'],
  ])('takes %s for a person', (raw, id) => {
    expect(parseAddInput(raw)).toEqual({ kind: 'person', id });
  });

  it.each(['slow reading', 'essays', '@ada', 'ada@example.com', 'e.g.', '3.14', 'https://'])(
    'takes %s for words',
    (raw) => {
      expect(parseAddInput(raw).kind).toBe('words');
    }
  );

  it('is empty with nothing in it', () => {
    expect(parseAddInput('  ')).toEqual({ kind: 'empty' });
  });

  it('finds the address in what an app shares, and keeps it as it was', () => {
    expect(parseAddInput('Great read https://www.example.com/a?b=1#c')).toEqual({
      kind: 'link',
      url: 'https://www.example.com/a?b=1#c',
      host: 'example.com',
    });
  });

  it.each([
    ['See https://example.com/one.', 'https://example.com/one'],
    ['Read this (https://example.com/one).', 'https://example.com/one'],
    ['[x](https://example.com/one)', 'https://example.com/one'],
    ['See https://example.com/a_(b)', 'https://example.com/a_(b)'],
    ['https://example.com/what?', 'https://example.com/what?'],
  ])('leaves out what follows the address in %s', (raw, url) => {
    expect(parseAddInput(raw)).toMatchObject({ url });
  });

  it('knows who wrote a Bluesky post', () => {
    expect(parseAddInput('https://bsky.app/profile/ada.example/post/3abc')).toMatchObject({
      kind: 'link',
      by: 'ada.example',
    });
  });

  it('completes an address with no scheme', () => {
    expect(parseAddInput('example.com/a')).toMatchObject({ url: 'https://example.com/a' });
  });

  it('survives a badly encoded profile link', () => {
    expect(() => parseAddInput('https://bsky.app/profile/%E0%A4%A')).not.toThrow();
  });
});
