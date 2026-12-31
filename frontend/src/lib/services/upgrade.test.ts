import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failedSaveAction, supporterAction } from './upgrade';

const auth = vi.hoisted(() => ({ user: { tier: 'free' } as { tier: string } | null }));
vi.mock('$lib/stores/auth.svelte', () => ({ auth }));
vi.stubGlobal('window', { navigator: { userAgent: 'Chrome/140' } });

beforeEach(() => {
  auth.user = { tier: 'free' };
});

describe('the way through a limit', () => {
  it('sells to a free reader, never to a Supporter at their own limit', () => {
    expect(supporterAction()?.href).toBe('/supporter');
    auth.user = { tier: 'supporter' };
    expect(supporterAction()).toBeUndefined();
  });

  it('matches why a save kept only the link', () => {
    expect(failedSaveAction('pdfUpgrade')?.href).toBe('/supporter');
    expect(failedSaveAction('epubUpgrade')?.href).toBe('/supporter');
    expect(failedSaveAction('blocked')?.href).not.toBe('/supporter');
    expect(failedSaveAction('pdf')).toBeUndefined();
  });
});
