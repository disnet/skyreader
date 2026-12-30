import { beforeEach, describe, expect, it, vi } from 'vitest';

const URI = 'at://did:plc:owner/network.cosmik.collection/a';
const ME = { did: 'did:plc:me', handle: 'me.example' };
const fetchRoomMembers = vi.fn();
vi.mock('$lib/services/rooms', () => ({ fetchRoomMembers }));
vi.mock('$lib/services/roomCache', () => ({
  PRESENCE_READER_CAP: 12,
  readPresenceCache: vi.fn(async () => ({})),
  writeRoomPresence: vi.fn(async () => {}),
}));
vi.mock('$lib/services/profiles', () => ({
  profileService: {
    getProfiles: async (dids: string[]) =>
      new Map(dids.map((did) => [did, { did, handle: `${did.slice(8)}.example` }])),
  },
}));
vi.mock('./auth.svelte', () => ({ auth: { user: ME } }));

async function freshStore() {
  vi.resetModules();
  return (await import('./readingAlong.svelte')).readingAlongStore;
}
beforeEach(() => fetchRoomMembers.mockReset());

describe('readingAlongStore', () => {
  it('asks once, and again after no answer', async () => {
    const store = await freshStore();
    fetchRoomMembers.mockResolvedValueOnce(null);
    await store.load(URI);
    expect(store.of(URI)).toBeUndefined();
    fetchRoomMembers.mockResolvedValue(['did:plc:a', 'did:plc:b']);
    await store.load(URI);
    await store.load(URI);
    expect(fetchRoomMembers).toHaveBeenCalledTimes(2);
    expect(store.of(URI)?.total).toBe(2);
  });

  it('has them on it at once, before the network hears', async () => {
    const store = await freshStore();
    fetchRoomMembers.mockResolvedValue(['did:plc:a']);
    await store.load(URI);
    store.setMine(URI, true);
    expect(store.of(URI)?.readers.map((r) => r.did)).toEqual([ME.did, 'did:plc:a']);
    expect(store.of(URI)?.total).toBe(2);
    store.setMine(URI, false);
    expect(store.of(URI)?.total).toBe(1);
  });

  it('counts them right when they join while the answer is on its way', async () => {
    const store = await freshStore();
    let answer: (dids: string[]) => void = () => {};
    fetchRoomMembers.mockReturnValueOnce(new Promise((r) => (answer = r)));
    fetchRoomMembers.mockResolvedValue(['did:plc:a']);
    const loading = store.load(URI);
    await vi.waitFor(() => expect(fetchRoomMembers).toHaveBeenCalled());
    store.setMine(URI, true);
    answer(['did:plc:a']);
    await loading;
    expect(store.of(URI)?.total).toBe(2);
  });
});
