import { beforeEach, describe, expect, it } from 'vitest';
import { forgetAccount, recentAccounts, rememberAccount } from './recent';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
});

describe('recent accounts', () => {
  it('keeps the newest first, once each, at most five', () => {
    for (let i = 0; i < 7; i++) rememberAccount({ did: `did:plc:${i}`, handle: `h${i}.test` });
    rememberAccount({ did: 'did:plc:3', handle: 'renamed.test' });
    expect(recentAccounts().map((a) => a.handle)).toEqual(['renamed.test', 'h6.test', 'h5.test', 'h4.test', 'h2.test']);
  });

  it('forgets one', () => {
    rememberAccount({ did: 'did:plc:a', handle: 'a.test' });
    rememberAccount({ did: 'did:plc:b', handle: 'b.test' });
    expect(forgetAccount('did:plc:b').map((a) => a.did)).toEqual(['did:plc:a']);
    expect(recentAccounts().map((a) => a.did)).toEqual(['did:plc:a']);
  });

  it('drops what it can\'t trust', () => {
    store.set(
      'canvas:recentAccounts',
      JSON.stringify([{ did: 'did:plc:a', handle: 'a.test', name: 3, avatar: 'javascript:alert(1)' }, { did: 'nope', handle: 'b' }, { handle: '' }, null]),
    );
    expect(recentAccounts()).toEqual([{ did: 'did:plc:a', handle: 'a.test' }]);
    store.set('canvas:recentAccounts', '{not json');
    expect(recentAccounts()).toEqual([]);
  });

  it('never throws when storage refuses a write', () => {
    globalThis.localStorage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    expect(() => rememberAccount({ did: 'did:plc:a', handle: 'a.test' })).not.toThrow();
  });
});
