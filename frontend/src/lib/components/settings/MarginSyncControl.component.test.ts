// Mounted component test (jsdom) — see the "component" project in vitest.config.ts.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mount, unmount, flushSync, tick } from 'svelte';

const importMock = vi.hoisted(() => vi.fn());
const online = vi.hoisted(() => ({ value: true }));
const statusMock = vi.hoisted(() => vi.fn());

vi.mock('$lib/services/marginHighlightImport', () => ({
  maybeImportMarginHighlights: importMock,
}));
vi.mock('$lib/services/api', () => ({ api: { getIntegrationStatus: statusMock } }));
vi.mock('$lib/stores/sync.svelte', () => ({
  syncStore: {
    get isOnline() {
      return online.value;
    },
  },
}));
vi.mock('$lib/stores/auth.svelte', () => ({
  auth: { user: { did: 'did:plc:a' }, grantingPermissions: false, grantPermissions: vi.fn() },
}));
const highlights = vi.hoisted(() => ({ value: [] as { highlight: { marginRkey?: string } }[] }));
vi.mock('$lib/stores/itemLabels.svelte', () => ({
  itemLabelsStore: {
    isLoading: false,
    get allHighlights() {
      return highlights.value;
    },
  },
}));

import MarginSyncControl from './MarginSyncControl.svelte';
import { marginSyncStore } from '$lib/stores/marginSync.svelte';

const mounted: Record<string, any>[] = [];

async function render(variant: 'bar' | 'settings' = 'bar') {
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(mount(MarginSyncControl, { target, props: { variant } }));
  flushSync();
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
  return target;
}

describe('MarginSyncControl (bar)', () => {
  beforeEach(() => {
    localStorage.clear();
    marginSyncStore.reset();
    online.value = true;
    statusMock.mockResolvedValue({ scopeStatus: { margin: true } });
    highlights.value = [{ highlight: { marginRkey: 'r1' } }];
  });
  afterEach(() => {
    for (const component of mounted.splice(0)) unmount(component);
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('has no switch: the sync runs for everyone', async () => {
    const target = await render('settings');
    expect(target.querySelector('input[type="checkbox"]')).toBeNull();
    expect(target.textContent).toContain('Highlights you make in Margin show up here');
  });

  it('stays out of the way on /highlights for a reader with no Margin highlights', async () => {
    highlights.value = [{ highlight: {} }];
    const target = await render();
    expect(target.textContent).toBe('');
  });

  it('lets a later sync replace what Sync now said', async () => {
    importMock.mockResolvedValue({
      status: 'imported',
      imported: 0,
      updated: 0,
      removed: 0,
      unpublished: 0,
      truncated: false,
    });
    const target = await render();
    const button = [...target.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Sync now')
    ) as HTMLButtonElement;
    button.click();
    await tick();
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(importMock).toHaveBeenCalledWith({ force: true });
    expect(target.textContent).toContain('Nothing new from Margin.');

    marginSyncStore.started();
    flushSync();
    expect(target.textContent).toContain('Syncing…');
    marginSyncStore.finished('did:plc:a', { truncated: true });
    flushSync();
    expect(target.textContent).toContain('Synced');
    expect(target.textContent).toContain('couldn’t be fetched yet');
  });

  it('offers Margin access when writes back need it', async () => {
    statusMock.mockResolvedValue({ scopeStatus: { margin: false } });
    const target = await render();
    expect(target.textContent).toContain('Allow Margin access');
  });

  it('believes the latest listing over the mount-time check', async () => {
    const target = await render();
    expect(target.textContent).not.toContain('Allow Margin access');
    marginSyncStore.setWritable(false);
    flushSync();
    expect(target.textContent).toContain('Allow Margin access');
  });

  it("doesn't ask for access while the grant is unknown (offline)", async () => {
    online.value = false;
    const target = await render();
    expect(target.textContent).not.toContain('Allow Margin access');
  });

  it('says a failed sync failed', async () => {
    const target = await render();
    marginSyncStore.finished('did:plc:a', null, { failed: true });
    flushSync();
    expect(target.textContent).toContain('Couldn’t reach Margin');
  });
});
