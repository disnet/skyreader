import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { liftPage } from './phone-reader';
import { seedSavedArticle, seedShelfCollection, type TestUser } from './seed';

// The phone reader's page as a card: it lifts off the ground on the way back up,
// steps back to show the piece's actions, and goes into the corner for the rest.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const TITLE = 'A Page On The Ground';

async function open(page: Page, user: TestUser) {
  await seedSavedArticle(user, {
    url: 'https://example.com/pull-up',
    title: TITLE,
    domain: 'example.com',
    contentType: 'article',
    content: Array.from(
      { length: 40 },
      (_, i) => `<p>Paragraph ${i}: long enough to fill the page and to be scrolled past.</p>`
    ).join(''),
    wordCount: 600,
  });
  await page.goto('/saved');
  await page.locator('.bookmark-title', { hasText: TITLE }).click({ timeout: 15_000 });
  await expect(page.locator('.reader-body p').nth(39)).toBeAttached({ timeout: 15_000 });
}

/** One finger, in steps, as the browser itself sees it (so it scrolls too). */
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y]) => ({ x, y })) });
  await send('touchStart', [from]);
  for (let i = 1; i <= 12; i++) {
    await send('touchMove', [
      [from[0] + ((to[0] - from[0]) * i) / 12, from[1] + ((to[1] - from[1]) * i) / 12],
    ]);
    await page.waitForTimeout(16);
  }
  await send('touchEnd', []);
  await cdp.detach();
}

const overlay = (page: Page) => page.locator('.reader-overlay');
const actions = (page: Page) => page.getByRole('button', { name: /Actions for this piece/ });
const scrollTop = (page: Page) => overlay(page).evaluate((el) => Math.round(el.scrollTop));

test('the lift never touches the scroller, and one drag keeps scrolling through it', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  // It opens on the plain page; a tap on the text brings the controls.
  await page.waitForTimeout(600);
  await expect(page.locator('.strip')).not.toHaveClass(/shown/);
  await liftPage(page);
  await expect(actions(page)).toHaveText(/Add to a collection\s+\d+ min left/);
  // Reading on puts the lift away.
  await drag(page, [200, 650], [200, 150]);
  await expect(page.locator('.strip')).not.toHaveClass(/shown/);
  const before = await scrollTop(page);
  expect(before).toBeGreaterThan(300);

  await drag(page, [200, 200], [200, 480]);
  await expect(page.locator('.strip')).toHaveClass(/shown/);
  // All of the drag scrolled, not only the part before the lift.
  expect(before - (await scrollTop(page))).toBeGreaterThan(220);
  const style = await overlay(page).evaluate((el) => ({
    transform: getComputedStyle(el).transform,
    height: el.clientHeight,
  }));
  expect(style).toEqual({ transform: 'none', height: 844 });
});

test('pulling the strip steps the page back, then on to the corner, and tapping it reads on', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  await overlay(page).evaluate((el) => (el.scrollTop = 500));
  await drag(page, [200, 300], [200, 360]);
  const place = await scrollTop(page);

  await drag(page, [150, 810], [150, 560]);
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit details' })).toBeHidden();
  await drag(page, [150, 780], [150, 480]);
  await expect(page.getByRole('button', { name: 'Edit details' })).toBeVisible();

  await page.getByRole('button', { name: 'Keep reading' }).tap();
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(0);
  expect(await scrollTop(page)).toBe(place);
});

test('files the piece in a collection and makes a new one', async ({
  authedPage: page,
  testUser,
}) => {
  await seedShelfCollection(testUser, { id: '3pullupcoll001', name: 'Slow reading', position: 0 });
  await open(page, testUser);
  await liftPage(page);
  await actions(page).tap();
  const chip = page.getByRole('button', { name: 'Slow reading', exact: true });
  await chip.tap();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'All collections' }).tap();
  await expect(page.getByRole('checkbox', { name: /Slow reading/ })).toBeChecked();
  await page.getByLabel('Find or create a collection').fill('Autumn');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('checkbox', { name: /Autumn/ })).toBeChecked();
  await expect(page.getByLabel('Find or create a collection')).toHaveValue('');

  // Escape goes back a step at a time; the strip names where the piece is.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(0);
  await expect(actions(page)).toContainText('Slow reading, Autumn');
});

test('a flick up is Done, with a way back', async ({ authedPage: page, testUser }) => {
  await open(page, testUser);
  await liftPage(page);
  await actions(page).tap();
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
  await page.waitForTimeout(450); // the page has come to rest
  await drag(page, [195, 400], [195, 200]);
  await expect(overlay(page)).toHaveCount(0);
  const row = page.locator('.bookmark-title', { hasText: TITLE });
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row).toBeVisible();
});

