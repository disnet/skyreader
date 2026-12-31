import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  cleanupFeedItems,
  seedChannel,
  seedFeedItems,
  seedSavedArticle,
  seedSubscription,
  type TestUser,
} from './seed';

/** The new design's keys: `g` and a letter for a place, `[` and `]` sideways, and the reader's own. */
const FEED = 'https://keys.example/feed.xml';
test.afterEach(() => cleanupFeedItems(FEED));
test.use({ viewport: { width: 1440, height: 900 } });

const PIECES = ['First Piece', 'Second Piece', 'Third Piece'];
const urlOf = (title: string) => `https://${title.toLowerCase().replace(' ', '-')}.example/essay`;
const body = (title: string) =>
  Array.from({ length: 30 }, (_, n) => `<p>Paragraph ${n} of “${title}”, an essay.</p>`).join('');

async function seedPieces(user: TestUser) {
  for (const title of PIECES) {
    await seedSavedArticle(user, {
      url: urlOf(title),
      title,
      domain: new URL(urlOf(title)).host,
      contentType: 'article',
      content: body(title),
      wordCount: 900,
    });
  }
}

const title = (page: Page) => page.locator('.reader-overlay:visible .reader-title');
const beside = (page: Page) => page.getByRole('region', { name: /beside your page$/ });
const card = (page: Page, name: string) =>
  page.locator('#app-scroll .bookmark-card', { hasText: name });
async function open(page: Page, name: string) {
  await card(page, name).locator('.bookmark-content').click();
  await expect(title(page)).toHaveText(name);
}
async function go(page: Page, letter: string) {
  await page.keyboard.press('g');
  await page.keyboard.press(letter);
}

test('g and a letter opens a place, and the bar shows the letters', async ({
  authedPage: page,
}) => {
  await page.goto('/home');
  const bar = page.getByRole('navigation', { name: 'Places' });
  await expect(bar).toBeVisible();
  await page.keyboard.press('g');
  await expect(bar.locator('kbd')).toHaveText(['H', 'F', 'Q', 'S']);
  await page.keyboard.press('s');
  await expect(page).toHaveURL(/\/shelf$/);
  await expect(bar.locator('kbd')).toHaveCount(0);
  for (const [letter, url] of [
    ['q', /\/saved$/],
    ['f', /\/feeds$/],
    ['Shift+H', /\/highlights$/],
    ['d', /\/discover$/],
    [',', /\/settings$/],
    ['h', /\/home$/],
  ] as const) {
    await go(page, letter);
    await expect(page).toHaveURL(url);
  }
  // The old numbers are gone, and so is a letter with no place.
  await page.keyboard.press('2');
  await go(page, 'z');
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/\/home$/);
});

test('while reading, a place opens beside the page, and the letter is not the reader’s', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPieces(testUser);
  await page.goto('/saved');
  await open(page, 'Second Piece');
  await go(page, 's');
  await expect(beside(page)).toHaveAccessibleName(/^Shelf/);
  await expect(title(page)).toHaveText('Second Piece');
  await go(page, 'q');
  await expect(beside(page)).toHaveAccessibleName(/^Queue/);
  // The keys go on in the list, from the piece being read.
  await expect(beside(page).locator('.row[aria-current="true"]')).toBeFocused();
  await go(page, 'q');
  await expect(beside(page)).toHaveCount(0);
  await expect(title(page)).toHaveText('Second Piece');
});

test('the list has the keys before its rows are in, in full screen too, and not behind a dialog', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPieces(testUser);
  await seedSubscription(testUser, { feedUrl: FEED, title: 'Keys' });
  await seedFeedItems(FEED, [{ guid: 'keys-1', title: 'A post' }]);
  await page.goto('/saved');
  await open(page, 'Second Piece');
  await page.keyboard.press('f');
  await expect(page.locator('body')).toHaveClass(/reader-full/);
  await go(page, 'f');
  await expect(beside(page)).toBeFocused();
  await expect(page.locator('body')).not.toHaveClass(/reader-full/);
  await expect(beside(page).locator('.row').first()).toBeVisible();
  await page.keyboard.press('j');
  await expect(beside(page).locator('.row').first()).toBeFocused();
  await expect(title(page)).toHaveText('Second Piece');

  await page.keyboard.press('a');
  const dialog = page.locator('.modal-backdrop');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button').first().focus();
  await go(page, 'q');
  await expect(beside(page)).toHaveAccessibleName(/^Feeds/);
  await expect(dialog).toBeVisible();
});

test('[ and ] go along the Desk, and p pins and unpins', async ({ authedPage: page, testUser }) => {
  await seedPieces(testUser);
  await page.goto('/saved');
  const pin = page.locator('.reader-overlay:visible .desk-pin');
  await open(page, 'First Piece');
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('p');
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(title(page)).toHaveCount(0);
  await open(page, 'Second Piece');
  await expect(page.locator('[data-spine]')).toHaveCount(1);

  await page.keyboard.press(']');
  await expect(title(page)).toHaveText('First Piece');
  // The end of the row: nothing further along.
  await page.keyboard.press(']');
  await page.waitForTimeout(300);
  await expect(title(page)).toHaveText('First Piece');
  await page.keyboard.press('[');
  await expect(title(page)).toHaveText('Second Piece');
  await page.keyboard.press('p');
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
});

