import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { cleanupFeedItems, seedFeedItems, seedSubscription } from './seed';

/** Feeds in the new desktop design: sites as cards on the ground, the list as a page. */
const HOUR = 60 * 60 * 1000;
const SITES = ['Field notes', 'The Daily Example', 'Harbor news', 'Small rivers'];
const feed = (i: number) => `https://ground-${i}.example.com/feed.xml`;

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ testUser }) => {
  for (const [i, title] of SITES.entries()) {
    await seedSubscription(testUser, { feedUrl: feed(i), title });
    // The first is the tallest, so what lies under it starts lower than its neighbours.
    const posts = Array.from({ length: i === 0 ? 3 : 1 }, (_, n) => ({
      guid: `post-${i}-${n}`,
      title: `${title}, part ${n + 1}`,
      publishedAt: new Date(Date.now() - (i * 10 + n + 1) * HOUR).toISOString(),
    }));
    await seedFeedItems(feed(i), posts, { title });
  }
});

test.afterEach(() => Promise.all(SITES.map((_, i) => cleanupFeedItems(feed(i)))));

async function openFeeds(page: Page, feedsBySite: boolean) {
  await page.addInitScript((bySite) => {
    localStorage.setItem('skyreader-preferences', JSON.stringify({ feedsBySite: bySite }));
  }, feedsBySite);
  await page.goto('/feeds');
}

test('sites are cards on the ground, newest first across the page', async ({
  authedPage: page,
}) => {
  await openFeeds(page, true);
  const cards = page.locator('[data-site]');
  await expect(cards).toHaveCount(4);
  await expect(page.locator('.shell-card')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await expect
    .poll(async () => {
      const [a, b, c, d] = await Promise.all([0, 1, 2, 3].map((i) => cards.nth(i).boundingBox()));
      if (!a || !b || !c || !d) return null;
      const under = [a, b, c].find((above) => above.x === d.x);
      return {
        oneRow: a.y === b.y && b.y === c.y && a.x < b.x && b.x < c.x,
        // Under a card, and clear of it.
        packed: !!under && d.y >= under.y + under.height + 15 && d.y <= under.y + under.height + 21,
      };
    })
    .toEqual({ oneRow: true, packed: true });
  await expect(cards.nth(0)).toHaveAccessibleName('Field notes');
  await expect(cards.nth(3)).toHaveAccessibleName('Small rivers');
});

test('a post opens from its card and closes back to it', async ({ authedPage: page }) => {
  await openFeeds(page, true);
  // Short enough to scroll: the cards are another width behind the reader.
  await page.setViewportSize({ width: 1100, height: 320 });
  await expect(page.locator('[data-site]')).toHaveCount(4);
  const pane = page.locator('#app-scroll');
  const before = await pane.evaluate((el) => {
    el.scrollTop = 60;
    return el.scrollTop;
  });
  expect(before).toBe(60);
  await page.locator('[data-post] .title', { hasText: 'Harbor news, part 1' }).click();
  await expect(page).toHaveURL(/read=/);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-site]')).toHaveCount(4);
  await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(before);
});

test('the list says Unread or All in its bar', async ({ authedPage: page }) => {
  await openFeeds(page, false);
  const show = page.getByRole('group', { name: 'Posts to show' });
  await expect(show.getByRole('button', { name: 'All' })).toBeVisible();
  await expect(page.getByText('Field notes, part 1', { exact: true })).toBeVisible();
  await expect(page.locator('.shell-card')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await show.getByRole('button', { name: 'All' }).click();
  await expect(show.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  await expect(show.getByRole('button', { name: 'Unread' })).toHaveAttribute(
    'aria-pressed',
    'false'
  );

  // Sites have their own say in what shows.
  await page.getByRole('button', { name: 'Sites view' }).click();
  await expect(show).toHaveCount(0);
});

test('someone new to this browser signs in to Feeds by site', async ({ authedPage: page }) => {
  // Back to a browser nobody has used, but for the session that sign-in just set.
  await page.goto('/terms');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/auth/callback?returnUrl=/feeds');
  await expect(page).toHaveURL(/\/feeds$/);
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('skyreader-preferences') ?? '{}').feedsBySite
      )
    )
    .toBe(true);
});
