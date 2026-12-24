// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const KEY = '@@atproto/oauth-client-browser(sub)';
const init = vi.hoisted(() => vi.fn());
vi.mock('@atproto/oauth-client-browser', async (original) => ({
  ...(await original<typeof import('@atproto/oauth-client-browser')>()),
  BrowserOAuthClient: class {
    init = init;
  },
}));

import { TokenRevokedError } from '@atproto/oauth-client-browser';
import { auth, initAuth } from './auth.svelte';

/** As the library does: any failure to restore forgets the account. */
const failWith = (err: Error) =>
  init.mockImplementationOnce(async () => {
    localStorage.removeItem(KEY);
    throw err;
  });

beforeEach(() => {
  localStorage.setItem(KEY, 'did:plc:me');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

it('stays signed in when the account can’t be reached', async () => {
  failWith(new Error('Failed to resolve OAuth server metadata'));
  await initAuth();
  expect(auth.current.status).toBe('unreachable');
  expect(localStorage.getItem(KEY)).toBe('did:plc:me');
});

it('signs out when the session itself is over', async () => {
  failWith(new TokenRevokedError('did:plc:me'));
  await initAuth();
  expect(auth.current.status).toBe('signedOut');
  expect(localStorage.getItem(KEY)).toBeNull();
});
