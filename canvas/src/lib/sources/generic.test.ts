import { describe, expect, it } from 'vitest';
import { recordGlance } from './generic';

describe('recordGlance', () => {
  it('picks a title, text and web link from common field names', () => {
    expect(recordGlance({ name: 'My list', description: 'Things', uri: 'https://x.test' })).toEqual({
      title: 'My list',
      text: 'Things',
      url: 'https://x.test',
    });
  });
  it('ignores non-strings and at:// addresses', () => {
    expect(recordGlance({ title: 3, text: '  ', uri: 'at://did:plc:a/x.y/z' })).toEqual({});
  });
});
