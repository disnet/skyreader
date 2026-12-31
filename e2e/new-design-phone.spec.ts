import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  cleanupFeedItems,
  seedChannel,
  seedFeedItems,
  seedItemLabel,
  seedSavedArticle,
  seedSubscription,
} from './seed';

/**
 * The new design on a phone: the places in a pill at the bottom, the rest at the
 * top right, and the Desk's pieces side by side to swipe through.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const FEED_URL = 'https://example.com/new-design-phone.xml';
const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });
const reader = (page: Page) => page.locator('.reader-overlay');
const noSidewaysScroll = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(0);

const save = (user: Parameters<typeof seedSavedArticle>[0], title: string) =>
  seedSavedArticle(user, {
    url: `https://phone.example/${title.toLowerCase().replace(/\W+/g, '-')}`,
    title,
    domain: 'phone.example',
    contentType: 'article',
    content: '<p>An essay about reading on a small screen.</p>'.repeat(40),
    wordCount: 900,
  });

for (const width of [320, 390, 820]) {
  test(`the pill goes to each place, and none is wider than the screen, at ${width}px`, async ({
    authedPage: page,
    testUser,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await save(testUser, 'A Small Screen');
    await page.goto('/home');
    for (const [name, path] of [
      ['Feeds', '/feeds'],
      ['Queue', '/saved'],
      ['Shelf', '/shelf'],
      ['Home', '/home'],
    ]) {
      const link = places(page).getByRole('link', { name });
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(link).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('button', { name: 'Account and more' })).toBeVisible();
      await expect(page.locator('.sidebar')).toBeHidden();
      await noSidewaysScroll(page);
    }
  });
}

test('what each place opens with is level with the buttons at the top right', async ({
  authedPage: page,
  testUser,
}) => {
  // Five pages loaded afresh.
  test.slow();
  // With nothing saved, Home's first line is the longer "Welcome to Skyreader".
  await save(testUser, 'A Small Screen');
  const middle = async (selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    return box.y + box.height / 2;
  };
  for (const [path, name] of [
    ['/home', '.masthead-text'],
    ['/feeds', 'h1'],
    ['/saved', 'h1'],
    ['/shelf', 'h1'],
    ['/highlights', 'h1'],
  ]) {
    await page.goto(path);
    await expect(page.locator(name)).toBeVisible();
    for (const width of [320, 390, 820]) {
      await page.setViewportSize({ width, height: 800 });
      await expect
        .poll(async () => Math.abs((await middle(name)) - (await middle('.bar-end'))), {
          message: `${path} at ${width}px`,
        })
        .toBeLessThanOrEqual(1);
    }
  }
});

test('the place you are at goes back to its top', async ({ authedPage: page, testUser }) => {
  for (let i = 0; i < 12; i++) await save(testUser, `Piece ${i}`);
  await page.goto('/saved');
  await expect(page.getByText('Piece 0', { exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 500));
  // Scrolling down puts the pill away; back up a little brings it again.
  await expect(page.locator('.mobile-bottom-bar')).toHaveClass(/hidden/);
  await page.evaluate(() => window.scrollTo(0, 400));
  await places(page).getByRole('link', { name: 'Queue' }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test('what was read lies on Home, one piece to a swipe, and + has its own place', async ({
  authedPage: page,
  testUser,
}) => {
  const titles = ['First Piece', 'Second Piece', 'Third Piece'];
  const entries = [];
  for (const title of titles) {
    const key = `at://${testUser.did}/app.skyreader.feed.saved/${await save(testUser, title)}`;
    entries.push({ key, title, source: 'phone.example', progressKeys: [key] });
  }
  await page.addInitScript(
    ([key, stored]) => localStorage.setItem(key, stored),
    [`skyreader-desk:${testUser.did}`, JSON.stringify({ entries, recent: [] })]
  );
  await page.goto('/home');

  const desk = page.getByRole('region', { name: 'Your Desk' });
  // None is closed to a spine: all are pages, the first in view.
  await expect(desk.getByRole('button', { name: /^Read “/ })).toHaveCount(3);
  await expect(desk.getByRole('button', { name: 'Read “First Piece”' })).toBeInViewport();
  // Its text is there, so its save is: before, there's nothing to open.
  await expect(desk.getByRole('button', { name: 'Read “First Piece”' })).toContainText(
    'An essay about reading',
    { timeout: 15_000 }
  );
  await expect(desk.getByRole('button', { name: 'Read “Third Piece”' })).not.toBeInViewport();
  await noSidewaysScroll(page);

  await desk.getByRole('button', { name: 'Find something to read' }).scrollIntoViewIfNeeded();
  await desk.getByRole('button', { name: 'Find something to read' }).click();
  const search = page.getByRole('searchbox', { name: /^Search your saves/ });
  // On the smallest screen too there's room to type, and it's all on the screen.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(search).toBeVisible();
    await expect.poll(async () => (await search.boundingBox())!.width).toBeGreaterThan(110);
    await expect(page.getByRole('dialog', { name: 'Find something to read' })).toBeInViewport({
      ratio: 1,
    });
    await noSidewaysScroll(page);
  }
  await page.keyboard.press('Escape');

  // Reading takes the whole screen, and going back returns to the Desk.
  await desk.getByRole('button', { name: 'Read “First Piece”' }).click();
  await expect(reader(page).locator('.reader-title')).toHaveText('First Piece');
  await expect(page.getByRole('button', { name: 'Account and more' })).toBeHidden();
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
  await expect(desk.getByRole('button', { name: 'Read “First Piece”' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Account and more' })).toBeVisible();
});

test('a tap that closes the search on an empty Desk lands where it was aimed', async ({
  authedPage: page,
  testUser,
}) => {
  await save(testUser, 'A Small Screen');
  await page.goto('/home');
  const all = page.getByRole('link', { name: 'See all' }).first();
  await expect(all).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Find something to read' }).tap();
  await expect(page.getByRole('searchbox', { name: /^Search your saves/ })).toBeVisible();
  await all.tap();
  await expect(page).toHaveURL(/\/saved/);
});

test.describe("the Queue's name", () => {
  test('is a menu of what the Queue shows, and nothing else stands above the list', async ({
    authedPage: page,
    testUser,
  }) => {
    const now = Date.now();
    const seed = (title: string, savedAt: number) =>
      seedSavedArticle(testUser, {
        url: `https://phone.example/${title.toLowerCase().replace(/\W+/g, '-')}`,
        title,
        domain: 'phone.example',
        contentType: 'article',
        savedAt,
      });
    await seed('Older Piece', now - 60_000);
    await seed('Newer Piece', now);
    const finished = await seed('Finished Piece', now);
    await seedItemLabel(testUser, {
      itemKey: `at://${testUser.did}/app.skyreader.feed.saved/${finished}`,
      itemType: 'saved',
      label: 'archived',
    });
    await page.goto('/saved');
    const cards = page.locator('article.bookmark-card');
    await expect(cards.nth(0)).toContainText('Newer Piece');
    await expect(cards).toHaveCount(2);

    // One search, beside the bar.
    await expect(page.getByRole('button', { name: /^Search/ })).toHaveCount(1);
    const name = page.locator('h1').getByRole('button').first();
    await expect(name).toHaveText('Queue');
    await expect(page.locator('.page-title').getByRole('button')).toHaveCount(1);

    await name.click();
    await page.getByRole('menuitem', { name: 'Oldest first' }).click();
    await expect(cards.nth(0)).toContainText('Older Piece');

    await name.click();
    await page.getByRole('menuitem', { name: 'Select', exact: true }).click();
    await expect(page.getByRole('toolbar', { name: 'Selection' })).toBeVisible();
    await name.click();
    await page.getByRole('menuitem', { name: 'Stop selecting' }).click();
    await expect(page.getByRole('toolbar', { name: 'Selection' })).toHaveCount(0);
  });
});

test.describe('Feeds', () => {
  test.beforeEach(async ({ testUser }) => {
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: 'Field notes' });
    await seedFeedItems(FEED_URL, [{ guid: 'phone-1', title: 'A post to read' }]);
  });
  test.afterEach(() => cleanupFeedItems(FEED_URL));

  test('its name opens the sources and channels, and the line under it what is shown', async ({
    authedPage: page,
  }) => {
    await page.goto('/feeds');
    const name = page.locator('h1').getByRole('button');
    await expect(name).toHaveText('Feeds');
    await name.click();
    const sheet = page.locator('.feed-switcher');
    await expect(sheet).toBeVisible();
    // The places are in the pill, not listed again here.
    await expect(sheet.getByText('Highlights', { exact: true })).toHaveCount(0);
    await sheet.locator('button.section-toggle').click();
    await sheet.getByRole('button', { name: /Field notes/ }).click();
    await expect(page).toHaveURL(/feed=/);
    await expect(name).toHaveText('Field notes');

    await page.getByRole('button', { name: 'View options' }).click();
    await expect(page.getByRole('dialog', { name: 'View options' })).toBeVisible();
  });

  test('only an open source can be edited or removed from the menu', async ({
    authedPage: page,
  }) => {
    await page.goto('/feeds');
    const more = page.locator('.page-title').getByRole('button', { name: 'More', exact: true });
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Refresh' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.locator('h1').getByRole('button').click();
    await page.locator('.feed-switcher button.section-toggle').click();
    await page
      .locator('.feed-switcher')
      .getByRole('button', { name: /Field notes/ })
      .click();
    await expect(page).toHaveURL(/feed=/);
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
  });
});

test('a channel of saves has its view options', async ({ authedPage: page, testUser }) => {
  await save(testUser, 'A Long Read');
  const uuid = crypto.randomUUID();
  await seedChannel(testUser, {
    uuid,
    name: 'Long reads',
    config: { mode: 'saved', readFilter: 'unread', sortOrder: 'newest' },
  });
  await page.goto(`/saved?view=${uuid}`);
  await expect(page.locator('h1').getByRole('button')).toHaveText('Long reads');
  await page.getByRole('button', { name: 'View options' }).click();
  await expect(
    page.getByRole('dialog', { name: 'View options' }).getByText('Reading length')
  ).toBeVisible();
});

test('the menus at the top right stay on a small screen, and one held sideways', async ({
  authedPage: page,
}) => {
  const menu = page.locator('.account-menu');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/home');
  await page.getByRole('button', { name: 'Notifications' }).click();
  const panel = (await page.locator('.notif-panel').boundingBox())!;
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(320);
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 740, height: 360 });
  await page.getByRole('button', { name: 'Account and more' }).click();
  const box = (await menu.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(360);
  // Over the pill, where they meet.
  await menu.getByRole('link', { name: 'Feedback' }).click();
  await expect(page).toHaveURL(/\/feedback$/);
});

test('Settings goes back to the old design, on a phone too', async ({ authedPage: page }) => {
  await page.goto('/settings/reading');
  await expect(places(page)).toBeVisible();
  await page.getByRole('checkbox', { name: 'Use the new design' }).click();
  await expect(places(page)).toHaveCount(0);
  await page.goto('/home');
  await expect(page.getByRole('button', { name: 'Switch feed' })).toBeVisible();
});

test('a save swiped left is done, and right goes in a collection', async ({
  authedPage: page,
  testUser,
}) => {
  await save(testUser, 'Swiped Away');
  await page.goto('/saved');
  const card = page.getByRole('button', { name: /Swiped Away/ }).first();
  await expect(card).toBeVisible();
  const swipe = (by: number) =>
    card.evaluate((el, by) => {
      const { x, y } = el.getBoundingClientRect();
      const send = (type: string, dx: number) => {
        const at = new Touch({ identifier: 1, target: el, clientX: x + 150 + dx, clientY: y + 20 });
        const touches = type === 'touchend' ? [] : [at];
        const init = { bubbles: true, cancelable: true, touches, changedTouches: [at] };
        el.dispatchEvent(new TouchEvent(type, init));
      };
      send('touchstart', 0);
      for (let step = 1; step <= 5; step++) send('touchmove', (by * step) / 5);
      send('touchend', by);
    }, by);

  // Not far enough does nothing.
  await swipe(-40);
  await swipe(110);
  const picker = page.getByRole('dialog', { name: /collection/i });
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(card).toBeVisible();

  await swipe(-110);
  await expect(card).toBeHidden();
  await expect(page.getByText("Done. It's on your Shelf")).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(card).toBeVisible();
});
