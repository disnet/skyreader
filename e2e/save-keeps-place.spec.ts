import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { liftPage } from './phone-reader';
import {
  cleanupFeedItems,
  seedFeedItems,
  seedSavedArticle,
  seedSubscription,
  type TestUser,
} from './seed';

// Saving a feed article from inside the reader reads its text again, and often
// swaps the feed's excerpt for the page's full text. Neither may move the reader.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const FEED_URL = 'https://example.com/save-keeps-place.xml';
const TITLE = 'A Post Read To Its End';

const paragraphs = (from: number, to: number) =>
  Array.from(
    { length: to - from },
    (_, i) => `<p>Paragraph ${from + i}: ${'long enough to be scrolled past. '.repeat(5)}</p>`
  ).join('');

const overlay = (page: Page) => page.locator('.reader-overlay');
const end = (page: Page) => page.getByRole('group', { name: 'Done reading' });
const saveButton = (page: Page) => end(page).getByRole('button', { name: 'Save', exact: true });
const savedButton = (page: Page) => end(page).getByRole('button', { name: 'Saved', exact: true });
const scrollTop = (page: Page) => overlay(page).evaluate((el) => Math.round(el.scrollTop));
/** How far down the screen a paragraph starts. */
const topOf = (page: Page, n: number) =>
  page
    .locator('.reader-body p', { hasText: `Paragraph ${n}:` })
    .evaluate((el) => Math.round(el.getBoundingClientRect().top));

/** Opens the post, whose page has `extracted` as its text (none: it can't be read). */
async function open(page: Page, user: TestUser, extracted: string | null) {
  await seedSubscription(user, { feedUrl: FEED_URL, title: 'Long Posts' });
  await seedFeedItems(
    FEED_URL,
    [
      {
        guid: 'read-to-its-end',
        url: 'https://example.com/read-to-its-end',
        title: TITLE,
        summary: 'A short summary of it.',
        content: paragraphs(0, 30),
      },
    ],
    { title: 'Long Posts', siteUrl: 'https://example.com' }
  );
  await page.route('**/api/extract', (route) =>
    extracted
      ? route.fulfill({
          json: { title: TITLE, content: extracted, wordCount: 3000, domain: 'example.com' },
        })
      : route.fulfill({ status: 502, json: { error: 'No' } })
  );
  // These sessions can't write a save's record.
  await page.route('**/api/saved', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const { rkey } = route.request().postDataJSON();
    return route.fulfill({
      json: { rkey, uri: `at://${user.did}/app.skyreader.feed.saved/${rkey}` },
    });
  });
  // As in Safari, which doesn't hold the text in place by itself.
  await page.addInitScript(() =>
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '* { overflow-anchor: none !important; }';
      document.head.append(style);
    })
  );
  await page.goto('/feeds?read=read-to-its-end');
  await expect(page.locator('.reader-body p').nth(29)).toBeAttached({ timeout: 15_000 });
  await page.waitForTimeout(500); // the place is restored on opening
}

const reachedServer = (page: Page) =>
  page.waitForResponse((r) => r.url().includes('/api/saved') && r.request().method() === 'POST');

test.afterEach(() => cleanupFeedItems(FEED_URL));

test('Save under the text keeps the reader at the end', async ({ authedPage: page, testUser }) => {
  await open(page, testUser, null);
  await saveButton(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  const before = await scrollTop(page);
  expect(before).toBeGreaterThan(1500);
  const saved = reachedServer(page);
  await saveButton(page).tap();
  await expect(savedButton(page)).toBeVisible();
  await saved;
  await page.waitForTimeout(500);
  expect(await scrollTop(page)).toBe(before);
});

test('the full text arriving leaves the paragraph being read where it was', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser, `<h2>A heading the feed left out</h2>${paragraphs(0, 80)}`);
  await saveButton(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  const before = await topOf(page, 29);
  await saveButton(page).tap();
  await expect(page.locator('.reader-body p').nth(79)).toBeAttached();
  await expect(page.locator('.reader-body h2')).toBeAttached();
  await page.waitForTimeout(500);
  expect(Math.abs((await topOf(page, 29)) - before)).toBeLessThanOrEqual(2);
});

