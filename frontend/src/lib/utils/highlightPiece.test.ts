import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HighlightSource } from './highlightSource';

const fetchCollectionDoc = vi.fn();
vi.mock('$lib/utils/collectionPiece', () => ({
  fetchCollectionDoc: (uri: string) => fetchCollectionDoc(uri),
}));
const savedCopyFor = vi.fn();
const articleForReader = vi.fn();
vi.mock('$lib/utils/roomArticle', () => ({
  savedCopyFor: (url: string) => savedCopyFor(url),
  articleForReader: (ref: unknown) => articleForReader(ref),
  isOpenFailedBody: (html?: string) => html === 'failed',
}));

const { highlightPieceForReader } = await import('./highlightPiece');

const source = (over: Partial<HighlightSource> = {}): HighlightSource => ({
  itemKey: 'feed-guid-1',
  title: 'An essay',
  author: null,
  url: 'https://example.com/essay',
  domain: 'example.com',
  displayItem: null,
  ...over,
});

describe('highlightPieceForReader', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    savedCopyFor.mockResolvedValue(null);
    articleForReader.mockResolvedValue({ rkey: '', uri: '', url: 'https://example.com/essay' });
  });

  it('opens what is on the device without fetching', async () => {
    const displayItem = { type: 'saved', key: 'k', item: {} } as HighlightSource['displayItem'];
    expect(await highlightPieceForReader(source({ displayItem }))).toBe(displayItem);
    expect(articleForReader).not.toHaveBeenCalled();
  });

  it('fetches the page under the key its highlights are kept under', async () => {
    const piece = await highlightPieceForReader(source());
    expect(piece).toMatchObject({
      type: 'saved',
      key: 'feed-guid-1',
      item: { itemGuid: 'feed-guid-1', rkey: '' },
    });
    expect(fetchCollectionDoc).not.toHaveBeenCalled();
  });

  it('opens the note about a failed fetch as another piece', async () => {
    articleForReader.mockResolvedValue({ rkey: '', content: 'failed' });
    expect((await highlightPieceForReader(source()))?.key).not.toBe('feed-guid-1');
  });

  it('opens a save of the same page, under the key its highlights are kept under', async () => {
    savedCopyFor.mockResolvedValue({ rkey: 'r1', uri: '', itemGuid: 'g1' });
    expect(await highlightPieceForReader(source())).toMatchObject({
      key: 'feed-guid-1',
      item: { rkey: 'r1' },
    });
    expect(articleForReader).not.toHaveBeenCalled();
  });

  it('fetches a document by its record, and its page when the record is gone', async () => {
    const uri = 'at://did:plc:a/site.standard.document/1';
    fetchCollectionDoc.mockResolvedValueOnce({ recordUri: uri });
    expect(await highlightPieceForReader(source({ itemKey: uri }))).toMatchObject({
      type: 'document',
      key: uri,
    });
    fetchCollectionDoc.mockRejectedValueOnce(new Error('gone'));
    expect(await highlightPieceForReader(source({ itemKey: uri }))).toMatchObject({
      type: 'saved',
      key: uri,
    });
  });

  it('has nothing to open without an address', async () => {
    expect(await highlightPieceForReader(source({ url: null }))).toBeNull();
  });
});
