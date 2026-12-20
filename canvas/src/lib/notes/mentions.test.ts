import { describe, expect, it } from 'vitest';
import { mentionIcon } from './mentions';

describe('mentionIcon', () => {
  it('shows a canvas as a canvas, not as any other Skyreader record', () => {
    expect(mentionIcon('at://did:plc:abc/app.skyreader.canvas.board/3kabc')).toBe('canvas');
    expect(mentionIcon('at://did:plc:abc/app.skyreader.feed.subscription/3kabc')).toBe('skyreader');
  });
});