test('a picture above it that loads late does not push it down', async ({
  authedPage: page,
  testUser,
}) => {
  await page.route('**/late.svg', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"></svg>',
    });
  });
  const picture = '<p><img src="https://example.com/late.svg"></p>';
  await open(page, testUser, paragraphs(0, 25) + picture + paragraphs(25, 80));
  await saveButton(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  const before = await topOf(page, 29);
  await saveButton(page).tap();
  await expect
    .poll(() => page.locator('.reader-body img').evaluate((el) => el.clientHeight))
    .toBeGreaterThan(300);
  await page.waitForTimeout(200);
  expect(Math.abs((await topOf(page, 29)) - before)).toBeLessThanOrEqual(2);
});

test('someone who scrolls on is not pulled back by a late picture', async ({
  authedPage: page,
  testUser,
}) => {
  let send!: () => void;
  const sent = new Promise<void>((resolve) => (send = resolve));
  await page.route('**/late.svg', async (route) => {
    await sent;
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"></svg>',
    });
  });
  const picture = '<p><img src="https://example.com/late.svg"></p>';
  await open(page, testUser, paragraphs(0, 25) + picture + paragraphs(25, 80));
  await saveButton(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await saveButton(page).tap();
  await expect(page.locator('.reader-body p').nth(79)).toBeAttached();
  // As a flick already under way does: no new touch.
  await overlay(page).evaluate((el) => (el.scrollTop += 600));
  const there = await scrollTop(page);
  await page.waitForTimeout(300);
  send();
  await expect
    .poll(() => page.locator('.reader-body img').evaluate((el) => el.clientHeight))
    .toBeGreaterThan(300);
  await page.waitForTimeout(200);
  expect(await scrollTop(page)).toBe(there);
});

test('saving from under the page keeps the place too', async ({ authedPage: page, testUser }) => {
  await open(page, testUser, `<h2>A heading the feed left out</h2>${paragraphs(0, 80)}`);
  await overlay(page).evaluate((el) => (el.scrollTop = 1500));
  await page.waitForTimeout(300);
  await liftPage(page);
  const shown = await page.locator('.reader-body p').evaluateAll((all) => {
    const at = all.findIndex((p) => p.getBoundingClientRect().top > 100);
    return { n: at, top: Math.round(all[at].getBoundingClientRect().top) };
  });
  await page.getByRole('button', { name: /Actions for this piece/ }).tap();
  const ground = page.getByRole('group', { name: 'This piece' });
  await ground.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(ground.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  await expect(page.locator('.reader-body p').nth(79)).toBeAttached();
  await page.getByRole('button', { name: 'Keep reading' }).tap();
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(Math.abs((await topOf(page, shown.n)) - shown.top)).toBeLessThanOrEqual(3);
});

test('the strip under a post says which site it is from, and Save', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser, null);
  await liftPage(page);
  const strip = page.locator('.strip');
  const actions = strip.getByRole('button', { name: 'Long Posts. Actions for this piece' });
  await expect(actions).toHaveText(/^\s*Long Posts\s+(now|\d+\w+)\s*$/);
  await expect(strip.getByRole('button', { name: 'Save', exact: true })).toHaveText('Save');
  // Saved, it still says so: collections are for a piece from the Queue or the Shelf.
  await strip.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(strip.getByRole('button', { name: 'Saved', exact: true })).toHaveText('Saved');
  await expect(actions).toBeVisible();
  await actions.tap();
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
});

test('a post already saved, with a byline, still says its site', async ({
  authedPage: page,
  testUser,
}) => {
  await seedSavedArticle(testUser, {
    url: 'https://example.com/read-to-its-end',
    title: TITLE,
    author: 'Jane Writer',
    source: 'feed',
    itemGuid: 'read-to-its-end',
    domain: 'example.com',
    contentType: 'article',
    content: paragraphs(0, 30),
  });
  await open(page, testUser, null);
  await liftPage(page);
  const strip = page.locator('.strip');
  await expect(strip).toContainText('Long Posts');
  await expect(strip.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
});
