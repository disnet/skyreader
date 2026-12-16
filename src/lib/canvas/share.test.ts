import { describe, expect, it } from 'vitest';
import { clipBytes } from './share.svelte';

describe('clipBytes', () => {
  it('keeps short text and cuts long text on a character boundary', () => {
    expect(clipBytes('hello', 10)).toBe('hello');
    expect(clipBytes('日本語', 7)).toBe('日本');
    expect(clipBytes('a😀b', 4)).toBe('a');
    expect(new TextEncoder().encode(clipBytes('字'.repeat(400), 1000)).length).toBeLessThanOrEqual(1000);
  });
});
