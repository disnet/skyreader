import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  cleanupFeedItems,
  seedFeedItems,
  seedFollowLinks,
  seedItemLabel,
  seedSavedArticle,
  seedShelfCollection,
  seedSubscription,
  type TestUser,
} from './seed';

/**
 * A place beside the page (the new desktop design): while reading, the bar opens
 * Feeds, Queue or Shelf as a narrow list, and what's chosen there
 * takes the page's place.
 */
const FEED = 'https://beside.example/feed.xml';
test.afterEach(() => cleanupFeedItems(FEED));

const body = (title: string) =>
  Array.from({ length: 40 }, (_, n) => `<p>Paragraph ${n} of “${title}”, an essay.</p>`).join('');

async function seedPiece(user: TestUser, title: string) {
  const url = `https://${title.toLowerCase().replace(/\W+/g, '-')}.example/essay`;
  const rkey = await seedSavedArticle(user, {
    url,
    title,
    domain: new URL(url).host,
    contentType: 'article',
    content: body(title),
    wordCount: 900,
  });
  return { url, rkey };
}

async function goto(page: Page, path: string) {
  await page.goto(path);
}

const reader = (page: Page) => page.locator('.reader-overlay');
const title = (page: Page) => reader(page).locator('.reader-title');
const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });
const place = (page: Page, name: string) => places(page).getByRole('link', { name });
const beside = (page: Page) => page.getByRole('region', { name: /beside your page$/ });
const row = (page: Page, name: string | RegExp) => beside(page).getByRole('button', { name });

async function openCard(page: Page, name: string) {
  await page
    .locator('#app-scroll .bookmark-card', { hasText: name })
    .locator('.bookmark-content')
    .click();
  await expect(title(page)).toHaveText(name);
}

