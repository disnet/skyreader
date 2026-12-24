/**
 * The service worker: lets the installed app open without a connection, and nothing more.
 *
 * Pages come from the network first, so a deploy shows up on the next open with no update prompt.
 * Only when the network fails or stalls is the shell kept at install used, with the scripts of that
 * same build. Nothing of the reader's is ever cached: canvases and saves are read from their PDS.
 *
 * vite.config.ts (serviceWorker) fills in the two constants and emits this as /sw.js.
 */
const BUILD = '__BUILD__';
/** The build's scripts and styles, by path. PDF.js isn't among them: it's big, and a PDF needs the network anyway. */
const ASSETS = self.__ASSETS__;
/** The one picture the offline message and sign-in show. Its address has no hash, so it's only a fallback. */
const ICON = '/icons/icon-512.svg';

const PREFIX = 'canvas-shell-';
const CACHE = PREFIX + BUILD;
/** How long a page may take before the kept shell opens instead. */
const PATIENCE_MS = 4000;

async function load(path) {
  const res = await fetch(path, { cache: 'reload' });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  const html = (res.headers.get('content-type') ?? '').includes('text/html');
  // Cloudflare Pages answers a path it doesn't have (yet, mid-deploy) with the app's HTML.
  if (html !== (path === '/')) throw new Error(`${path}: not what it should be`);
  return res;
}

async function install() {
  const paths = ['/', ICON, ...ASSETS];
  // All of it or none: a failure here leaves the previous worker and its shell in place.
  const files = await Promise.all(paths.map(load));
  // The page, mid-deploy, can still be another build's.
  const page = await files[0].clone().text();
  const named = [...page.matchAll(/\/assets\/[^"']+\.(?:js|css)/g)].map((m) => m[0]);
  if (!named.length || !named.every((p) => ASSETS.includes(p))) throw new Error('/: from another build');
  // Afresh, so a build that comes back (a rollback) counts as the newest: activate() goes by the order they were made.
  await caches.delete(CACHE);
  const cache = await caches.open(CACHE);
  await Promise.all(paths.map((p, i) => cache.put(p, files[i])));
}

async function activate() {
  // The build before this one is kept, for windows still open on it.
  const old = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== CACHE);
  await Promise.all(old.slice(0, -1).map((k) => caches.delete(k)));
  await self.clients.claim();
}

async function page(request) {
  const network = fetch(request);
  let timer;
  const stalled = new Promise((resolve) => (timer = setTimeout(resolve, PATIENCE_MS)));
  const res = await Promise.race([network, stalled]).catch(() => undefined);
  clearTimeout(timer);
  if (res && res.status < 500) return res;
  const shell = await (await caches.open(CACHE)).match('/');
  return shell ?? network;
}

async function asset(request) {
  return (await caches.match(request, { ignoreVary: true })) ?? fetch(request);
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(install());
});
self.addEventListener('activate', (event) => event.waitUntil(activate()));
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') event.respondWith(page(request));
  else if (url.pathname.startsWith('/assets/')) event.respondWith(asset(request));
  else if (url.pathname === ICON) event.respondWith(fetch(request).catch(async () => (await caches.match(ICON)) ?? Response.error()));
});