test('leaving while the page flies off still archives it', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  await liftPage(page);
  await page.locator('.strip').getByRole('button', { name: 'Done' }).tap();
  await page.waitForTimeout(150);
  await page.goBack();
  await expect(overlay(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect(page.locator('.bookmark-title', { hasText: TITLE })).toHaveCount(0);
});

test('a second finger during a pull puts the page back', async ({ authedPage: page, testUser }) => {
  await open(page, testUser);
  await overlay(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForTimeout(900);
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  await send('touchStart', [[200, 640]]);
  for (let y = 630; y >= 560; y -= 10) await send('touchMove', [[200, y]]);
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(1);
  await send('touchStart', [
    [200, 560],
    [300, 400],
  ]);
  await send('touchEnd', []);
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(0);
});

test('with a keyboard in Pages, focus and keys stay with what is on the ground', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  await actions(page).press('Enter');
  await expect(page.getByRole('group', { name: 'This piece' })).toBeFocused();
  await page.getByRole('button', { name: 'Appearance' }).press('Enter');
  await expect(page.getByRole('group', { name: 'Appearance' })).toBeFocused();
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
  await expect(page.locator('.paged-count')).toHaveText(/^Page 1 of/);
  const size = page.getByRole('group', { name: 'Size' });
  const before = Number(await size.locator('span').innerText());
  await page.getByRole('button', { name: 'Larger text' }).press('Space');
  await expect(size.locator('span')).not.toHaveText(String(before));
  await expect(page.locator('.paged-count')).toHaveText(/^Page 1 of/);

  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(0);
  // The page buttons keep clear of the strip.
  await page.getByRole('button', { name: 'Next page' }).tap();
  await expect(page.locator('.paged-count')).toHaveText(/^Page 2 of/);
});

test('the page scrolled to its end lifts, and pulling on steps it back', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  await overlay(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForTimeout(900); // a pull counts only after a rest
  await overlay(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForTimeout(700);
  await drag(page, [200, 640], [200, 360]);
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
});

test('stopping a little short of the end lifts it too', async ({ authedPage: page, testUser }) => {
  await open(page, testUser);
  // A page still growing (the discussion loads late) moves its end.
  await expect(async () => {
    await overlay(page).evaluate((el) => (el.scrollTop = 0));
    await page.waitForTimeout(100);
    await overlay(page).evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 20));
    await expect(page.locator('.strip')).toHaveClass(/shown/, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
});

test('the end of the text offers the strip’s action, with a way back', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  const end = page.getByRole('group', { name: 'Done reading' });
  await expect(end.getByRole('button', { name: /Come back/ })).toBeVisible();
  await end.locator('.btn').tap();
  await expect(overlay(page)).toHaveCount(0);
  await expect(page.locator('.bookmark-title', { hasText: TITLE })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).tap();
  await expect(page.locator('.bookmark-title', { hasText: TITLE })).toBeVisible();
});

test('it opens with a way back above the title, until the page lifts', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  const back = page.locator('.page-back');
  await expect(page.locator('.strip')).not.toHaveClass(/shown/);
  await expect(back).toBeInViewport();
  await liftPage(page);
  await expect(back).toBeHidden();
  // Through the small page and back.
  await actions(page).tap();
  await page.getByRole('button', { name: 'Keep reading' }).tap();
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(0);
  await page.mouse.click(4, 400);
  await back.tap();
  await expect(overlay(page)).toHaveCount(0);
});

// iOS Safari paints behind its address bar in the colour of the fixed element at
// the bottom edge, but keeps the last colour for one that fills the screen.
test('the bottom edge says what is there: the page while reading, the ground once lifted', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  const edge = () =>
    page.evaluate(() => {
      // Safari looks past pointer-events, 4px in from the edge.
      const free = document.createElement('style');
      free.textContent = '* { pointer-events: auto !important }';
      document.head.append(free);
      const el = document.elementFromPoint(innerWidth / 2, innerHeight - 4)!;
      free.remove();
      return `${el.clientWidth}x${el.clientHeight} ${getComputedStyle(el).backgroundColor}`;
    });
  const paper = '390x12 rgb(255, 255, 255)';
  const ground = '390x12 rgb(213, 228, 239)';
  expect(await edge()).toBe(paper);
  await liftPage(page);
  expect(await edge()).toBe(ground);
  await actions(page).tap();
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible();
  expect(await edge()).toBe(ground);
  await page.getByRole('button', { name: 'Keep reading' }).tap();
  await expect(page.locator('.reader-overlay.posed')).toHaveCount(0);
  await drag(page, [200, 650], [200, 150]);
  await expect(page.locator('.strip')).not.toHaveClass(/shown/);
  expect(await edge()).toBe(paper);
});

test('widened to the desktop layout from the plain page, the header shows', async ({
  authedPage: page,
  testUser,
}) => {
  await open(page, testUser);
  await expect(page.locator('.strip')).not.toHaveClass(/shown/);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('.reader-header').getByTitle('Back (Escape)')).toBeInViewport();
});