test.describe('A place beside the page', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the Queue stands beside the page, and what is chosen there takes its place', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'First Piece');
    await seedPiece(testUser, 'Second Piece');
    await goto(page, '/saved');
    await openCard(page, 'First Piece');
    await expect(beside(page)).toHaveCount(0);

    await place(page, 'Queue').click();
    await expect(title(page)).toHaveText('First Piece');
    await expect(row(page, /^First Piece/)).toHaveAttribute('aria-current', 'true');
    // Beside it, not over it, with nothing between them.
    const overlap = () =>
      page.evaluate(() => {
        const right = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        return right('.reader-sheet').left - right('.place-list').right;
      });
    await expect.poll(overlap).toBe(20);

    await row(page, /^Second Piece/).click();
    await expect(title(page)).toHaveText('Second Piece');
    await expect(row(page, /^Second Piece/)).toHaveAttribute('aria-current', 'true');
    // Looking through the list keeps nothing: the page before made way.
    await expect(page.locator('[data-spine]')).toHaveCount(0);

    // The list's own keys, which leave the page be.
    await row(page, /^Second Piece/).focus();
    await page.keyboard.press('j');
    await expect(row(page, /^First Piece/)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(beside(page)).toHaveCount(0);
    await expect(title(page)).toHaveText('Second Piece');
    await page.keyboard.press('Escape');
    await expect(reader(page)).toHaveCount(0);
    // With no page open, the bar goes to places again.
    await place(page, 'Shelf').click();
    await expect(page).toHaveURL(/\/shelf/);
  });

  test('a collection opens in the list, and a highlight opens its piece there', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Open Piece');
    const other = await seedPiece(testUser, 'Other Piece');
    await seedShelfCollection(testUser, {
      id: 'rivers',
      name: 'Rivers',
      position: 0,
      items: [other.rkey],
    });
    await seedItemLabel(testUser, {
      itemKey: `at://${testUser.did}/app.skyreader.feed.saved/${other.rkey}`,
      itemType: 'saved',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'hl-1',
            selector: { type: 'TextQuoteSelector', exact: 'Paragraph 30 of “Other Piece”' },
            createdAt: Date.now(),
          },
        ],
      }),
    });
    await goto(page, '/saved');
    await openCard(page, 'Open Piece');
    await place(page, 'Shelf').click();
    await row(page, /^Rivers/).click();
    await expect(row(page, /^Other Piece/)).toBeVisible();
    await expect(row(page, /^Open Piece/)).toHaveCount(0);
    // Out of the collection, still in the list.
    await page.keyboard.press('Escape');
    await expect(row(page, /^Rivers/)).toBeFocused();

    await beside(page).getByRole('link', { name: 'Highlights' }).click();
    await row(page, /Paragraph 30 of/).click();
    await expect(title(page)).toHaveText('Other Piece');
    await expect(
      reader(page).locator('.reader-body p', { hasText: 'Paragraph 30 of' })
    ).toBeInViewport();

    // The bar's Shelf is its collections again.
    await place(page, 'Queue').click();
    await place(page, 'Shelf').click();
    await expect(row(page, /^Rivers/)).toBeVisible();
  });

  test('a post opened from the list in Feeds brings the list along', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedSubscription(testUser, { title: 'Field notes', feedUrl: FEED });
    await seedFeedItems(
      FEED,
      ['One', 'Two', 'Three'].map((t, i) => ({
        guid: `beside-${t}`,
        title: `Post ${t}`,
        url: `https://beside.example/${t}`,
        content: body(t),
        publishedAt: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
      }))
    );
    await goto(page, '/feeds');
    await expect(page.getByRole('link', { name: 'Post One' })).toBeVisible();
    await page.keyboard.press('j');
    await page.keyboard.press('f');
    await expect(title(page)).toHaveText('Post One');
    await expect(beside(page).getByRole('heading', { name: 'Unread' })).toBeVisible();
    await row(page, /^Post Two/).click();
    await expect(title(page)).toHaveText('Post Two');
    // Read now, and still there.
    await expect(row(page, /^Post Two/)).toHaveClass(/read/);
    await expect(beside(page).locator('.row')).toHaveCount(3);
    // Any other key is for the open page, not what was opened from the feed.
    const saving = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().includes('/api/saved')
    );
    await row(page, /^Post Two/).focus();
    await page.keyboard.press('s');
    expect((await saving).postData()).toContain('Post Two');
  });

  test('a link that is slow to open does not take over from what was opened since', async ({
    authedPage: page,
    testUser,
  }) => {
    await seedPiece(testUser, 'Queued Piece');
    await seedFollowLinks(
      testUser,
      ['Quick', 'Slow'].map((name, i) => ({
        url: `https://links.example/${name}/`,
        sharerDid: 'did:plc:sam',
        sharerName: 'Sam',
        title: `${name} Link`,
        ageMs: (i + 1) * 3_600_000,
      }))
    );
    let answerSlow = () => {};
    await page.route('**/api/extract', async (route) => {
      const name = route.request().postData()!.includes('Slow') ? 'Slow' : 'Quick';
      if (name === 'Slow') await new Promise<void>((done) => (answerSlow = done));
      await route.fulfill({ json: { title: `${name} Link`, content: body(name) } });
    });
    await goto(page, '/following');
    await expect(page.getByText('Quick Link').first()).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('j');
    await page.keyboard.press('f');
    await expect(title(page)).toHaveText('Quick Link');
    await expect(row(page, /^Quick Link/)).toHaveAttribute('aria-current', 'true');

    const asked = page.waitForRequest('**/api/extract');
    await row(page, /^Slow Link/).click();
    await asked;
    await place(page, 'Queue').click();
    await row(page, /^Queued Piece/).click();
    await expect(title(page)).toHaveText('Queued Piece');
    const answered = page.waitForResponse('**/api/extract');
    answerSlow();
    await answered;
    await page.waitForTimeout(300);
    await expect(title(page)).toHaveText('Queued Piece');
  });

  test('notes keep their place beside the page as the list comes and goes', async ({
    authedPage: page,
    testUser,
  }) => {
    const { rkey } = await seedPiece(testUser, 'Noted Piece');
    await seedItemLabel(testUser, {
      itemKey: `at://${testUser.did}/app.skyreader.feed.saved/${rkey}`,
      itemType: 'saved',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'hl-noted',
            selector: { type: 'TextQuoteSelector', exact: 'Paragraph 3 of “Noted Piece”' },
            note: 'Keep this one',
            createdAt: Date.now(),
          },
        ],
      }),
    });
    await goto(page, '/saved');
    await openCard(page, 'Noted Piece');
    const note = reader(page).getByText('Keep this one');
    const before = await note.boundingBox();
    await place(page, 'Queue').click();
    await expect(beside(page)).toBeVisible();
    await expect
      .poll(async () => {
        const at = await note.boundingBox();
        return !!at && at.x > before!.x && at.x + at.width <= 1440 - 24;
      })
      .toBe(true);
    await place(page, 'Queue').click();
    await expect(beside(page)).toHaveCount(0);
    await expect.poll(async () => (await note.boundingBox())?.x).toBe(before!.x);
  });

  test('a window too narrow for both goes to the place', async ({ authedPage: page, testUser }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await seedPiece(testUser, 'Lone Piece');
    await goto(page, '/saved');
    await openCard(page, 'Lone Piece');
    await place(page, 'Shelf').click();
    await expect(page).toHaveURL(/\/shelf/);
    await expect(reader(page)).toHaveCount(0);
  });
});
