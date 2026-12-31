import { beforeEach, describe, expect, it, vi } from 'vitest';

const URI = 'at://did:plc:priya/network.cosmik.collection/aaa';
const api = { getRoomJoined: vi.fn(), leaveRoom: vi.fn(async () => ({})) };
const rooms = { find: vi.fn(), remove: vi.fn(), setShown: vi.fn() };
const shelf = {
  removeShared: vi.fn(async () => true),
  noteHidden: vi.fn(),
  placeOf: vi.fn(() => ({ added: false })),
};
vi.mock('$lib/services/api', () => ({
  api,
  ApiError: class extends Error {},
  ScopeUpgradeError: class extends Error {},
}));
vi.mock('$lib/services/permissions', () => ({ permissionToast: vi.fn() }));
vi.mock('$lib/stores/readingAlong.svelte', () => ({ readingAlongStore: { setMine: vi.fn() } }));
vi.mock('$lib/stores/rooms.svelte', () => ({ roomsStore: rooms }));
vi.mock('$lib/stores/shelf.svelte', () => ({ shelfStore: shelf }));
vi.mock('$lib/stores/toast.svelte', () => ({ toastStore: { add: vi.fn(), update: vi.fn() } }));

const { leaveQuietly, takeOffShelf } = await import('./readAlong');

beforeEach(() => {
  vi.clearAllMocks();
  rooms.find.mockReturnValue(undefined);
});

describe('taking one off the Shelf', () => {
  it('never touches their public records when they are not shown', async () => {
    rooms.find.mockReturnValue({ shown: false });
    api.getRoomJoined.mockResolvedValue({ joined: false });
    expect(await takeOffShelf(URI)).toBe(true);
    expect(shelf.removeShared).toHaveBeenCalledWith(URI);
    expect(api.leaveRoom).not.toHaveBeenCalled();
  });

  it('takes their name off when they were shown on it from another device', async () => {
    rooms.find.mockReturnValue({ shown: false });
    api.getRoomJoined.mockResolvedValue({ joined: true });
    expect(await takeOffShelf(URI)).toBe(true);
    expect(api.leaveRoom).toHaveBeenCalledWith(URI, false);
    expect(rooms.remove).toHaveBeenCalledWith(URI);
  });

  it('leaves it there, saying so, when it cannot tell and cannot take their name off', async () => {
    api.getRoomJoined.mockRejectedValue(new Error('down'));
    api.leaveRoom.mockRejectedValueOnce(new Error('down'));
    expect(await takeOffShelf(URI)).toBe(false);
    expect(rooms.remove).not.toHaveBeenCalled();
  });

  it('asks for nothing when one made private was not on it', async () => {
    api.getRoomJoined.mockResolvedValue({ joined: false });
    await leaveQuietly(URI);
    expect(shelf.removeShared).not.toHaveBeenCalled();
    expect(api.leaveRoom).not.toHaveBeenCalled();
  });
});
