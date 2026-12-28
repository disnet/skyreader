import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { cleanupFeedItems, seedChannel, seedFeedItems, seedSubscription } from './seed';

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
  await page.setViewportSize({ width: 1280, height: 900 });
  await openFeeds(page, true);
  const cards = page.locator('[data-site]');
  await expect(cards).toHaveCount(4);
  await expect(page.locator('.shell-page')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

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

test('Feeds says how it is shown, and what the list shows', async ({ authedPage: page }) => {
  await openFeeds(page, false);
  const shown = page.getByRole('button', { name: /^Showing / });
  await expect(page.getByText('Field notes, part 1', { exact: true })).toBeVisible();
  await expect(page.locator('.shell-page')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await expect(shown).toContainText('Unread');
  await shown.click();
  await page.getByRole('radio', { name: 'All', exact: true }).click();
  await expect(shown).toContainText('All');
  await page.keyboard.press('Escape');

  // The switch stays under the pointer from one to the next.
  const view = page.getByRole('group', { name: 'View' });
  const right = async () => {
    const box = (await view.boundingBox())!;
    return Math.round(box.x + box.width);
  };
  const before = await right();
  await view.getByRole('button', { name: 'Sites view' }).click();
  await expect(page.locator('[data-site]')).toHaveCount(4);
  expect(await right()).toBe(before);
  // Sites have their own say in what shows.
  await expect(shown).toHaveCount(0);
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

test('the first tab opens the sources: find one, read it, and back to all', async ({
  authedPage: page,
}) => {
  await openFeeds(page, true);
  const opens = page.getByRole('button', { name: 'Choose a source' });
  const panel = page.getByRole('dialog', { name: 'Sources' });
  await opens.click();
  const find = panel.getByRole('textbox', { name: 'Find a source' });
  await expect(find).toBeFocused();
  await expect(panel.locator('.feed-item')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(opens).toBeFocused();

  await opens.click();
  await find.fill('harb');
  await expect(panel.locator('.feed-item')).toHaveCount(1);
  await find.press('Enter');
  await expect(page).toHaveURL(/feed=/);
  await expect(panel).toHaveCount(0);
  const current = page.locator('.feed-tabs [aria-current]');
  await expect(current).toContainText('Harbor news');
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor news' })).toBeAttached();
  await page.getByRole('link', { name: 'Back to all sources' }).click();
  await expect(page).toHaveURL(/\/feeds$/);
  await expect(current).toContainText('All sources');
});

test('sites are arranged from the sources, whichever way Feeds is shown', async ({
  authedPage: page,
}) => {
  await openFeeds(page, false);
  await page.getByRole('button', { name: 'Choose a source' }).click();
  await page.getByRole('button', { name: 'Arrange sites' }).click();
  await expect(page.getByRole('heading', { name: 'Your sites' })).toBeVisible();
  await expect(page.locator('[data-site-name]')).toHaveCount(4);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('[data-site]')).toHaveCount(4);
});

test('a source is edited or left from the list of them', async ({ authedPage: page }) => {
  await openFeeds(page, true);
  const row = page.locator('.panel .feed-item', { hasText: 'Small rivers' });
  await page.getByRole('button', { name: 'Choose a source' }).click();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByRole('dialog')).toContainText('Small rivers');
  await page.keyboard.press('Escape');

  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Choose a source' }).click();
  await row.hover();
  await row.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Unsubscribe' }).click();
  await expect(page.locator('[data-site]')).toHaveCount(3);
});

test('leaving a source keeps the channel being read', async ({ authedPage: page, testUser }) => {
  const config = { mode: 'feed', sourceMode: 'all', sourceKeys: [], readFilter: 'all' };
  await seedChannel(testUser, { uuid: `keep-${testUser.did}`, name: 'Kept', config });
  await openFeeds(page, false);
  await page.getByRole('link', { name: 'Kept' }).click();
  await expect(page).toHaveURL(/view=/);

  // One menu at a time.
  await page.getByRole('button', { name: /^Showing / }).click();
  await expect(page.getByRole('dialog', { name: 'Filter' })).toBeVisible();
  await page.getByRole('button', { name: 'Choose a source' }).click();
  await expect(page.getByRole('dialog', { name: 'Filter' })).toHaveCount(0);

  const rows = page.locator('.panel .feed-item');
  await rows.filter({ hasText: 'Small rivers' }).click({ button: 'right' });
  // Escape closes the menu alone.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem')).toHaveCount(0);
  await expect(rows).toHaveCount(4);
  await rows.filter({ hasText: 'Small rivers' }).click({ button: 'right' });
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('menuitem', { name: 'Unsubscribe' }).click();
  await expect(page.getByText('Small rivers, part 1', { exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/view=/);
});

test('channels that do not fit go under More, but never the open one', async ({
  authedPage: page,
  testUser,
}) => {
  const names = Array.from({ length: 9 }, (_, i) => `A channel called number ${i + 1}`);
  for (const [position, name] of names.entries()) {
    const config = { mode: 'feed', sourceMode: 'all', sourceKeys: [], readFilter: 'all' };
    await seedChannel(testUser, {
      uuid: `more-${position}-${testUser.did}`,
      name,
      config,
      position,
    });
  }
  await openFeeds(page, false);
  const tabs = page.locator('.feed-tabs [data-channel-uuid]:not(.under)');
  const more = page.getByRole('button', { name: 'More channels' });
  await expect(more).toBeVisible();
  // The counts come in after the names, and make the tabs wider.
  await expect(tabs.first().locator('.count')).toBeVisible();
  const shown = await tabs.count();
  expect(shown).toBeGreaterThan(1);
  expect(shown).toBeLessThan(9);

  await more.click();
  await expect(page.getByRole('menuitem')).toHaveCount(9 - shown);
  await page.getByRole('menuitem', { name: names[8] }).click();
  await expect(page).toHaveURL(/view=/);
  await expect(page.locator('.feed-tabs [aria-current]')).toContainText(names[8]);
  await expect(page.getByRole('link', { name: names[8] })).toBeVisible();

  // Moving it goes past the ones under More, so the move shows.
  const order = page.locator('.feed-tabs [data-channel-uuid]:not(.under)');
  const last = await order.count();
  await page.getByRole('button', { name: `Change ${names[8]}` }).click();
  await page.getByRole('menuitem', { name: 'Move left' }).click();
  await expect(order.nth(last - 2)).toContainText(names[8]);
  await page.keyboard.press('Escape');

  // Nothing in the row runs into what's across from it, at any width, and offline too.
  await page.context().setOffline(true);
  await expect(page.locator('.feed-tabs')).toContainText('Offline');
  for (const width of [860, 900, 1150, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(async () => {
        const end = (await page.getByRole('button', { name: 'New channel' }).boundingBox())!;
        const tools = (await page.locator('.feed-tabs .tools').boundingBox())!;
        return end.x + end.width <= tools.x;
      })
      .toBe(true);
  }
});
