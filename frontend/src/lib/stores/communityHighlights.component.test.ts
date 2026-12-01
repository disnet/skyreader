// Named `.component.test.ts` so it runs in the project that compiles runes.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchCommunityHighlights = vi.fn(async () => ({ notes: [], capped: false }));
vi.mock('$lib/services/api', () => ({
  api: { fetchCommunityHighlights },
}));

const authState: { user: { did: string } | null } = { user: { did: 'did:plc:reader' } };
vi.mock('$lib/stores/auth.svelte', () => ({
  auth: {
    get user() {
      return authState.user;
    },
  },
}));

const { communityHighlightsStore } = await import('./communityHighlights.svelte');

describe('communityHighlightsStore.load', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads the community highlights once per article', async () => {
    communityHighlightsStore.load('https://example.com/account-article');
    communityHighlightsStore.load('https://example.com/account-article');
    await vi.waitFor(() => expect(fetchCommunityHighlights).toHaveBeenCalledOnce());
  });
});
