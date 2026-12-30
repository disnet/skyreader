import { beforeEach, describe, expect, it, vi } from 'vitest';

const saves = vi.hoisted(() => ({
  backing: null as { provider: string; collectionUri?: string } | null,
  answer: null as { provider: string; collectionUri?: string } | null,
  online: true,
}));

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/stores/saveBacking.svelte', () => ({
  saveBackingStore: {
    get backing() {
      return saves.backing;
    },
    loadIfOld: async () => {
      if (saves.answer) saves.backing = saves.answer;
    },
  },
}));
vi.mock('$lib/stores/sync.svelte', () => ({
  syncStore: {
    get isOnline() {
      return saves.online;
    },
  },
}));

import { toastStore } from '$lib/stores/toast.svelte';
import { saidSaved, tellIfPublic } from './publicSave';

const PUBLIC = { provider: 'semble', collectionUri: 'at://x/network.cosmik.collection/1' };
const URL = 'https://example.com/a';
const messages = () => toastStore.toasts.map((t) => t.message);

describe('what a save says of who can see it', () => {
  beforeEach(() => {
    for (const t of [...toastStore.toasts]) toastStore.remove(t.id);
    Object.assign(saves, { backing: { provider: 'skyreader' }, answer: null, online: true });
  });

  it('says nothing of a private one', async () => {
    await tellIfPublic(URL);
    expect(messages()).toEqual([]);
    await saidSaved(toastStore.add('Saving…'), URL, 'Saved to your Queue');
    expect(messages()).toEqual(['Saved to your Queue']);
  });

  it('says a public one is, asking first where that is not known yet', async () => {
    Object.assign(saves, { backing: null, answer: PUBLIC });
    await tellIfPublic(URL);
    expect(messages()).toEqual(['Saved. Public in Everything']);
    expect(toastStore.toasts[0].action?.label).toBe('Show');
  });

  it('keeps what the message had to say, and its own next step', async () => {
    saves.backing = PUBLIC;
    await saidSaved(toastStore.add(''), URL, 'Saved the link only. It was blocked.', {
      label: 'Get the extension',
      href: '/x',
    });
    expect(messages()).toEqual(['Saved the link only. It was blocked. Public in Everything']);
    expect(toastStore.toasts[0].action?.label).toBe('Get the extension');
  });

  it('says nothing of one with no web address, which stays private, or when it cannot know', async () => {
    saves.backing = PUBLIC;
    await tellIfPublic('');
    Object.assign(saves, { backing: null });
    await tellIfPublic(URL);
    expect(messages()).toEqual([]);
  });

  it('goes by what was last known offline, as it is sent later', async () => {
    Object.assign(saves, { backing: PUBLIC, online: false });
    await tellIfPublic(URL);
    expect(messages()).toEqual(['Saved. Public in Everything']);
  });
});
