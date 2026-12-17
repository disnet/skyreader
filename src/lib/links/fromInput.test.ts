import { describe, expect, it } from 'vitest';
import { tidyUrl } from './fromInput';

describe('tidyUrl', () => {
  it('drops tracking parameters and keeps the rest', () => {
    expect(tidyUrl(' https://example.com/a?utm_source=x&id=3&fbclid=y ')).toBe('https://example.com/a?id=3');
  });
});
