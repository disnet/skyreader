import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { seedSavedArticle, type TestUser } from '../e2e/seed';

export const OUT = process.env.BLOG_SHOTS_DIR ?? join(import.meta.dirname, 'out');
mkdirSync(OUT, { recursive: true });

export const DAY = 24 * 60 * 60 * 1000;

export const ESSAY = {
  url: 'https://commonplace.example.com/annotation-is-thinking',
  title: 'Annotation is thinking',
  author: 'E. Stacks',
  domain: 'commonplace.example.com',
};

export const BODY = [
  'Annotation is usually described as something a reader adds to a text, the way a frame is added to a painting. That gets the direction wrong. A note in the margin is not decoration on top of reading; it is the visible part of the reading itself.',
  'Watch someone read with a pen and you can see the difference. The pen hovers, drops, hesitates. Every mark is a small decision about what matters, and the decisions are the understanding. Take the pen away and the decisions still happen, but nothing holds them still long enough to be examined.',
  'This is why rereading your own marginalia is so strange. You are not reviewing the book; you are reviewing a previous self in conversation with it, and the conversation often reads differently the second time.',
  'The practical upshot is simple. If you want reading to add up to something, give the small decisions somewhere to live. A highlight, a note, a sentence in your own words. The form matters less than the habit.',
  'None of this requires a system. Systems are what happens when a habit gets ambitious, and ambition is exactly the wrong mood for marginalia. The pen should feel closer to fidgeting than to filing.',
  'It helps to be unsentimental about the marks themselves. Most annotations are not insights; they are traces of attention, and traces are allowed to be ordinary. An underline that says only, I was here, and I noticed, is doing its job.',
  'The rare mark that turns out to matter usually announces itself later, when a second book argues with it. That argument is the real product of a reading life, and it cannot be scheduled. It can only be made more likely.',
  'Which is the quiet case for keeping everything in one place. Not because a pile of highlights is knowledge, but because proximity breeds collisions, and collisions are where the thinking happens.',
  'So: read with a pen, keep the traces, let them pile up where they can see each other. The rest takes care of itself, slowly, which is the only speed understanding has ever had.',
];

export const bodyHtml = (paras = BODY) => paras.map((p) => `<p>${p}</p>`).join('');

export async function seedEssay(user: TestUser, extra: Partial<Parameters<typeof seedSavedArticle>[1]> = {}) {
  const rkey = await seedSavedArticle(user, {
    ...ESSAY,
    contentType: 'article',
    content: bodyHtml(),
    wordCount: 420,
    ...extra,
  });
  return { rkey, uri: `at://${user.did}/app.skyreader.feed.saved/${rkey}` };
}

export const quote = (exact: string, createdAt: number, extra: Record<string, unknown> = {}) => ({
  id: exact.slice(0, 8).replace(/\W/g, '') + createdAt,
  selector: { type: 'TextQuoteSelector', exact },
  createdAt,
  ...extra,
});

/** Replace the seeded e2e handle with a presentable one before the app boots. */
export async function prettifyAccount(page: Page) {
  await page.route('**/api/auth/me', async (route) => {
    const res = await route.fetch();
    const json = await res.json().catch(() => null);
    if (json && typeof json === 'object') {
      const u = (json as any).user ?? json;
      if (u.handle) u.handle = 'reader.example.com';
      if ('displayName' in u) u.displayName = 'A. Reader';
    }
    await route.fulfill({ response: res, json });
  });
  await page.route('**/api/integrations/status', async (route) => {
    const res = await route.fetch();
    const json = await res.json().catch(() => ({}));
    json.scopeStatus = { ...(json.scopeStatus ?? {}), blueskyPost: true };
    await route.fulfill({ response: res, json });
  });
  await page.evaluate(() => {
    const raw = localStorage.getItem('skyreader-auth');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    parsed.user.handle = 'reader.example.com';
    parsed.user.displayName = 'A. Reader';
    localStorage.setItem('skyreader-auth', JSON.stringify(parsed));
  });
}

export async function settle(page: Page, ms = 400) {
  await page.evaluate(() => document.fonts.ready);
  // Dev builds point public link pages at the local linkblog-site; show what
  // production shows.
  await page.evaluate(() => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let t: Node | null;
    while ((t = w.nextNode())) {
      if (t.textContent?.includes('127.0.0.1:5175/link/'))
        t.textContent = t.textContent.replace(/(https?:\/\/)?127\.0\.0\.1:5175\/link\//g, 'read.skyreader.app/');
    }
  });
  await page.waitForTimeout(ms);
}

export async function shot(page: Page, name: string) {
  await settle(page);
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: 'disabled' });
}

/** The region spanning `first` through `last`, padded. */
export async function shootRegion(page: Page, first: Locator, last: Locator, name: string, pad = 24) {
  await settle(page);
  const a = await first.boundingBox();
  const b = await last.boundingBox();
  if (!a || !b) throw new Error(`Cannot measure region for ${name}`);
  const vp = page.viewportSize()!;
  const x = Math.max(0, Math.min(a.x, b.x) - pad);
  const y = Math.max(0, Math.min(a.y, b.y) - pad);
  const right = Math.min(vp.width, Math.max(a.x + a.width, b.x + b.width) + pad);
  const bottom = Math.min(vp.height, Math.max(a.y + a.height, b.y + b.height) + pad);
  await page.screenshot({
    path: join(OUT, `${name}.png`),
    animations: 'disabled',
    clip: { x, y, width: right - x, height: bottom - y },
  });
}

export async function openSaved(page: Page, uri: string) {
  await page.goto(`/saved?read=${encodeURIComponent(uri)}`);
  const reader = page.locator('.reader-overlay');
  await reader.locator('.reader-body').waitFor({ timeout: 15_000 });
  return reader;
}

export async function clipShot(page: Page, name: string, clip: { x: number; y: number; width: number; height: number }) {
  await settle(page);
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: 'disabled', clip });
}

/** Drag-select `phrase` inside `el` with the real mouse. */
export async function dragSelect(page: Page, el: Locator, phrase: string) {
  const r = await el.evaluate((node, phrase) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let t: Node | null;
    while ((t = walker.nextNode())) {
      const i = t.textContent!.indexOf(phrase);
      if (i < 0) continue;
      const a = document.createRange();
      a.setStart(t, i);
      a.setEnd(t, i + 1);
      const b = document.createRange();
      b.setStart(t, i + phrase.length - 1);
      b.setEnd(t, i + phrase.length);
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return { x1: ra.left + 1, y1: ra.top + ra.height / 2, x2: rb.right - 1, y2: rb.top + rb.height / 2 };
    }
    return null;
  }, phrase);
  if (!r) throw new Error(`phrase not found: ${phrase}`);
  await page.mouse.move(r.x1, r.y1);
  await page.mouse.down();
  await page.mouse.move((r.x1 + r.x2) / 2, r.y2, { steps: 5 });
  await page.mouse.move(r.x2, r.y2, { steps: 5 });
  await page.mouse.up();
}
