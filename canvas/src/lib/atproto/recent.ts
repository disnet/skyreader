/**
 * Accounts that have signed in on this browser, newest first, offered on the
 * sign-in screen to continue as. Cosmetic: storage that can't be read or
 * written just means an empty list, never a failed sign-in.
 */

export interface RecentAccount {
  did: string;
  handle: string;
  name?: string;
  avatar?: string;
}

const KEY = 'canvas:recentAccounts';
const MAX = 5;

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

export function recentAccounts(): RecentAccount[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(list)) return [];
    return list.flatMap((a) =>
      a && str(a.did) && a.did.startsWith('did:') && str(a.handle)
        ? [{ did: a.did, handle: a.handle, ...(str(a.name) ? { name: a.name } : {}), ...(str(a.avatar) && /^https:\/\//.test(a.avatar) ? { avatar: a.avatar } : {}) }]
        : [],
    );
  } catch {
    return [];
  }
}

function save(list: RecentAccount[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Full or blocked storage: the list just isn't kept.
  }
}

/** Put this account first, once, keeping the newest few. */
export function rememberAccount(account: RecentAccount) {
  save([account, ...recentAccounts().filter((a) => a.did !== account.did)].slice(0, MAX));
}

export function forgetAccount(did: string): RecentAccount[] {
  const rest = recentAccounts().filter((a) => a.did !== did);
  save(rest);
  return rest;
}
