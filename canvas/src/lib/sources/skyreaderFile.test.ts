import { describe, expect, it } from 'vitest';
import { fileName, fileSize, fileType, type FileValue } from './skyreader';

const pdf = (extra: Partial<FileValue> = {}): FileValue => ({
  save: 'abc',
  body: { ref: { $link: 'bafy' }, mimeType: 'application/pdf', size: 10 },
  ...extra,
});

describe('Skyreader files', () => {
  it('only knows PDFs and EPUBs', () => {
    expect(fileType(pdf())).toBe('application/pdf');
    expect(fileType(pdf({ body: { mimeType: 'application/epub+zip' } }))).toBe('application/epub+zip');
    expect(fileType(pdf({ body: { mimeType: 'text/html' } }))).toBeNull();
    expect(fileType(pdf({ body: undefined }))).toBeNull();
  });

  it('sizes files', () => {
    expect(fileSize(500)).toBe('1 KB');
    expect(fileSize(180 * 1024)).toBe('180 KB');
    expect(fileSize(2.45 * 1024 * 1024)).toBe('2.5 MB');
  });

  it('names downloads', () => {
    expect(fileName(pdf({ filename: 'paper.pdf' }))).toBe('paper.pdf');
    expect(fileName(pdf(), 'A/B: notes')).toBe('A B notes.pdf');
    expect(fileName(pdf({ body: { mimeType: 'application/epub+zip' } }), 'Book')).toBe('Book.epub');
    expect(fileName(pdf())).toBe('file.pdf');
  });
});
