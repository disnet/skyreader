import { beforeEach, describe, expect, it, vi } from 'vitest';
import { marginSyncStore } from './marginSync.svelte';

const triggerSync = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/sync.svelte', () => ({ syncStore: { triggerSync } }));

describe('marginSyncStore', () => {
  beforeEach(() => {
    localStorage.clear();
    marginSyncStore.reset();
  });

  it('remembers when a sync finished, per account', () => {
    marginSyncStore.started();
    expect(marginSyncStore.syncing).toBe(true);
    marginSyncStore.finished('did:plc:a', { truncated: false });
    expect(marginSyncStore.syncing).toBe(false);
    expect(marginSyncStore.lastSyncedAt('did:plc:a')).toBeTypeOf('number');
    expect(marginSyncStore.lastSyncedAt('did:plc:b')).toBeNull();
  });

  it('keeps the last good time when a sync fails', () => {
    marginSyncStore.finished('did:plc:a', { truncated: true });
    const at = marginSyncStore.lastSyncedAt('did:plc:a');
    marginSyncStore.started();
    marginSyncStore.finished('did:plc:a', null);
    expect(marginSyncStore.lastSyncedAt('did:plc:a')).toBe(at);
    expect(marginSyncStore.truncated).toBe(true);
  });

  it('says whether Margin writes can go through, unknown until told', async () => {
    expect(marginSyncStore.writable).toBeNull();
    marginSyncStore.setWritable(false);
    expect(marginSyncStore.writable).toBe(false);
    marginSyncStore.setWritable(true);
    expect(marginSyncStore.writable).toBe(true);
    // The writes held till now go.
    await vi.waitFor(() => expect(triggerSync).toHaveBeenCalledOnce());
  });

  it('remembers the grant across loads', async () => {
    marginSyncStore.setWritable(false);
    vi.resetModules();
    const { marginSyncStore: reloaded } = await import('./marginSync.svelte');
    expect(reloaded.writable).toBe(false);
  });

  it('says a sync failed until the next one reaches Margin', () => {
    marginSyncStore.finished('did:plc:a', null, { failed: true });
    expect(marginSyncStore.failed).toBe(true);
    marginSyncStore.started();
    marginSyncStore.finished('did:plc:a', { truncated: false });
    expect(marginSyncStore.failed).toBe(false);
  });
});
