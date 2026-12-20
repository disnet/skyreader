/**
 * When two saved things are the same page. Semble writes one card per
 * collection a URL is in, and Skyreader may hold a save of it too; these are
 * shown once in the inbox and search, keyed by the page's address.
 */

/** Query parameters that only say where a link was shared from. */
const TRACKING = /^(utm_.+|fbclid|gclid|mc_cid|mc_eid|ref_src)$/i;
/** `si` is a share id on these sites, and may mean something elsewhere. */
const SHARE_ID_HOSTS = /(^|\.)(youtube\.com|youtu\.be|spotify\.com)$/;

/**
 * A page's address reduced to what names the page: no fragment (unless it's
 * an app route like `#/post/1`), no tracking parameters, no `www.`, no trailing slash, and http and https alike.
 * Undefined for anything that isn't a web address.
 */
export function urlKey(url: string | undefined): string | undefined {
  if (!url) return undefined;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  const host = u.host.toLowerCase().replace(/^www\./, '');
  const shareIds = SHARE_ID_HOSTS.test(host);
  const params = [...u.searchParams].filter(([k]) => !TRACKING.test(k) && !(shareIds && k === 'si')).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length ? `?${new URLSearchParams(params)}` : '';
  const path = u.pathname.replace(/\/+$/, '');
  const route = /^#[!/]/.test(u.hash) ? u.hash : '';
  return `${host}${path}${query}${route}`;
}