test('o opens the original of the piece being read, and m leaves the Queue alone', async ({
  authedPage: page,
  testUser,
  context,
}) => {
  await seedPieces(testUser);
  await context.route(/\.example\//, (route) => route.fulfill({ body: 'the original' }));
  await page.goto('/saved');
  await expect(card(page, 'Second Piece')).toBeVisible();
  await open(page, 'Second Piece');
  await page.keyboard.press('m');
  await page.keyboard.press('p');
  await page.keyboard.press('Escape');
  await expect(title(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(card(page, 'Second Piece')).toBeVisible();

  // From Home there's no list behind it to ask.
  await go(page, 'h');
  // A piece pressed just as Home opens sometimes doesn't.
  await expect(async () => {
    await page.locator('[data-lies]', { hasText: 'Second Piece' }).first().click({ timeout: 1000 });
    await expect(title(page)).toHaveText('Second Piece', { timeout: 2000 });
  }).toPass();
  const opened = context.waitForEvent('page');
  await page.keyboard.press('o');
  expect((await opened).url()).toBe(urlOf('Second Piece'));
});

test('a key in the reader never acts on the post selected behind it', async ({
  authedPage: page,
  testUser,
}) => {
  await seedSubscription(testUser, { feedUrl: FEED, title: 'Keys' });
  await seedFeedItems(
    FEED,
    [1, 2].map((n) => ({ guid: `keys-${n}`, title: `Post ${n}`, content: body(`Post ${n}`) }))
  );
  await page.goto('/feeds');
  await expect(page.getByText('Post 2').first()).toBeVisible();
  await page.keyboard.press('j');
  await page.keyboard.press('f');
  await expect(title(page)).toHaveText('Post 1');
  await page.keyboard.press('Shift+S');
  await page.waitForTimeout(300);
  await expect(page.locator('.composer, .composer-minibar')).toHaveCount(0);
});

test('/ searches over a piece from the Queue, on any plan', async ({
  authedPage: page,
  testUser,
}) => {
  await seedPieces(testUser);
  await page.goto('/saved');
  await open(page, 'Second Piece');
  await page.keyboard.press('/');
  await expect(page.getByRole('dialog', { name: 'Search' }).getByRole('searchbox')).toBeFocused();
});

test('[ and ] step through the tabs of Feeds', async ({ authedPage: page, testUser }) => {
  await seedSubscription(testUser, { feedUrl: FEED, title: 'Keys' });
  await seedFeedItems(FEED, [{ guid: 'keys-1', title: 'A post' }]);
  const uuids = ['one', 'two'].map((_, i) => `0000000${i}-1111-4111-8111-111111111111`);
  for (const [i, uuid] of uuids.entries()) {
    await seedChannel(testUser, { uuid, name: `Channel ${i}`, config: {}, position: i });
  }
  await page.goto('/feeds');
  await expect(page.locator('[data-channel-uuid]')).toHaveCount(2);
  for (const [key, url] of [
    [']', new RegExp(`view=${uuids[0]}`)],
    [']', new RegExp(`view=${uuids[1]}`)],
    [']', /\/feeds$/],
    ['[', new RegExp(`view=${uuids[1]}`)],
  ] as const) {
    await page.keyboard.press(key);
    await expect(page).toHaveURL(url);
  }
  await go(page, 'h');
  await expect(page).toHaveURL(/\/home$/);
  await page.keyboard.press(']');
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/\/home$/);
});

test('? starts with the page it is asked on', async ({ authedPage: page, testUser }) => {
  await seedPieces(testUser);
  await page.goto('/saved');
  await expect(card(page, 'First Piece')).toBeVisible();
  const first = page.locator('.modal-backdrop h3').first();
  await page.keyboard.press('?');
  await expect(first).toHaveText('In the Queue');
  await page.keyboard.press('Escape');
  await open(page, 'First Piece');
  await page.keyboard.press('?');
  await expect(first).toHaveText('In the reader');
});

test.describe('the old design', () => {
  test.use({ oldDesign: true });

  test('keeps its numbers, and [ and ] go through its sources', async ({
    authedPage: page,
    testUser,
  }) => {
    for (const name of ['A', 'B']) {
      await seedSubscription(testUser, { feedUrl: `${FEED}?${name}`, title: `Source ${name}` });
    }
    await page.goto('/feeds');
    // Until the sources are in, there's nothing to go to.
    await expect(async () => {
      if (!page.url().includes('feed=')) await page.keyboard.press(']');
      await expect(page).toHaveURL(/feed=\d+/, { timeout: 500 });
    }).toPass();
    const first = page.url();
    await page.keyboard.press(']');
    await expect(page).not.toHaveURL(first);
    await page.keyboard.press('[');
    await expect(page).toHaveURL(first);
    await page.keyboard.press('2');
    await expect(page).toHaveURL(/\/saved$/);
    await page.keyboard.press('g');
    await expect(page.getByPlaceholder('Quick switch...')).toBeVisible();
  });
});
